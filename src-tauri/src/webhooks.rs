use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

const DEFAULT_PORT: u16 = 47821;
const MAX_BODY_BYTES: usize = 1024 * 1024;
const MAX_STORED_PAYLOAD_BYTES: usize = 64 * 1024;
const MAX_HEADERS: usize = 64;
const MAX_HEADER_BYTES: usize = 32 * 1024;
const MAX_EVENTS: usize = 100;
const MAX_CONCURRENT_CONNECTIONS: usize = 8;
const HOOK_RATE_WINDOW_MS: u64 = 10_000;
const HOOK_RATE_MAX_REQUESTS: usize = 60;
const HOOK_RATE_MAX_CLIENTS: usize = 1_024;
const REQUEST_DEADLINE: Duration = Duration::from_secs(5);

static EVENT_SEQ: AtomicU64 = AtomicU64::new(1);

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let max_len = a.len().max(b.len());
    let mut diff: u8 = if a.len() == b.len() { 0 } else { 1 };
    for i in 0..max_len {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WebhookEventRecord {
    pub id: String,
    pub hook_id: String,
    pub received_at: u64,
    pub payload: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookServerStatus {
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub event_count: usize,
}

struct RunningHandle {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

#[derive(Default)]
pub struct WebhookServerState {
    running: Arc<AtomicBool>,
    port: Arc<Mutex<u16>>,
    events: Arc<Mutex<Vec<WebhookEventRecord>>>,
    handle: Mutex<Option<RunningHandle>>,
}

impl WebhookServerState {
    pub fn stop(&self) {
        let taken = self.handle.lock().ok().and_then(|mut g| g.take());
        if let Some(mut h) = taken {
            h.stop.store(true, Ordering::Relaxed);
            if let Some(t) = h.thread.take() {
                let _ = t.join();
            }
        }
        self.running.store(false, Ordering::Relaxed);
    }
}

struct RunningGuard(Arc<AtomicBool>);
impl Drop for RunningGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Relaxed);
    }
}

fn send_http(stream: &mut TcpStream, status: &str, body: &str) {
    // Bound response writes so a stalled client cannot block the webhook server (#112).
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

enum ParseOutcome {
    Ok(String, String, HashMap<String, String>, String),
    TooLarge,
    BadRequest(&'static str),
}

fn parse_http_request(stream: &mut TcpStream) -> ParseOutcome {
    let deadline = Instant::now() + REQUEST_DEADLINE;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let mut header_end = None;

    loop {
        if Instant::now() >= deadline {
            return ParseOutcome::BadRequest("request timeout");
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let end = pos + 4;
                    if end > MAX_HEADER_BYTES {
                        return ParseOutcome::BadRequest("headers too large");
                    }
                    header_end = Some(end);
                    break;
                }
                if buf.len() >= MAX_HEADER_BYTES {
                    return ParseOutcome::BadRequest("headers too large");
                }
            }
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => return ParseOutcome::BadRequest("read error"),
        }
    }

    let Some(h_end) = header_end else {
        return ParseOutcome::BadRequest("incomplete headers");
    };
    let Ok(head) = std::str::from_utf8(&buf[..h_end]) else {
        return ParseOutcome::BadRequest("invalid utf-8");
    };
    let mut lines = head.split("\r\n");
    let Some(req_line) = lines.next() else {
        return ParseOutcome::BadRequest("missing request line");
    };
    let mut parts = req_line.split_whitespace();
    let Some(method) = parts.next() else {
        return ParseOutcome::BadRequest("missing method");
    };
    let Some(raw_path) = parts.next() else {
        return ParseOutcome::BadRequest("missing path");
    };
    let Some(version) = parts.next() else {
        return ParseOutcome::BadRequest("missing http version");
    };
    if parts.next().is_some() || !matches!(version, "HTTP/1.1" | "HTTP/1.0") {
        return ParseOutcome::BadRequest("malformed request line");
    }
    let method = method.to_ascii_uppercase();
    let path = raw_path.split('?').next().unwrap_or("/").to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if headers.len() >= MAX_HEADERS {
            return ParseOutcome::BadRequest("too many headers");
        }
        let Some((k, v)) = line.split_once(':') else {
            return ParseOutcome::BadRequest("malformed header");
        };
        let key = k.trim().to_ascii_lowercase();
        if key.is_empty() {
            return ParseOutcome::BadRequest("malformed header");
        }
        if headers.contains_key(&key) {
            return ParseOutcome::BadRequest(if key == "host" {
                "duplicate host"
            } else {
                "duplicate header"
            });
        }
        headers.insert(key, v.trim().to_string());
    }

    if headers
        .get("transfer-encoding")
        .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"))
    {
        return ParseOutcome::BadRequest("chunked encoding not supported");
    }

    let content_len = match headers.get("content-length") {
        None => 0usize,
        Some(v) => match v.parse::<usize>() {
            Ok(n) if n <= MAX_BODY_BYTES => n,
            Ok(_) => return ParseOutcome::TooLarge,
            Err(_) => return ParseOutcome::BadRequest("invalid content-length"),
        },
    };

    let mut body = buf[h_end..].to_vec();
    while body.len() < content_len {
        if Instant::now() >= deadline {
            return ParseOutcome::BadRequest("body timeout");
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => return ParseOutcome::BadRequest("body read error"),
        }
    }
    if body.len() < content_len {
        return ParseOutcome::BadRequest("incomplete body");
    }
    body.truncate(content_len);
    ParseOutcome::Ok(
        method,
        path,
        headers,
        String::from_utf8_lossy(&body).to_string(),
    )
}

