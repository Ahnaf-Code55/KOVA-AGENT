use crate::util::now_epoch_ms;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::State;

pub const DEFAULT_EVENT_PORT: u16 = 48125;
const MAX_BUFFERED_EVENTS: usize = 256;
const SUBSCRIBER_QUEUE_CAP: usize = 64;
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(15);
const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_HEADER_LINES: usize = 32;
const REQUEST_DEADLINE: Duration = Duration::from_secs(5);

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HarnessEvent {
    pub id: u64,
    pub seq: u64,
    pub parent_id: Option<String>,
    pub severity: String, // info | warn | critical
    pub source: String,   // sse | relay | governor | budget | runner | harness
    pub kind: String,
    pub actor: String,
    pub ts: u64,
    pub payload: Value,
}

fn classify_severity(kind: &str, payload: &Value) -> String {
    if let Some(raw) = payload.get("severity").and_then(|v| v.as_str()) {
        return match raw.trim().to_ascii_lowercase().as_str() {
            "critical" | "tripped" | "error" => "critical".to_string(),
            "warn" | "warning" => "warn".to_string(),
            _ => "info".to_string(),
        };
    }
    let k = kind.to_ascii_lowercase();
    if k.contains("tripped") || k.contains("exceeded") || k.contains("stopped") || k.contains("failed") {
        "critical".to_string()
    } else if k.contains("warn") || k.contains("alert") || k.contains("retry") {
        "warn".to_string()
    } else {
        "info".to_string()
    }
}

fn classify_source(kind: &str, actor: &str, payload: &Value) -> String {
    if let Some(raw) = payload.get("source").and_then(|v| v.as_str()) {
        let s = raw.trim().to_ascii_lowercase();
        if matches!(s.as_str(), "sse" | "relay" | "governor" | "budget" | "runner" | "harness") {
            return s;
        }
    }
    let k = kind.to_ascii_lowercase();
    let a = actor.to_ascii_lowercase();
    if k.contains("relay") || a.contains("relay") {
        "relay".to_string()
    } else if k.contains("budget") || k.contains("usage") || a.contains("usage") {
        "budget".to_string()
    } else if k.contains("breaker") || k.contains("reflect") || a.contains("governor") {
        "governor".to_string()
    } else if k.contains("task_") || k.contains("retry_") || a.contains("runner") {
        "runner".to_string()
    } else if k.contains("lease") || k.contains("worktree") || k.contains("handoff") || a.contains("harness") {
        "harness".to_string()
    } else {
        "sse".to_string()
    }
}

#[derive(Default)]
struct EventBus {
    next_id: u64,
    dropped_events: u64,
    buffer: VecDeque<HarnessEvent>,
    subscribers: Vec<SyncSender<String>>,
}

static BUS: OnceLock<Mutex<EventBus>> = OnceLock::new();

fn bus() -> &'static Mutex<EventBus> {
    BUS.get_or_init(|| Mutex::new(EventBus::default()))
}

fn format_sse_frame(event: &HarnessEvent) -> String {
    let data = serde_json::to_string(event).unwrap_or_else(|_| "{}".to_string());
    format!("id: {}\nevent: {}\ndata: {data}\n\n", event.id, event.kind)
}

/// Broadcast a harness event to the bounded replay buffer and all live SSE clients.
/// Non-blocking and best-effort so callers never stall.
pub fn publish(kind: &str, actor: &str, payload: Value) {
    let Ok(mut b) = bus().lock() else { return };
    b.next_id = b.next_id.saturating_add(1);
    let clean_kind: String = kind.trim().chars().take(64).collect();
    let clean_actor: String = actor.trim().chars().take(64).collect();
    let parent_id = payload
        .get("parentId")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().chars().take(64).collect::<String>())
        .filter(|s| !s.is_empty());
    let severity = classify_severity(&clean_kind, &payload);
    let source = classify_source(&clean_kind, &clean_actor, &payload);
    let event = HarnessEvent {
        id: b.next_id,
        seq: b.next_id,
        parent_id,
        severity,
        source,
        kind: clean_kind,
        actor: clean_actor,
        ts: now_epoch_ms(),
        payload,
    };
    let frame = format_sse_frame(&event);
    if b.buffer.len() >= MAX_BUFFERED_EVENTS {
        b.buffer.pop_front();
    }
    b.buffer.push_back(event);
    let mut dropped = 0u64;
    b.subscribers.retain(|tx| match tx.try_send(frame.clone()) {
        Ok(()) => true,
        Err(mpsc::TrySendError::Full(_)) => {
            dropped = dropped.saturating_add(1);
            true // slow client misses one frame, stays connected without blocking
        }
        Err(mpsc::TrySendError::Disconnected(_)) => false,
    });
    b.dropped_events = b.dropped_events.saturating_add(dropped);
}

