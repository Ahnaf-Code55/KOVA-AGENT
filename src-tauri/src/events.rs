use crate::util::now_epoch_ms;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::State;

pub const DEFAULT_EVENT_PORT: u16 = 48125;
const MAX_BUFFERED_EVENTS: usize = 64;
const SUBSCRIBER_QUEUE_CAP: usize = 64;
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(15);

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HarnessEvent {
    pub id: u64,
    pub kind: String,
    pub actor: String,
    pub ts: u64,
    pub payload: Value,
}

#[derive(Default)]
struct EventBus {
    next_id: u64,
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
    let event = HarnessEvent {
        id: b.next_id,
        kind: kind.trim().chars().take(64).collect(),
        actor: actor.trim().chars().take(64).collect(),
        ts: now_epoch_ms(),
        payload,
    };
    let frame = format_sse_frame(&event);
    if b.buffer.len() >= MAX_BUFFERED_EVENTS {
        b.buffer.pop_front();
    }
    b.buffer.push_back(event);
    b.subscribers.retain(|tx| match tx.try_send(frame.clone()) {
        Ok(()) => true,
        Err(mpsc::TrySendError::Full(_)) => true, // slow client misses one frame, stays connected
        Err(mpsc::TrySendError::Disconnected(_)) => false,
    });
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

fn handle_client(mut stream: TcpStream, port: u16, running: Arc<AtomicBool>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let Ok(cloned) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(cloned);
    let mut req_line = String::new();
    if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
        return;
    }
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");

    let mut host_header = String::new();
    let mut origin_header = String::new();
    for line in reader.lines().take(32) {
        let Ok(line) = line else { break };
        if line.is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("host") {
                host_header = v.trim().to_string();
            } else if k.trim().eq_ignore_ascii_case("origin") {
                origin_header = v.trim().to_string();
            }
        }
    }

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
            let body = json!({
                "ok": true,
                "running": running.load(Ordering::Relaxed),
                "port": port,
                "subscribers": subs,
                "buffered": buf,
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
}

#[tauri::command]
pub fn event_stream_start(
    state: State<'_, EventStreamState>,
    port: Option<u16>,
) -> Result<EventStreamStatus, String> {
    let target_port = port.unwrap_or(DEFAULT_EVENT_PORT);
    let mut guard = state.0.lock().map_err(|_| "event stream lock poisoned")?;
    if let Some(ref existing) = *guard {
        let (subs, buf) = subscriber_and_buffer_counts();
        return Ok(EventStreamStatus {
            running: true,
            port: existing.port,
            url: format!("http://127.0.0.1:{}/events", existing.port),
            subscribers: subs,
            buffered: buf,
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
    }
}

#[tauri::command]
pub fn event_stream_recent(limit: Option<usize>) -> Vec<HarnessEvent> {
    snapshot_recent(limit.unwrap_or(20))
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
}