struct WorkerGuard(Arc<AtomicUsize>);
impl Drop for WorkerGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

struct IpRateLimiter {
    window_ms: u64,
    max_requests: usize,
    max_clients: usize,
    buckets: HashMap<String, VecDeque<u64>>,
}

impl IpRateLimiter {
    fn new(window_ms: u64, max_requests: usize, max_clients: usize) -> Self {
        Self {
            window_ms: window_ms.max(1),
            max_requests: max_requests.max(1),
            max_clients: max_clients.max(1),
            buckets: HashMap::new(),
        }
    }

    fn allow(&mut self, ip: &str, now_ms: u64) -> bool {
        let cutoff = now_ms.saturating_sub(self.window_ms);
        if !self.buckets.contains_key(ip) && self.buckets.len() >= self.max_clients {
            self.buckets.retain(|_, hits| {
                while matches!(hits.front(), Some(&ts) if ts <= cutoff) {
                    hits.pop_front();
                }
                !hits.is_empty()
            });
            if self.buckets.len() >= self.max_clients {
                return false;
            }
        }
        let hits = self.buckets.entry(ip.to_string()).or_default();
        while matches!(hits.front(), Some(&ts) if ts <= cutoff) {
            hits.pop_front();
        }
        if hits.len() >= self.max_requests {
            return false;
        }
        hits.push_back(now_ms);
        true
    }
}

fn truncate_utf8(raw: &str, max_bytes: usize) -> &str {
    if raw.len() <= max_bytes {
        return raw;
    }
    let mut cut = max_bytes;
    while cut > 0 && !raw.is_char_boundary(cut) {
        cut -= 1;
    }
    &raw[..cut]
}

fn build_capped_webhook_payload(body: &str) -> Value {
    if body.len() <= MAX_STORED_PAYLOAD_BYTES {
        let parsed: Value =
            serde_json::from_str(body).unwrap_or_else(|_| json!({ "raw": body }));
        if serde_json::to_vec(&parsed).is_ok_and(|v| v.len() <= MAX_STORED_PAYLOAD_BYTES) {
            return parsed;
        }
    }
    let mut preview_cap = MAX_STORED_PAYLOAD_BYTES.saturating_sub(1024);
    loop {
        let candidate = json!({
            "truncated": true,
            "originalBytes": body.len(),
            "preview": truncate_utf8(body, preview_cap),
        });
        if serde_json::to_vec(&candidate).is_ok_and(|v| v.len() <= MAX_STORED_PAYLOAD_BYTES)
            || preview_cap == 0
        {
            return candidate;
        }
        preview_cap /= 2;
    }
}

fn host_allowed(host: Option<&str>, port: u16) -> bool {
    let Some(h) = host else { return false };
    let h = h.trim().to_ascii_lowercase();
    h == format!("127.0.0.1:{port}")
        || h == format!("localhost:{port}")
        || h == format!("[::1]:{port}")
}