fn dropped_event_count() -> u64 {
    bus().lock().map(|b| b.dropped_events).unwrap_or(0)
}

fn snapshot_recent(limit: usize) -> Vec<HarnessEvent> {
    let Ok(b) = bus().lock() else {
        return Vec::new();
    };
    let take = limit.clamp(1, MAX_BUFFERED_EVENTS);
    b.buffer
        .iter()
        .rev()
        .take(take)
        .cloned()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect()
}

fn snapshot_replay(since_seq: u64, limit: usize) -> Vec<HarnessEvent> {
    let Ok(b) = bus().lock() else {
        return Vec::new();
    };
    let take = limit.clamp(1, MAX_BUFFERED_EVENTS);
    b.buffer
        .iter()
        .filter(|e| e.seq > since_seq)
        .take(take)
        .cloned()
        .collect()
}

fn subscribe() -> (Vec<String>, Receiver<String>) {
    let (tx, rx) = mpsc::sync_channel(SUBSCRIBER_QUEUE_CAP);
    let replay = if let Ok(mut b) = bus().lock() {
        let frames: Vec<String> = b.buffer.iter().map(format_sse_frame).collect();
        b.subscribers.push(tx);
        frames
    } else {
        Vec::new()
    };
    (replay, rx)
}

fn subscriber_and_buffer_counts() -> (usize, usize) {
    let Ok(b) = bus().lock() else {
        return (0, 0);
    };
    (b.subscribers.len(), b.buffer.len())
}

fn host_allowed(host: &str, port: u16) -> bool {
    let h = host.trim().to_ascii_lowercase();
    h == format!("127.0.0.1:{port}")
        || h == format!("localhost:{port}")
        || h == "127.0.0.1"
        || h == "localhost"
}

fn origin_allowed(origin: &str) -> bool {
    let o = origin.trim().to_ascii_lowercase();
    matches!(
        o.as_str(),
        "http://127.0.0.1:5173"
            | "http://localhost:5173"
            | "tauri://localhost"
            | "http://tauri.localhost"
            | "https://tauri.localhost"
    )
}

struct EventRequest {
    method: String,
    path: String,
    host: String,
    origin: String,
}

fn read_http_head(stream: &mut TcpStream) -> Result<Vec<u8>, &'static str> {
    let deadline = Instant::now() + REQUEST_DEADLINE;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if Instant::now() >= deadline {
            return Err("request timeout");
        }
        match stream.read(&mut chunk) {
            Ok(0) => return Err("incomplete headers"),
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let end = pos + 4;
                    if end > MAX_HEADER_BYTES {
                        return Err("headers too large");
                    }
                    buf.truncate(end);
                    return Ok(buf);
                }
                if buf.len() >= MAX_HEADER_BYTES {
                    return Err("headers too large");
                }
            }
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => return Err("read error"),
        }
    }
}

