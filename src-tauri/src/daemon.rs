//! OpenClaw-class Authenticated Loopback HTTP Daemon.
//!
//! Security invariants:
//! - Binds strictly to `127.0.0.1:<port>` (never `0.0.0.0`).
//! - Generates a fresh 256-bit CSPRNG bearer token via `getrandom` on every
//!   start, held strictly in memory (never written to disk or logged).
//! - Constant-time bearer comparison for every `/v1/*` route.
//! - Reuses `agent_engine::start_engine_run_inner` so trust checks, breaker
//!   gates, budget limits, dynamic MCP mounting, SSE streaming, and closed-loop
//!   learning are identical to desktop IPC runs.

use crate::agent_engine::{
    approve_engine_run_inner, cancel_engine_run_inner, poll_engine_run_inner,
    start_engine_run_inner, AgentEngineState, ApprovalDecision,
};
use crate::agent_store::{list_sessions, search_memories, AgentStoreState};
use serde::Deserialize;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;

#[derive(Clone, Debug, Serialize)]
struct ExtJob {
    id: String,
    action: String,
    args: Value,
}

#[derive(Default)]
struct ExtBridge {
    pending: VecDeque<ExtJob>,
    results: HashMap<String, Result<Value, String>>,
    last_poll_ms: u64,
}

static EXT_BRIDGE: OnceLock<Mutex<ExtBridge>> = OnceLock::new();
static EXT_JOB_SEQ: AtomicU64 = AtomicU64::new(1);
/// The Companion extension polls every 900 ms; treat the bridge as connected
/// while a poll landed within this window.
const EXTENSION_CONNECTED_WINDOW_MS: u64 = 12_000;

fn ext_bridge() -> &'static Mutex<ExtBridge> {
    EXT_BRIDGE.get_or_init(|| Mutex::new(ExtBridge::default()))
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn ext_bridge_poll() -> Option<ExtJob> {
    let mut g = ext_bridge().lock().ok()?;
    g.last_poll_ms = now_epoch_ms();
    g.pending.pop_front()
}

fn ext_bridge_resolve(id: &str, ok: bool, result: Value, error: Option<String>) -> bool {
    let Ok(mut g) = ext_bridge().lock() else {
        return false;
    };
    if g.results.len() > 64 {
        g.results.clear();
    }
    let val = if ok {
        Ok(result)
    } else {
        Err(error.unwrap_or_else(|| "Extension action failed".into()))
    };
    g.results.insert(id.to_string(), val);
    true
}

/// Dispatches a live action to the connected KOVA WORK Chromium MV3 extension.
pub(crate) fn run_extension_action(
    action: &str,
    args: Value,
    timeout: Duration,
) -> Result<Value, String> {
    let id = format!("ext-{}", EXT_JOB_SEQ.fetch_add(1, Ordering::Relaxed));
    {
        let mut g = ext_bridge().lock().map_err(|_| "extension bridge lock poisoned")?;
        let last = g.last_poll_ms;
        if last == 0 || now_epoch_ms().saturating_sub(last) > EXTENSION_CONNECTED_WINDOW_MS {
            return Err("Chromium extension is not connected. Open KOVA WORK Companion in Chrome/Chromium, enable Live control, and paste the daemon token (port 48129).".into());
        }
        if g.pending.len() >= 16 {
            return Err("Too many pending browser actions".into());
        }
        g.pending.push_back(ExtJob {
            id: id.clone(),
            action: action.to_string(),
            args,
        });
    }
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Ok(mut g) = ext_bridge().lock() {
            if let Some(res) = g.results.remove(&id) {
                return res;
            }
        }
        thread::sleep(Duration::from_millis(45));
    }
    if let Ok(mut g) = ext_bridge().lock() {
        g.pending.retain(|j| j.id != id);
    }
    Err("Timed out waiting for Chromium extension response".into())
}