fn verify_secret_value(expected: Option<&str>, provided: Option<&str>) -> bool {
    let Some(exp) = expected.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let Some(prov) = provided else {
        return false;
    };
    constant_time_eq(exp.as_bytes(), prov.as_bytes())
}

/// Fail-closed webhook authentication: checks Secret Vault first (`webhook_<hook_id>`),
/// then falls back to `config.json` triggers. Rejects on errors, unknown hooks, or empty/whitespace secrets.
fn verify_hook_secret(hook_id: &str, provided: Option<&str>) -> bool {
    let vault_key = format!("webhook_{hook_id}");
    if let Some(vault_secret) = crate::secrets::read_secret_internal(&vault_key) {
        return verify_secret_value(Some(&vault_secret), provided);
    }
    let Ok(cfg) = crate::config::config_read() else {
        return false;
    };
    let Some(list) = cfg.get("webhookTriggers").and_then(|v| v.as_array()) else {
        return false;
    };
    for t in list {
        let tid = t.get("id").and_then(|v| v.as_str()).unwrap_or("");
        if tid == hook_id {
            let enabled = t.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
            let expected = t.get("secret").and_then(|v| v.as_str());
            if !enabled {
                return false;
            }
            return verify_secret_value(expected, provided);
        }
    }
    false
}

#[tauri::command]
pub fn webhook_server_status(state: State<'_, WebhookServerState>) -> WebhookServerStatus {
    let running = state.running.load(Ordering::Relaxed);
    let port = state.port.lock().map(|p| *p).unwrap_or(DEFAULT_PORT);
    let event_count = state.events.lock().map(|e| e.len()).unwrap_or(0);
    WebhookServerStatus {
        running,
        port,
        url: format!("http://127.0.0.1:{port}"),
        event_count,
    }
}

#[tauri::command]
pub fn webhook_events_list(state: State<'_, WebhookServerState>) -> Vec<WebhookEventRecord> {
    state
        .events
        .lock()
        .map(|e| e.iter().rev().cloned().collect())
        .unwrap_or_default()
}

#[tauri::command]
pub fn webhook_server_stop(state: State<'_, WebhookServerState>) -> WebhookServerStatus {
    state.stop();
    webhook_server_status(state)
}