fn parse_event_request(head: &[u8]) -> Result<EventRequest, &'static str> {
    let head = std::str::from_utf8(head).map_err(|_| "invalid utf-8")?;
    let mut lines = head.split("\r\n");
    let req_line = lines.next().ok_or("missing request line")?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next().ok_or("missing method")?;
    let path = parts.next().ok_or("missing path")?;
    let version = parts.next().ok_or("missing http version")?;
    if parts.next().is_some() || !matches!(version, "HTTP/1.1" | "HTTP/1.0") {
        return Err("malformed request line");
    }
    if method.is_empty() || path.is_empty() {
        return Err("malformed request line");
    }

    let mut host = String::new();
    let mut origin = String::new();
    let mut seen_host = false;
    let mut seen_origin = false;
    let mut header_count = 0usize;
    for line in lines {
        if line.is_empty() {
            continue;
        }
        header_count += 1;
        if header_count > MAX_HEADER_LINES {
            return Err("too many headers");
        }
        let (k, v) = line.split_once(':').ok_or("malformed header")?;
        let key = k.trim();
        if key.is_empty() {
            return Err("malformed header");
        }
        if key.eq_ignore_ascii_case("host") {
            if seen_host {
                return Err("duplicate host");
            }
            seen_host = true;
            host = v.trim().to_string();
        } else if key.eq_ignore_ascii_case("origin") {
            if seen_origin {
                return Err("duplicate origin");
            }
            seen_origin = true;
            origin = v.trim().to_string();
        }
    }

    Ok(EventRequest {
        method: method.to_ascii_uppercase(),
        path: path.to_string(),
        host,
        origin,
    })
}