pub const DEFAULT_DAEMON_PORT: u16 = 48129;
const MAX_BODY_BYTES: usize = 512 * 1024;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_HEADERS: usize = 64;
const REQUEST_DEADLINE: Duration = Duration::from_secs(5);

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DaemonStatus {
    pub running: bool,
    pub port: u16,
    pub url: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionBridgeStatus {
    pub connected: bool,
    pub last_poll_ms: Option<u64>,
}

/// True when the KOVA WORK Companion extension polled the daemon recently.
/// Mirrors the liveness check used by `run_extension_action`.
#[tauri::command]
pub fn extension_bridge_status() -> ExtensionBridgeStatus {
    match ext_bridge().lock() {
        Ok(g) => ExtensionBridgeStatus {
            connected: g.last_poll_ms != 0
                && now_epoch_ms().saturating_sub(g.last_poll_ms) <= EXTENSION_CONNECTED_WINDOW_MS,
            last_poll_ms: if g.last_poll_ms == 0 { None } else { Some(g.last_poll_ms) },
        },
        Err(_) => ExtensionBridgeStatus { connected: false, last_poll_ms: None },
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DaemonStartResult {
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub token: String,
}

struct RunningDaemon {
    port: u16,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

#[derive(Default)]
pub struct DaemonState(Mutex<Option<RunningDaemon>>);

impl DaemonState {
    pub fn stop(&self) {
        let taken = self.0.lock().ok().and_then(|mut g| g.take());
        if let Some(mut d) = taken {
            d.stop.store(true, Ordering::Relaxed);
            // Wake blocking accept() immediately on loopback.
            let _ = TcpStream::connect_timeout(
                &std::net::SocketAddr::from(([127, 0, 0, 1], d.port)),
                Duration::from_millis(200),
            );
            if let Some(t) = d.thread.take() {
                let _ = t.join();
            }
        }
    }
}

fn generate_bearer_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|e| format!("CSPRNG failed: {e}"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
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

fn authorize_header(headers: &HashMap<String, String>, expected_token: &str) -> bool {
    let Some(val) = headers.get("authorization") else {
        return false;
    };
    let Some(provided) = val.strip_prefix("Bearer ").or_else(|| val.strip_prefix("bearer ")) else {
        return false;
    };
    constant_time_eq(provided.trim().as_bytes(), expected_token.as_bytes())
}

fn send_json(stream: &mut TcpStream, status: &str, body: &str) {
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

enum ParsedRequest {
    Ok {
        method: String,
        target: String,
        headers: HashMap<String, String>,
        body: String,
    },
    Error(&'static str, &'static str),
}

fn read_http_request(stream: &mut TcpStream) -> ParsedRequest {
    let deadline = Instant::now() + REQUEST_DEADLINE;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let mut header_end = None;

    loop {
        if Instant::now() >= deadline {
            return ParsedRequest::Error("408 Request Timeout", "request timeout");
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let end = pos + 4;
                    if end > MAX_HEADER_BYTES {
                        return ParsedRequest::Error("431 Request Header Fields Too Large", "headers too large");
                    }
                    header_end = Some(end);
                    break;
                }
                if buf.len() >= MAX_HEADER_BYTES {
                    return ParsedRequest::Error("431 Request Header Fields Too Large", "headers too large");
                }
            }
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => return ParsedRequest::Error("400 Bad Request", "read error"),
        }
    }

    let Some(h_end) = header_end else {
        return ParsedRequest::Error("400 Bad Request", "incomplete headers");
    };
    let head = String::from_utf8_lossy(&buf[..h_end - 4]);
    let mut lines = head.split("\r\n");
    let Some(req_line) = lines.next() else {
        return ParsedRequest::Error("400 Bad Request", "missing request line");
    };
    let mut parts = req_line.split_whitespace();
    let (Some(method), Some(target), Some(_ver)) = (parts.next(), parts.next(), parts.next()) else {
        return ParsedRequest::Error("400 Bad Request", "malformed request line");
    };

    let mut headers = HashMap::new();
    for line in lines.take(MAX_HEADERS) {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_len: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    if content_len > MAX_BODY_BYTES {
        return ParsedRequest::Error("413 Payload Too Large", "body exceeds limit");
    }

    let mut body_bytes = buf[h_end..].to_vec();
    while body_bytes.len() < content_len {
        if Instant::now() >= deadline {
            return ParsedRequest::Error("408 Request Timeout", "body timeout");
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                body_bytes.extend_from_slice(&chunk[..n]);
                if body_bytes.len() > MAX_BODY_BYTES {
                    return ParsedRequest::Error("413 Payload Too Large", "body exceeds limit");
                }
            }
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => return ParsedRequest::Error("400 Bad Request", "body read error"),
        }
    }
    body_bytes.truncate(content_len);
    let body = String::from_utf8_lossy(&body_bytes).to_string();

    ParsedRequest::Ok {
        method: method.to_ascii_uppercase(),
        target: target.to_string(),
        headers,
        body,
    }
}

fn split_target(target: &str) -> (&str, HashMap<String, String>) {
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p, q),
        None => (target, ""),
    };
    let mut params = HashMap::new();
    for pair in query.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        params.insert(percent_decode(k), percent_decode(v));
    }
    (path, params)
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                } else {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartRunPayload {
    workspace_id: String,
    provider: String,
    model: String,
    repo_cwd: String,
    prompt: String,
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    secret_name: Option<String>,
    #[serde(default)]
    max_turns: Option<usize>,
    #[serde(default)]
    permission_mode: Option<crate::agent_engine::PermissionMode>,
}

fn handle_request(
    stream: &mut TcpStream,
    token: &str,
    engine_state: &AgentEngineState,
    store_state: &AgentStoreState,
) {
    let (method, target, headers, body) = match read_http_request(stream) {
        ParsedRequest::Ok {
            method,
            target,
            headers,
            body,
        } => (method, target, headers, body),
        ParsedRequest::Error(status, msg) => {
            send_json(stream, status, &json!({ "error": msg }).to_string());
            return;
        }
    };

    let (path, params) = split_target(&target);
    if method == "GET" && path == "/health" {
        send_json(
            stream,
            "200 OK",
            &json!({
                "ok": true,
                "service": "kova-daemon",
                "version": env!("CARGO_PKG_VERSION")
            })
            .to_string(),
        );
        return;
    }

    if !path.starts_with("/v1/") {
        send_json(stream, "404 Not Found", &json!({ "error": "not found" }).to_string());
        return;
    }
    if !authorize_header(&headers, token) {
        send_json(
            stream,
            "401 Unauthorized",
            &json!({ "error": "missing or invalid bearer token" }).to_string(),
        );
        return;
    }

    match (method.as_str(), path) {
        ("GET", "/v1/sessions") => {
            let ws = params.get("workspaceId").map(String::as_str).unwrap_or("");
            let res = store_state
                .0
                .lock()
                .map_err(|_| "store lock poisoned".to_string())
                .and_then(|conn| list_sessions(&conn, ws));
            match res {
                Ok(sessions) => send_json(stream, "200 OK", &json!({ "sessions": sessions }).to_string()),
                Err(e) => send_json(stream, "400 Bad Request", &json!({ "error": e }).to_string()),
            }
        }
        ("GET", "/v1/memory") => {
            let ws = params.get("workspaceId").map(String::as_str).unwrap_or("");
            let q = params.get("q").map(String::as_str).unwrap_or("");
            let limit = params
                .get("limit")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(10)
                .clamp(1, 50);
            let res = store_state
                .0
                .lock()
                .map_err(|_| "store lock poisoned".to_string())
                .and_then(|conn| search_memories(&conn, ws, q, limit));
            match res {
                Ok(memories) => send_json(stream, "200 OK", &json!({ "memories": memories }).to_string()),
                Err(e) => send_json(stream, "400 Bad Request", &json!({ "error": e }).to_string()),
            }
        }
        ("GET", "/v1/extension/poll") => {
            let job = ext_bridge_poll();
            send_json(stream, "200 OK", &json!({ "job": job }).to_string());
        }
        ("POST", "/v1/extension/result") => {
            #[derive(Deserialize)]
            struct ExtResultPayload {
                id: String,
                ok: bool,
                #[serde(default)]
                result: Value,
                #[serde(default)]
                error: Option<String>,
            }
            let payload: ExtResultPayload = match serde_json::from_str(&body) {
                Ok(v) => v,
                Err(e) => {
                    send_json(stream, "400 Bad Request", &json!({ "error": format!("invalid JSON: {e}") }).to_string());
                    return;
                }
            };
            let ok = ext_bridge_resolve(&payload.id, payload.ok, payload.result, payload.error);
            send_json(stream, "200 OK", &json!({ "ok": ok }).to_string());
        }
        ("POST", "/v1/runs") => {
            let payload: StartRunPayload = match serde_json::from_str(&body) {
                Ok(p) => p,
                Err(e) => {
                    send_json(
                        stream,
                        "400 Bad Request",
                        &json!({ "error": format!("invalid JSON: {e}") }).to_string(),
                    );
                    return;
                }
            };
            match start_engine_run_inner(
                engine_state,
                store_state,
                payload.workspace_id,
                payload.provider,
                payload.model,
                payload.repo_cwd,
                payload.prompt,
                payload.session_id,
                payload.secret_name,
                payload.max_turns,
                payload.permission_mode,
                None,
                None,
            ) {
                Ok(handle) => send_json(stream, "202 Accepted", &json!(handle).to_string()),
                Err(e) => send_json(stream, "400 Bad Request", &json!({ "error": e }).to_string()),
            }
        }
        ("GET", p) if p.starts_with("/v1/runs/") => {
            let run_id = p.strip_prefix("/v1/runs/").unwrap_or("");
            if run_id.is_empty() || run_id.contains('/') {
                send_json(stream, "404 Not Found", &json!({ "error": "invalid run id" }).to_string());
                return;
            }
            match poll_engine_run_inner(engine_state, run_id) {
                Ok(snap) => send_json(stream, "200 OK", &json!(snap).to_string()),
                Err(e) => send_json(stream, "404 Not Found", &json!({ "error": e }).to_string()),
            }
        }
        ("POST", p) if p.starts_with("/v1/runs/") && p.ends_with("/approve") => {
            let run_id = p
                .strip_prefix("/v1/runs/")
                .and_then(|s| s.strip_suffix("/approve"))
                .unwrap_or("");
            if run_id.is_empty() || run_id.contains('/') {
                send_json(stream, "404 Not Found", &json!({ "error": "invalid run id" }).to_string());
                return;
            }
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct ApprovePayload {
                call_id: String,
                decision: ApprovalDecision,
            }
            let payload: ApprovePayload = match serde_json::from_str(&body) {
                Ok(v) => v,
                Err(e) => {
                    send_json(stream, "400 Bad Request", &json!({ "error": format!("invalid JSON: {e}") }).to_string());
                    return;
                }
            };
            match approve_engine_run_inner(engine_state, run_id, &payload.call_id, payload.decision) {
                Ok(val) => send_json(stream, "200 OK", &val.to_string()),
                Err(e) => send_json(stream, "404 Not Found", &json!({ "error": e }).to_string()),
            }
        }
        ("POST", p) if p.starts_with("/v1/runs/") && p.ends_with("/cancel") => {
            let run_id = p
                .strip_prefix("/v1/runs/")
                .and_then(|s| s.strip_suffix("/cancel"))
                .unwrap_or("");
            if run_id.is_empty() || run_id.contains('/') {
                send_json(stream, "404 Not Found", &json!({ "error": "invalid run id" }).to_string());
                return;
            }
            match cancel_engine_run_inner(engine_state, run_id) {
                Ok(val) => send_json(stream, "200 OK", &val.to_string()),
                Err(e) => send_json(stream, "404 Not Found", &json!({ "error": e }).to_string()),
            }
        }
        _ => send_json(stream, "404 Not Found", &json!({ "error": "route not found" }).to_string()),
    }
}

fn spawn_daemon(
    requested_port: u16,
    engine_state: AgentEngineState,
    store_state: AgentStoreState,
) -> Result<(RunningDaemon, String), String> {
    let listener = TcpListener::bind(("127.0.0.1", requested_port))
        .map_err(|e| format!("Failed binding loopback daemon on 127.0.0.1:{requested_port}: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed reading bound daemon address: {e}"))?
        .port();
    let token = generate_bearer_token()?;
    let token_worker = token.clone();
    let stop = Arc::new(AtomicBool::new(false));
    let stop_worker = Arc::clone(&stop);

    let thread = thread::spawn(move || {
        for incoming in listener.incoming() {
            if stop_worker.load(Ordering::Relaxed) {
                break;
            }
            let Ok(mut stream) = incoming else {
                continue;
            };
            if stop_worker.load(Ordering::Relaxed) {
                break;
            }
            handle_request(&mut stream, &token_worker, &engine_state, &store_state);
        }
    });

    Ok((
        RunningDaemon {
            port,
            stop,
            thread: Some(thread),
        },
        token,
    ))
}

#[tauri::command]
pub fn daemon_status(state: State<'_, DaemonState>) -> Result<DaemonStatus, String> {
    let guard = state.0.lock().map_err(|_| "daemon lock poisoned")?;
    match guard.as_ref() {
        Some(d) => Ok(DaemonStatus {
            running: true,
            port: d.port,
            url: format!("http://127.0.0.1:{}", d.port),
        }),
        None => Ok(DaemonStatus {
            running: false,
            port: DEFAULT_DAEMON_PORT,
            url: format!("http://127.0.0.1:{DEFAULT_DAEMON_PORT}"),
        }),
    }
}

#[tauri::command]
pub fn daemon_start(
    daemon_state: State<'_, DaemonState>,
    engine_state: State<'_, AgentEngineState>,
    store_state: State<'_, AgentStoreState>,
    port: Option<u16>,
) -> Result<DaemonStartResult, String> {
    let requested = port.unwrap_or(DEFAULT_DAEMON_PORT);
    if requested != 0 && requested < 1024 {
        return Err("Daemon port must be between 1024 and 65535".into());
    }
    daemon_state.stop();
    let (running, token) = spawn_daemon(
        requested,
        engine_state.inner().clone(),
        store_state.inner().clone(),
    )?;
    let bound_port = running.port;
    *daemon_state.0.lock().map_err(|_| "daemon lock poisoned")? = Some(running);
    Ok(DaemonStartResult {
        running: true,
        port: bound_port,
        url: format!("http://127.0.0.1:{bound_port}"),
        token,
    })
}

#[tauri::command]
pub fn daemon_stop(state: State<'_, DaemonState>) -> Result<DaemonStatus, String> {
    state.stop();
    Ok(DaemonStatus {
        running: false,
        port: DEFAULT_DAEMON_PORT,
        url: format!("http://127.0.0.1:{DEFAULT_DAEMON_PORT}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_store::create_session;

    fn http_get(port: u16, path: &str, auth: Option<&str>) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let auth_hdr = auth
            .map(|t| format!("Authorization: Bearer {t}\r\n"))
            .unwrap_or_default();
        let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth_hdr}Connection: close\r\n\r\n");
        s.write_all(req.as_bytes()).unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        out
    }

    #[test]
    fn constant_time_bearer_auth_checks_exact_token() {
        let mut hdrs = HashMap::new();
        hdrs.insert("authorization".into(), "Bearer abcdef1234".into());
        assert!(authorize_header(&hdrs, "abcdef1234"));
        assert!(!authorize_header(&hdrs, "abcdef1235"));
        assert!(!authorize_header(&hdrs, "abcdef123"));
        assert!(!authorize_header(&HashMap::new(), "abcdef1234"));
    }

    #[test]
    fn loopback_daemon_serves_health_rejects_unauth_and_lists_sessions() {
        let store = AgentStoreState::open_in_memory().unwrap();
        {
            let conn = store.0.lock().unwrap();
            create_session(&conn, "company", "Daemon test", "/tmp", "openrouter", "openai/gpt-4o-mini").unwrap();
        }
        let engine = AgentEngineState::default();
        let (running, token) = spawn_daemon(0, engine, store).unwrap();
        let port = running.port;
        let state = DaemonState(Mutex::new(Some(running)));

        let health = http_get(port, "/health", None);
        assert!(health.starts_with("HTTP/1.1 200 OK"));
        assert!(health.contains("kova-daemon"));

        let unauth = http_get(port, "/v1/sessions?workspaceId=company", None);
        assert!(unauth.starts_with("HTTP/1.1 401 Unauthorized"));

        let bad_tok = http_get(port, "/v1/sessions?workspaceId=company", Some("wrong"));
        assert!(bad_tok.starts_with("HTTP/1.1 401 Unauthorized"));

        let ok = http_get(port, "/v1/sessions?workspaceId=company", Some(&token));
        assert!(ok.starts_with("HTTP/1.1 200 OK"));
        assert!(ok.contains("Daemon test"));

        state.stop();
    }

    #[test]
    fn extension_bridge_queues_and_resolves_jobs() {
        {
            let mut g = ext_bridge().lock().unwrap();
            g.pending.clear();
            g.results.clear();
            g.last_poll_ms = now_epoch_ms();
        }
        let h = thread::spawn(|| {
            run_extension_action("list_tabs", json!({}), Duration::from_secs(2))
        });
        thread::sleep(Duration::from_millis(60));
        let job = ext_bridge_poll().expect("expected queued extension job");
        assert_eq!(job.action, "list_tabs");
        assert!(ext_bridge_resolve(&job.id, true, json!([{ "title": "Docs" }]), None));
        let res = h.join().unwrap().unwrap();
        assert_eq!(res[0]["title"], "Docs");
    }
}