#[tauri::command]
pub fn webhook_server_start(
    app: AppHandle,
    state: State<'_, WebhookServerState>,
    port: Option<u16>,
) -> Result<WebhookServerStatus, String> {
    if state.running.load(Ordering::Relaxed) {
        return Ok(webhook_server_status(state));
    }
    // Reap any stale thread handle before starting a new one.
    state.stop();

    let bind_port = port.unwrap_or(DEFAULT_PORT);
    if bind_port < 1024 {
        return Err("Port must be >= 1024".to_string());
    }

    let listener = TcpListener::bind(("127.0.0.1", bind_port))
        .map_err(|e| format!("Failed to bind 127.0.0.1:{bind_port}: {e}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Failed setting nonblocking listener: {e}"))?;

    if let Ok(mut p) = state.port.lock() {
        *p = bind_port;
    }
    state.running.store(true, Ordering::Relaxed);

    let stop = Arc::new(AtomicBool::new(false));
    let stop_for_thread = stop.clone();
    let running_for_thread = state.running.clone();
    let events = state.events.clone();

    let thread = std::thread::spawn(move || {
        let _guard = RunningGuard(running_for_thread);
        let active_workers = Arc::new(AtomicUsize::new(0));
        let rate_limiter = Arc::new(Mutex::new(IpRateLimiter::new(
            HOOK_RATE_WINDOW_MS,
            HOOK_RATE_MAX_REQUESTS,
            HOOK_RATE_MAX_CLIENTS,
        )));
        while !stop_for_thread.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((mut stream, addr)) => {
                    if active_workers.fetch_add(1, Ordering::AcqRel) >= MAX_CONCURRENT_CONNECTIONS {
                        active_workers.fetch_sub(1, Ordering::AcqRel);
                        send_http(
                            &mut stream,
                            "503 Service Unavailable",
                            r#"{"ok":false,"error":"too many concurrent connections"}"#,
                        );
                        continue;
                    }
                    let worker_counter = Arc::clone(&active_workers);
                    let events_w = Arc::clone(&events);
                    let limiter_w = Arc::clone(&rate_limiter);
                    let app_w = app.clone();
                    let peer_ip = addr.ip().to_string();
                    std::thread::spawn(move || {
                        let _worker_guard = WorkerGuard(worker_counter);
                        match parse_http_request(&mut stream) {
                            ParseOutcome::TooLarge => {
                                send_http(
                                    &mut stream,
                                    "413 Payload Too Large",
                                    r#"{"ok":false,"error":"payload too large"}"#,
                                );
                            }
                            ParseOutcome::BadRequest(msg) => {
                                let body = json!({ "ok": false, "error": msg }).to_string();
                                send_http(&mut stream, "400 Bad Request", &body);
                            }
                            ParseOutcome::Ok(method, path, headers, body) => {
                                if !host_allowed(headers.get("host").map(|s| s.as_str()), bind_port)
                                {
                                    send_http(
                                        &mut stream,
                                        "403 Forbidden",
                                        r#"{"ok":false,"error":"invalid host header"}"#,
                                    );
                                } else if method == "GET" && path == "/health" {
                                    send_http(
                                        &mut stream,
                                        "200 OK",
                                        r#"{"ok":true,"backend":"rust"}"#,
                                    );
                                } else if method == "POST" && path.starts_with("/hooks/") {
                                    let allowed = limiter_w
                                        .lock()
                                        .map(|mut l| l.allow(&peer_ip, now_epoch_ms()))
                                        .unwrap_or(false);
                                    if !allowed {
                                        send_http(
                                            &mut stream,
                                            "429 Too Many Requests",
                                            r#"{"ok":false,"error":"rate limit exceeded"}"#,
                                        );
                                        return;
                                    }
                                    let hook_id = path
                                        .strip_prefix("/hooks/")
                                        .unwrap_or("")
                                        .trim_matches('/');
                                    if hook_id.is_empty()
                                        || hook_id.len() > 128
                                        || !hook_id.bytes().all(|b| {
                                            b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')
                                        })
                                    {
                                        send_http(
                                            &mut stream,
                                            "400 Bad Request",
                                            r#"{"ok":false,"error":"invalid hook id"}"#,
                                        );
                                    } else if !verify_hook_secret(
                                        hook_id,
                                        headers.get("x-md-webhook-secret").map(|s| s.as_str()),
                                    ) {
                                        send_http(
                                            &mut stream,
                                            "401 Unauthorized",
                                            r#"{"ok":false,"error":"unauthorized webhook"}"#,
                                        );
                                    } else {
                                        let payload = build_capped_webhook_payload(&body);
                                        let seq = EVENT_SEQ.fetch_add(1, Ordering::Relaxed);
                                        let rec = WebhookEventRecord {
                                            id: format!("wh-{}-{seq}", now_epoch_ms()),
                                            hook_id: hook_id.to_string(),
                                            received_at: now_epoch_ms(),
                                            payload,
                                        };
                                        if let Ok(mut list) = events_w.lock() {
                                            list.push(rec.clone());
                                            if list.len() > MAX_EVENTS {
                                                let drop_n = list.len() - MAX_EVENTS;
                                                list.drain(0..drop_n);
                                            }
                                        }
                                        let _ = app_w.emit("webhook:inbound", rec);
                                        send_http(
                                            &mut stream,
                                            "202 Accepted",
                                            r#"{"ok":true,"queued":true}"#,
                                        );
                                    }
                                } else {
                                    send_http(
                                        &mut stream,
                                        "404 Not Found",
                                        r#"{"ok":false,"error":"not found"}"#,
                                    );
                                }
                            }
                        }
                    });
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(80));
                }
                Err(_) => break,
            }
        }
    });

    if let Ok(mut slot) = state.handle.lock() {
        *slot = Some(RunningHandle {
            stop,
            thread: Some(thread),
        });
    }

    Ok(webhook_server_status(state))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constant_time_eq_works() {
        assert!(constant_time_eq(b"secret", b"secret"));
        assert!(!constant_time_eq(b"secret", b"secreX"));
        assert!(!constant_time_eq(b"short", b"longer"));
    }

    #[test]
    fn host_header_blocks_dns_rebinding() {
        assert!(host_allowed(Some("127.0.0.1:47821"), 47821));
        assert!(host_allowed(Some("localhost:47821"), 47821));
        assert!(host_allowed(Some("[::1]:47821"), 47821));
        assert!(!host_allowed(Some("127.0.0.1"), 47821));
        assert!(!host_allowed(Some("localhost"), 47821));
        assert!(!host_allowed(Some("127.0.0.1:9999"), 47821));
        assert!(!host_allowed(Some("evil.example.com"), 47821));
        assert!(!host_allowed(None, 47821));
    }

    #[test]
    fn empty_or_whitespace_secret_fails_closed() {
        assert!(!verify_secret_value(None, Some("abc")));
        assert!(!verify_secret_value(Some(""), Some("")));
        assert!(!verify_secret_value(Some("   \t\n  "), Some("   \t\n  ")));
        assert!(!verify_secret_value(Some("   "), Some("anything")));
        assert!(!verify_secret_value(Some("real-secret"), Some("wrong")));
        assert!(!verify_secret_value(Some("real-secret"), None));
        assert!(verify_secret_value(Some("real-secret"), Some("real-secret")));
    }

    #[test]
    fn webhook_payload_is_capped_at_64kb() {
        let small = build_capped_webhook_payload(r#"{"ok":true}"#);
        assert_eq!(small["ok"], true);

        let huge_body = format!(r#"{{"data":"{}"}}"#, "x".repeat(200 * 1024));
        let capped = build_capped_webhook_payload(&huge_body);
        assert_eq!(capped["truncated"], true);
        assert_eq!(capped["originalBytes"], huge_body.len());
        let encoded_len = serde_json::to_vec(&capped).unwrap().len();
        assert!(
            encoded_len <= MAX_STORED_PAYLOAD_BYTES,
            "capped payload exceeded 64 KB: {encoded_len}"
        );

        // Escaping-heavy payload under 64 KB raw that expands past 64 KB when JSON-encoded.
        let quotes = "\"".repeat(50 * 1024);
        let capped_quotes = build_capped_webhook_payload(&quotes);
        assert_eq!(capped_quotes["truncated"], true);
        assert!(serde_json::to_vec(&capped_quotes).unwrap().len() <= MAX_STORED_PAYLOAD_BYTES);
    }

    #[test]
    fn webhook_rate_limiter_enforces_per_ip_window() {
        let mut limiter = IpRateLimiter::new(10_000, 2, 2);
        assert!(limiter.allow("127.0.0.1", 1_000));
        assert!(limiter.allow("127.0.0.1", 2_000));
        assert!(!limiter.allow("127.0.0.1", 3_000));
        assert!(limiter.allow("127.0.0.2", 3_000));
        assert!(limiter.allow("127.0.0.1", 12_001));
    }

    fn parse_over_tcp(raw: &[u8]) -> ParseOutcome {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let payload = raw.to_vec();
        let client = std::thread::spawn(move || {
            let mut stream = TcpStream::connect(addr).unwrap();
            let _ = stream.write_all(&payload);
            let _ = stream.shutdown(std::net::Shutdown::Write);
        });
        let (mut server, _) = listener.accept().unwrap();
        let result = parse_http_request(&mut server);
        client.join().unwrap();
        result
    }

    fn slow_parse_over_tcp(prefix: &[u8], suffix: &[u8]) -> ParseOutcome {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let prefix = prefix.to_vec();
        let suffix = suffix.to_vec();
        let client = std::thread::spawn(move || {
            let mut stream = TcpStream::connect(addr).unwrap();
            let _ = stream.write_all(&prefix);
            std::thread::sleep(Duration::from_millis(650));
            let _ = stream.write_all(&suffix);
            let _ = stream.shutdown(std::net::Shutdown::Write);
        });
        let (mut server, _) = listener.accept().unwrap();
        let result = parse_http_request(&mut server);
        client.join().unwrap();
        result
    }

    #[test]
    fn http_parser_rejects_malformed_framing_and_headers() {
        // Malformed request lines.
        assert!(matches!(parse_over_tcp(b""), ParseOutcome::BadRequest(_)));
        assert!(matches!(
            parse_over_tcp(b"POST\r\n\r\n"),
            ParseOutcome::BadRequest(_)
        ));
        assert!(matches!(
            parse_over_tcp(b"POST /hook/only-two\r\n\r\n"),
            ParseOutcome::BadRequest(_)
        ));
        assert!(matches!(
            parse_over_tcp(b"POST /hook HTTP/1.1 extra\r\n\r\n"),
            ParseOutcome::BadRequest(_)
        ));
        assert!(matches!(
            parse_over_tcp(b"POST /hook HTTP/2.0\r\n\r\n"),
            ParseOutcome::BadRequest(_)
        ));
        assert!(matches!(
            parse_over_tcp(b"POST /hook HTTP/1.1\r\nBrokenHeader\r\n\r\n"),
            ParseOutcome::BadRequest("malformed header")
        ));

        // Invalid UTF-8 in the request head.
        assert!(matches!(
            parse_over_tcp(b"POST /hook HTTP/1.1\r\nX-Bad: \xff\r\n\r\n"),
            ParseOutcome::BadRequest("invalid utf-8")
        ));

        // Duplicate Host and duplicate Content-Length.
        assert!(matches!(
            parse_over_tcp(
                b"POST /hook HTTP/1.1\r\nHost: 127.0.0.1\r\nHost: evil.example\r\n\r\n"
            ),
            ParseOutcome::BadRequest("duplicate host")
        ));
        assert!(matches!(
            parse_over_tcp(
                b"POST /hook HTTP/1.1\r\nContent-Length: 1\r\nContent-Length: 1\r\n\r\nx"
            ),
            ParseOutcome::BadRequest("duplicate header")
        ));

        // Invalid / unsupported framing.
        assert!(matches!(
            parse_over_tcp(b"POST /hook HTTP/1.1\r\nContent-Length: nope\r\n\r\n"),
            ParseOutcome::BadRequest("invalid content-length")
        ));
        assert!(matches!(
            parse_over_tcp(b"POST /hook HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n"),
            ParseOutcome::BadRequest("chunked encoding not supported")
        ));
        let oversized_body = format!(
            "POST /hook HTTP/1.1\r\nContent-Length: {}\r\n\r\n",
            MAX_BODY_BYTES + 1
        );
        assert!(matches!(
            parse_over_tcp(oversized_body.as_bytes()),
            ParseOutcome::TooLarge
        ));

        // Oversized header block.
        let huge_header = format!(
            "POST /hook HTTP/1.1\r\nX-Big: {}\r\n\r\n",
            "a".repeat(MAX_HEADER_BYTES)
        );
        assert!(matches!(
            parse_over_tcp(huge_header.as_bytes()),
            ParseOutcome::BadRequest("headers too large")
        ));

        // Partial EOF before headers complete or with a truncated body.
        assert!(matches!(
            parse_over_tcp(b"POST /hook HTTP/1.1\r\nHost: 127.0.0.1"),
            ParseOutcome::BadRequest("incomplete headers")
        ));
        assert!(matches!(
            parse_over_tcp(b"POST /hook HTTP/1.1\r\nContent-Length: 10\r\n\r\nabc"),
            ParseOutcome::BadRequest("incomplete body")
        ));
    }

    #[test]
    fn http_parser_handles_missing_content_length_and_slow_reads() {
        let parsed = parse_over_tcp(
            b"POST /hook/abc?source=test HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        );
        match parsed {
            ParseOutcome::Ok(method, path, headers, body) => {
                assert_eq!(method, "POST");
                assert_eq!(path, "/hook/abc");
                assert_eq!(headers.get("host").map(String::as_str), Some("127.0.0.1"));
                assert_eq!(body, "");
            }
            _ => panic!("expected valid request"),
        }

        let parsed = slow_parse_over_tcp(
            b"POST /hook/abc HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 5\r\n\r\n",
            b"hello",
        );
        match parsed {
            ParseOutcome::Ok(method, path, _headers, body) => {
                assert_eq!(method, "POST");
                assert_eq!(path, "/hook/abc");
                assert_eq!(body, "hello");
            }
            _ => panic!("expected slow request to complete"),
        }
    }
}