fn handle_client(mut stream: TcpStream, port: u16, running: Arc<AtomicBool>) {
    // Bound all HTTP/SSE response writes so stalled clients never wedge the server (#112).
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let request = read_http_head(&mut stream).and_then(|head| parse_event_request(&head));
    let EventRequest {
        method,
        path,
        host: host_header,
        origin: origin_header,
    } = match request {
        Ok(req) => req,
        Err(_) => {
            let _ = stream.write_all(
                b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            );
            return;
        }
    };

    if !host_header.is_empty() && !host_allowed(&host_header, port) {
        let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return;
    }

    if method != "GET" {
        let _ = stream.write_all(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return;
    }

    match path.split('?').next().unwrap_or("/") {
        "/health" => {
            let (subs, buf) = subscriber_and_buffer_counts();
            let dropped = dropped_event_count();
            let body = json!({
                "ok": true,
                "running": running.load(Ordering::Relaxed),
                "port": port,
                "subscribers": subs,
                "buffered": buf,
                "droppedEvents": dropped,
            })
            .to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
        }
        "/events" => {
            if !origin_header.is_empty() && !origin_allowed(&origin_header) {
                let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                return;
            }
            let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
            let mut headers = "HTTP/1.1 200 OK\r\n\
Content-Type: text/event-stream\r\n\
Cache-Control: no-cache\r\n\
Connection: keep-alive\r\n\
".to_string();
            if !origin_header.is_empty() {
                headers.push_str(&format!(
                    "Access-Control-Allow-Origin: {origin_header}\r\nVary: Origin\r\n"
                ));
            }
            headers.push_str("\r\n");
            if stream.write_all(headers.as_bytes()).is_err() {
                return;
            }
            let (replay, rx) = subscribe();
            for frame in replay {
                if stream.write_all(frame.as_bytes()).is_err() {
                    return;
                }
            }
            let _ = stream.flush();
            while running.load(Ordering::Relaxed) {
                match rx.recv_timeout(KEEPALIVE_INTERVAL) {
                    Ok(frame) => {
                        if stream.write_all(frame.as_bytes()).is_err() || stream.flush().is_err() {
                            break;
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        if stream.write_all(b": ping\n\n").is_err() || stream.flush().is_err() {
                            break;
                        }
                    }
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
        }
        _ => {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        }
    }
}

struct RunningStream {
    port: u16,
    running: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

#[derive(Default)]
pub struct EventStreamState(Mutex<Option<RunningStream>>);

impl EventStreamState {
    pub fn stop(&self) {
        let mut guard = match self.0.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if let Some(mut s) = guard.take() {
            s.running.store(false, Ordering::SeqCst);
            // Wake accept() immediately with a loopback connect.
            let _ = TcpStream::connect(("127.0.0.1", s.port));
            if let Some(handle) = s.handle.take() {
                let _ = handle.join();
            }
        }
    }
}

impl Drop for EventStreamState {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventStreamStatus {
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub subscribers: usize,
    pub buffered: usize,
    pub dropped_events: u64,
}

#[tauri::command]
pub fn event_stream_start(
    state: State<'_, EventStreamState>,
    port: Option<u16>,
) -> Result<EventStreamStatus, String> {
    let target_port = port.unwrap_or(DEFAULT_EVENT_PORT);
    if target_port < 1024 {
        return Err("Port must be >= 1024".to_string());
    }
    let mut guard = state.0.lock().map_err(|_| "event stream lock poisoned")?;
    if let Some(ref existing) = *guard {
        let (subs, buf) = subscriber_and_buffer_counts();
        return Ok(EventStreamStatus {
            running: true,
            port: existing.port,
            url: format!("http://127.0.0.1:{}/events", existing.port),
            subscribers: subs,
            buffered: buf,
            dropped_events: dropped_event_count(),
        });
    }

    let listener = TcpListener::bind(("127.0.0.1", target_port))
        .map_err(|e| format!("failed binding SSE server on 127.0.0.1:{target_port}: {e}"))?;
    let actual_port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let running = Arc::new(AtomicBool::new(true));
    let running_srv = Arc::clone(&running);

    let handle = thread::spawn(move || {
        for incoming in listener.incoming() {
            if !running_srv.load(Ordering::SeqCst) {
                break;
            }
            if let Ok(stream) = incoming {
                let r = Arc::clone(&running_srv);
                thread::spawn(move || handle_client(stream, actual_port, r));
            }
        }
    });

    *guard = Some(RunningStream {
        port: actual_port,
        running,
        handle: Some(handle),
    });

    let (subs, buf) = subscriber_and_buffer_counts();
    Ok(EventStreamStatus {
        running: true,
        port: actual_port,
        url: format!("http://127.0.0.1:{actual_port}/events"),
        subscribers: subs,
        buffered: buf,
        dropped_events: dropped_event_count(),
    })
}

#[tauri::command]
pub fn event_stream_stop(state: State<'_, EventStreamState>) -> EventStreamStatus {
    state.stop();
    let (subs, buf) = subscriber_and_buffer_counts();
    EventStreamStatus {
        running: false,
        port: DEFAULT_EVENT_PORT,
        url: format!("http://127.0.0.1:{DEFAULT_EVENT_PORT}/events"),
        subscribers: subs,
        buffered: buf,
        dropped_events: dropped_event_count(),
    }
}

#[tauri::command]
pub fn event_stream_status(state: State<'_, EventStreamState>) -> EventStreamStatus {
    let guard = state.0.lock().ok();
    let (running, port) = match guard.as_ref().and_then(|g| g.as_ref()) {
        Some(s) => (s.running.load(Ordering::Relaxed), s.port),
        None => (false, DEFAULT_EVENT_PORT),
    };
    let (subs, buf) = subscriber_and_buffer_counts();
    EventStreamStatus {
        running,
        port,
        url: format!("http://127.0.0.1:{port}/events"),
        subscribers: subs,
        buffered: buf,
        dropped_events: dropped_event_count(),
    }
}

#[tauri::command]
pub fn event_stream_recent(limit: Option<usize>) -> Vec<HarnessEvent> {
    snapshot_recent(limit.unwrap_or(20))
}

/// Replays bounded swarm lifecycle events strictly newer than `since_seq` (#100).
#[tauri::command]
pub fn swarm_events_replay(since_seq: Option<u64>, limit: Option<usize>) -> Vec<HarnessEvent> {
    snapshot_replay(since_seq.unwrap_or(0), limit.unwrap_or(MAX_BUFFERED_EVENTS))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_header_blocks_dns_rebinding() {
        assert!(host_allowed("127.0.0.1:48125", 48125));
        assert!(host_allowed("localhost:48125", 48125));
        assert!(!host_allowed("evil.example:48125", 48125));
        assert!(!host_allowed("127.0.0.1:9999", 48125));
    }

    #[test]
    fn origin_allowlist_scopes_dev_and_packaged_tauri_origins() {
        // Dev origins
        assert!(origin_allowed("http://127.0.0.1:5173"));
        assert!(origin_allowed("http://localhost:5173"));
        // Packaged Tauri origins
        assert!(origin_allowed("tauri://localhost"));
        assert!(origin_allowed("http://tauri.localhost"));
        assert!(origin_allowed("https://tauri.localhost"));
        // Case-insensitive and trimmed
        assert!(origin_allowed("  HTTP://LOCALHOST:5173  "));
        assert!(origin_allowed("TaUrI://LoCaLhOsT"));
        // Rejected: evil / unlisted / wildcard / empty
        assert!(!origin_allowed("https://evil.example"));
        assert!(!origin_allowed("http://127.0.0.1:9999"));
        assert!(!origin_allowed("*"));
        assert!(!origin_allowed("http://evil.evil.example"));
        assert!(!origin_allowed(""));
    }

    #[test]
    fn sse_frame_format_and_publish_buffer() {
        let ev = HarnessEvent {
            id: 7,
            seq: 7,
            parent_id: None,
            severity: "info".to_string(),
            source: "harness".to_string(),
            kind: "lease_claimed".to_string(),
            actor: "agent-a".to_string(),
            ts: 1234,
            payload: json!({ "taskId": "t1" }),
        };
        let frame = format_sse_frame(&ev);
        assert!(frame.starts_with("id: 7\nevent: lease_claimed\ndata: "));
        assert!(frame.ends_with("\n\n"));

        publish("test_event", "tester", json!({ "ok": true }));
        let recent = snapshot_recent(5);
        assert!(recent.iter().any(|e| e.kind == "test_event" && e.actor == "tester"));
    }

    fn read_over_tcp(raw: &[u8]) -> Result<EventRequest, &'static str> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let payload = raw.to_vec();
        let client = std::thread::spawn(move || {
            let mut stream = TcpStream::connect(addr).unwrap();
            let _ = stream.write_all(&payload);
            let _ = stream.shutdown(std::net::Shutdown::Write);
        });
        let (mut server, _) = listener.accept().unwrap();
        let result = read_http_head(&mut server).and_then(|head| parse_event_request(&head));
        client.join().unwrap();
        result
    }

    #[test]
    fn event_http_parser_rejects_malformed_inputs() {
        assert!(read_over_tcp(b"").is_err());
        assert!(read_over_tcp(b"GET\r\n\r\n").is_err());
        assert!(read_over_tcp(b"GET /events\r\n\r\n").is_err());
        assert!(read_over_tcp(b"GET /events HTTP/1.1 extra\r\n\r\n").is_err());
        assert!(read_over_tcp(b"GET /events HTTP/2.0\r\n\r\n").is_err());
        assert!(read_over_tcp(b"GET /events HTTP/1.1\r\nBroken\r\n\r\n").is_err());
        assert!(read_over_tcp(b"GET /events HTTP/1.1\r\nHost: \xff\r\n\r\n").is_err());
        assert!(read_over_tcp(b"GET /events HTTP/1.1\r\nHost: a\r\nHost: b\r\n\r\n").is_err());
        let huge = format!("GET /events HTTP/1.1\r\nX-Big: {}\r\n\r\n", "a".repeat(MAX_HEADER_BYTES));
        assert!(read_over_tcp(huge.as_bytes()).is_err());
        // Partial EOF without header terminator.
        assert!(read_over_tcp(b"GET /events HTTP/1.1\r\nHost: 127.0.0.1").is_err());
    }

    #[test]
    fn event_http_parser_handles_slow_reads() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let client = std::thread::spawn(move || {
            let mut stream = TcpStream::connect(addr).unwrap();
            let _ = stream.write_all(b"GET /events HTTP/1.1\r\nHost: 127.0.0.1:48125\r\n");
            std::thread::sleep(Duration::from_millis(650));
            let _ = stream.write_all(b"\r\n");
            let _ = stream.shutdown(std::net::Shutdown::Write);
        });
        let (mut server, _) = listener.accept().unwrap();
        let req = read_http_head(&mut server)
            .and_then(|head| parse_event_request(&head))
            .expect("slow request should complete before deadline");
        client.join().unwrap();
        assert_eq!(req.method, "GET");
        assert_eq!(req.path, "/events");
        assert_eq!(req.host, "127.0.0.1:48125");
    }
}

#[cfg(test)]
mod origin_matrix_tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn host_and_origin_policy_matrix() {
        let spoofed_hosts = [
            "evil.com",
            "localhost.evil.com",
            "127.0.0.1.evil.com",
            "",
        ];
        for h in spoofed_hosts {
            assert!(!host_allowed(h, 48125), "host should be rejected: {h:?}");
        }
        for h in ["127.0.0.1:48125", "localhost:48125", "127.0.0.1", "localhost"] {
            assert!(host_allowed(h, 48125), "host should be allowed: {h:?}");
        }

        let spoofed_origins = [
            "https://evil.com",
            "http://127.0.0.1:5173.evil.com",
            "null",
            "http://EVIL.example",
            "https://127.0.0.1:5173",
        ];
        for o in spoofed_origins {
            assert!(!origin_allowed(o), "origin should be rejected: {o:?}");
        }
        for o in [
            "http://127.0.0.1:5173",
            "http://localhost:5173",
            "tauri://localhost",
            "http://tauri.localhost",
            "https://tauri.localhost",
        ] {
            assert!(origin_allowed(o), "origin should be allowed: {o:?}");
        }
    }

    fn raw_event_request(host: &str, origin: &str, path: &str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let running = Arc::new(AtomicBool::new(true));
        let running_bg = running.clone();
        let h = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            handle_client(stream, 48125, running_bg);
        });
        let mut s = TcpStream::connect(addr).unwrap();
        s.set_read_timeout(Some(Duration::from_millis(500))).unwrap();
        write!(
            s,
            "GET {path} HTTP/1.1\r\nHost: {host}\r\nOrigin: {origin}\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
        let mut resp = String::new();
        let _ = s.read_to_string(&mut resp);
        running.store(false, Ordering::Relaxed);
        let _ = h.join();
        resp
    }

    #[test]
    fn spoofed_host_and_origin_rejected_end_to_end() {
        for host in ["evil.com", "localhost.evil.com", "127.0.0.1.evil.com"] {
            let resp = raw_event_request(host, "http://127.0.0.1:5173", "/events");
            assert!(resp.starts_with("HTTP/1.1 403"), "spoofed Host {host} not rejected: {resp}");
            assert!(!resp.contains("data:"), "event frame leaked for Host {host}");
        }
        for origin in ["https://evil.com", "null", "http://127.0.0.1:5173.evil.com"] {
            let resp = raw_event_request("127.0.0.1:48125", origin, "/events");
            assert!(resp.starts_with("HTTP/1.1 403"), "spoofed Origin {origin} not rejected: {resp}");
            assert!(!resp.contains("data:"), "event frame leaked for Origin {origin}");
        }
        // Missing Host is rejected, not allowed through. Use a disallowed Origin
        // so the server answers 403 immediately instead of streaming SSE.
        let resp = raw_event_request("", "https://evil.com", "/events");
        assert!(
            resp.starts_with("HTTP/1.1 400") || resp.starts_with("HTTP/1.1 403"),
            "missing Host should be rejected: {resp}"
        );
    }

    #[test]
    fn swarm_replay_and_activity_center_classification_work() {
        publish(
            "breaker_tripped",
            "governor",
            json!({ "agentId": "kova-1", "parentId": "lead-0" }),
        );
        let first = snapshot_recent(1).pop().expect("event published");
        assert_eq!(first.id, first.seq);
        assert_eq!(first.severity, "critical");
        assert_eq!(first.source, "governor");
        assert_eq!(first.parent_id.as_deref(), Some("lead-0"));

        publish(
            "usage_alert",
            "agent-2",
            json!({ "severity": "warn", "reason": "repeated_identical_calls" }),
        );
        let replayed = snapshot_replay(first.seq, 10);
        assert!(!replayed.is_empty());
        assert!(replayed.iter().all(|e| e.seq > first.seq));
        let alert = replayed
            .iter()
            .find(|e| e.kind == "usage_alert")
            .expect("usage_alert present");
        assert_eq!(alert.severity, "warn");
        assert_eq!(alert.source, "budget");
        assert_eq!(classify_source("relay_message", "system", &json!({})), "relay");
    }
}
