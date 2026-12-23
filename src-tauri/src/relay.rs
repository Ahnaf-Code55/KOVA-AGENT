use crate::util::now_epoch_ms;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

const DEFAULT_RELAY_PORT: u16 = 48120;
const MAX_BODY_BYTES: usize = 256 * 1024;
const MAX_MESSAGES_PER_ROOM: usize = 200;
const MAX_ROOMS: usize = 64;
const REQUEST_DEADLINE: Duration = Duration::from_secs(5);
static RELAY_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RelayMessage {
    pub id: String,
    pub room_id: String,
    pub sender: String,
    pub body: String,
    pub sent_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayStatus {
    pub running: bool,
    pub host: String,
    pub port: u16,
    pub url: String,
    pub auth_enabled: bool,
    pub rooms: usize,
    pub total_messages: usize,
}

struct RelayThread {
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

#[derive(Default)]
pub struct RelayState {
    running: Arc<AtomicBool>,
    host: Arc<Mutex<String>>,
    port: Arc<Mutex<u16>>,
    auth_enabled: Arc<AtomicBool>,
    rooms: Arc<Mutex<HashMap<String, Vec<RelayMessage>>>>,
    thread: Mutex<Option<RelayThread>>,
}

impl RelayState {
    pub fn stop(&self) {
        let taken = self.thread.lock().ok().and_then(|mut g| g.take());
        if let Some(mut t) = taken {
            t.stop.store(true, Ordering::Relaxed);
            if let Some(h) = t.handle.take() {
                let _ = h.join();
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

fn valid_room_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn push_room_message(
    rooms: &Mutex<HashMap<String, Vec<RelayMessage>>>,
    room_id: &str,
    sender: &str,
    body: &str,
) -> Result<RelayMessage, String> {
    if !valid_room_id(room_id) {
        return Err("invalid room id".to_string());
    }
    let text = body.trim();
    if text.is_empty() {
        return Err("empty body".to_string());
    }
    let seq = RELAY_SEQ.fetch_add(1, Ordering::Relaxed);
    let msg = RelayMessage {
        id: format!("rel-{}-{seq}", now_epoch_ms()),
        room_id: room_id.to_string(),
        sender: sender.chars().take(64).collect(),
        body: text.chars().take(8192).collect(),
        sent_at: now_epoch_ms(),
    };
    let mut map = rooms.lock().map_err(|_| "rooms lock poisoned".to_string())?;
    if !map.contains_key(room_id) && map.len() >= MAX_ROOMS {
        return Err("room limit".to_string());
    }
    let list = map.entry(room_id.to_string()).or_default();
    list.push(msg.clone());
    if list.len() > MAX_MESSAGES_PER_ROOM {
        let drop_n = list.len() - MAX_MESSAGES_PER_ROOM;
        list.drain(0..drop_n);
    }
    Ok(msg)
}

fn read_room_messages(
    rooms: &Mutex<HashMap<String, Vec<RelayMessage>>>,
    room_id: &str,
    limit: usize,
) -> Result<Vec<RelayMessage>, String> {
    if !valid_room_id(room_id) {
        return Err("invalid room id".to_string());
    }
    let take = limit.clamp(1, MAX_MESSAGES_PER_ROOM);
    let map = rooms.lock().map_err(|_| "rooms lock poisoned".to_string())?;
    let msgs = map.get(room_id).cloned().unwrap_or_default();
    let start = msgs.len().saturating_sub(take);
    Ok(msgs[start..].to_vec())
}

fn send_json(stream: &mut TcpStream, status: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_loopback_host(host: &str) -> bool {
    matches!(host.trim(), "127.0.0.1" | "localhost" | "::1")
}

fn bearer_matches(auth_header: Option<&str>, expected: &str) -> bool {
    let Some(raw) = auth_header else {
        return false;
    };
    let Some(token) = raw
        .trim()
        .strip_prefix("Bearer ")
        .or_else(|| raw.trim().strip_prefix("bearer "))
    else {
        return false;
    };
    constant_time_eq(token.trim().as_bytes(), expected.as_bytes())
}

fn read_request(stream: &mut TcpStream) -> Option<(String, String, Option<String>, String)> {
    let deadline = Instant::now() + REQUEST_DEADLINE;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let mut header_end = None;
    loop {
        if Instant::now() >= deadline {
            return None;
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    break;
                }
                if buf.len() > 16 * 1024 {
                    return None;
                }
            }
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => return None,
        }
    }
    let h_end = header_end?;
    let head = String::from_utf8_lossy(&buf[..h_end]);
    let mut lines = head.split("\r\n");
    let req_line = lines.next()?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next()?.to_ascii_uppercase();
    let path = parts.next()?.split('?').next().unwrap_or("/").to_string();

    let mut content_len = 0usize;
    let mut auth_header: Option<String> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            if key.eq_ignore_ascii_case("content-length") {
                content_len = v.trim().parse::<usize>().ok()?;
                if content_len > MAX_BODY_BYTES {
                    return None;
                }
            } else if key.eq_ignore_ascii_case("authorization") {
                auth_header = Some(v.trim().to_string());
            }
        }
    }
    let mut body = buf[h_end..].to_vec();
    while body.len() < content_len {
        if Instant::now() >= deadline {
            return None;
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(_) => return None,
        }
    }
    body.truncate(content_len);
    Some((method, path, auth_header, String::from_utf8_lossy(&body).to_string()))
}

#[tauri::command]
pub fn relay_status(state: State<'_, RelayState>) -> RelayStatus {
    let running = state.running.load(Ordering::Relaxed);
    let host = state
        .host
        .lock()
        .ok()
        .filter(|h| !h.is_empty())
        .map(|h| h.clone())
        .unwrap_or_else(|| "127.0.0.1".to_string());
    let port = state.port.lock().map(|p| *p).unwrap_or(DEFAULT_RELAY_PORT);
    let auth_enabled = state.auth_enabled.load(Ordering::Relaxed);
    let (rooms, total_messages) = state
        .rooms
        .lock()
        .map(|m| (m.len(), m.values().map(|v| v.len()).sum()))
        .unwrap_or((0, 0));
    RelayStatus {
        running,
        url: format!("http://{host}:{port}"),
        host,
        port,
        auth_enabled,
        rooms,
        total_messages,
    }
}

#[tauri::command]
pub fn relay_stop(state: State<'_, RelayState>) -> RelayStatus {
    state.stop();
    relay_status(state)
}

#[tauri::command]
pub fn relay_list_rooms(state: State<'_, RelayState>) -> Vec<String> {
    let ids = state
        .rooms
        .lock()
        .map(|m| m.keys().cloned().collect::<Vec<String>>())
        .unwrap_or_default();
    let mut ids = ids;
    ids.sort();
    ids
}

#[tauri::command]
pub fn relay_list_messages(
    state: State<'_, RelayState>,
    room_id: String,
    limit: Option<usize>,
) -> Result<Vec<RelayMessage>, String> {
    read_room_messages(&state.rooms, &room_id, limit.unwrap_or(MAX_MESSAGES_PER_ROOM))
}

#[tauri::command]
pub fn relay_send_message(
    app: AppHandle,
    state: State<'_, RelayState>,
    room_id: String,
    sender: String,
    body: String,
) -> Result<RelayMessage, String> {
    let msg = push_room_message(&state.rooms, &room_id, &sender, &body)?;
    let _ = app.emit("relay:message", msg.clone());
    Ok(msg)
}

#[tauri::command]
pub fn relay_start(
    app: AppHandle,
    state: State<'_, RelayState>,
    port: Option<u16>,
    bind_host: Option<String>,
) -> Result<RelayStatus, String> {
    if state.running.load(Ordering::Relaxed) {
        return Ok(relay_status(state));
    }
    state.stop();
    let bind_port = port.unwrap_or(DEFAULT_RELAY_PORT);
    if bind_port < 1024 {
        return Err("port must be >= 1024".to_string());
    }
    let host = bind_host
        .map(|h| h.trim().to_string())
        .filter(|h| !h.is_empty())
        .unwrap_or_else(|| "127.0.0.1".to_string());
    let auth_token = crate::secrets::read_secret_internal("relay_token");
    if !is_loopback_host(&host) && auth_token.is_none() {
        return Err(
            "non-loopback relay bind requires secret 'relay_token' in vault (fail-closed)"
                .to_string(),
        );
    }

    let listener = TcpListener::bind((host.as_str(), bind_port))
        .map_err(|e| format!("failed to bind relay on {host}:{bind_port}: {e}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("nonblocking failed: {e}"))?;

    if let Ok(mut h) = state.host.lock() {
        *h = host;
    }
    if let Ok(mut p) = state.port.lock() {
        *p = bind_port;
    }
    state
        .auth_enabled
        .store(auth_token.is_some(), Ordering::Relaxed);
    state.running.store(true, Ordering::Relaxed);

    let stop = Arc::new(AtomicBool::new(false));
    let stop_flag = stop.clone();
    let running_flag = state.running.clone();
    let rooms = state.rooms.clone();

    let handle = std::thread::spawn(move || {
        let _guard = RunningGuard(running_flag);
        while !stop_flag.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let Some((method, path, auth_hdr, body)) = read_request(&mut stream) else {
                        send_json(&mut stream, "400 Bad Request", r#"{"ok":false}"#);
                        continue;
                    };
                    if method == "GET" && path == "/health" {
                        send_json(
                            &mut stream,
                            "200 OK",
                            r#"{"ok":true,"service":"kova-agent-relay-rust"}"#,
                        );
                        continue;
                    }
                    if let Some(ref expected) = auth_token {
                        if !bearer_matches(auth_hdr.as_deref(), expected) {
                            send_json(
                                &mut stream,
                                "401 Unauthorized",
                                r#"{"ok":false,"error":"unauthorized"}"#,
                            );
                            continue;
                        }
                    }
                    if let Some(rest) = path.strip_prefix("/rooms/") {
                        let room_id = rest.trim_end_matches("/messages").trim_matches('/');
                        if !valid_room_id(room_id) {
                            send_json(&mut stream, "400 Bad Request", r#"{"ok":false,"error":"invalid room id"}"#);
                        } else if method == "GET" {
                            let msgs = rooms
                                .lock()
                                .ok()
                                .and_then(|m| m.get(room_id).cloned())
                                .unwrap_or_default();
                            let out = json!({ "ok": true, "roomId": room_id, "messages": msgs }).to_string();
                            send_json(&mut stream, "200 OK", &out);
                        } else if method == "POST" {
                            let v: Value = serde_json::from_str(&body).unwrap_or_else(|_| json!({}));
                            let sender = v.get("sender").and_then(|x| x.as_str()).unwrap_or("peer");
                            let text = v.get("body").and_then(|x| x.as_str()).unwrap_or("");
                            match push_room_message(&rooms, room_id, sender, text) {
                                Ok(msg) => {
                                    let _ = app.emit("relay:message", msg.clone());
                                    send_json(&mut stream, "202 Accepted", &json!({ "ok": true, "message": msg }).to_string());
                                }
                                Err(err) => {
                                    let status = if err == "room limit" {
                                        "429 Too Many Requests"
                                    } else {
                                        "400 Bad Request"
                                    };
                                    send_json(&mut stream, status, &json!({ "ok": false, "error": err }).to_string());
                                }
                            }
                        } else {
                            send_json(&mut stream, "405 Method Not Allowed", r#"{"ok":false}"#);
                        }
                    } else {
                        send_json(&mut stream, "404 Not Found", r#"{"ok":false}"#);
                    }
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(80));
                }
                Err(_) => break,
            }
        }
    });

    if let Ok(mut slot) = state.thread.lock() {
        *slot = Some(RelayThread {
            stop,
            handle: Some(handle),
        });
    }
    Ok(relay_status(state))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_room_id_blocks_traversal() {
        assert!(valid_room_id("shared-office-1"));
        assert!(!valid_room_id("../escape"));
        assert!(!valid_room_id("a/b"));
        assert!(!valid_room_id(""));
    }

    #[test]
    fn relay_auth_helpers_fail_closed() {
        assert!(is_loopback_host("127.0.0.1"));
        assert!(is_loopback_host("localhost"));
        assert!(!is_loopback_host("0.0.0.0"));
        assert!(!is_loopback_host("192.168.1.50"));

        assert!(bearer_matches(Some("Bearer secret-123"), "secret-123"));
        assert!(!bearer_matches(Some("Bearer wrong"), "secret-123"));
        assert!(!bearer_matches(Some("Basic secret-123"), "secret-123"));
        assert!(!bearer_matches(None, "secret-123"));
    }

    #[test]
    fn room_isolation_and_message_validation() {
        let rooms = Mutex::new(HashMap::new());

        let m1 = push_room_message(&rooms, "room-a", "alice", "hello").unwrap();
        assert_eq!(m1.room_id, "room-a");
        assert_eq!(m1.sender, "alice");
        assert_eq!(m1.body, "hello");
        let m2 = push_room_message(&rooms, "room-b", "bob", "hi").unwrap();
        assert_eq!(m2.room_id, "room-b");

        // room-b messages do not leak into room-a and vice versa
        let a_msgs = read_room_messages(&rooms, "room-a", 10).unwrap();
        assert_eq!(a_msgs.len(), 1);
        assert_eq!(a_msgs[0].id, m1.id);
        let b_msgs = read_room_messages(&rooms, "room-b", 10).unwrap();
        assert_eq!(b_msgs.len(), 1);
        assert_eq!(b_msgs[0].id, m2.id);

        // invalid room ids rejected for both write and read
        assert!(push_room_message(&rooms, "../evil", "x", "y").is_err());
        assert!(push_room_message(&rooms, "", "x", "y").is_err());
        assert!(read_room_messages(&rooms, "../evil", 10).is_err());

        // empty / whitespace-only body rejected
        assert!(push_room_message(&rooms, "room-a", "x", "").is_err());
        assert!(push_room_message(&rooms, "room-a", "x", "   ").is_err());

        // sender truncated to 64 chars, body truncated to 8192 chars
        let long_sender = "x".repeat(100);
        let m3 = push_room_message(&rooms, "room-a", &long_sender, "t").unwrap();
        assert_eq!(m3.sender.len(), 64);
        let long_body = "z".repeat(9000);
        let m4 = push_room_message(&rooms, "room-a", "s", &long_body).unwrap();
        assert_eq!(m4.body.len(), 8192);
    }

    #[test]
    fn room_message_limit_caps_history() {
        let rooms = Mutex::new(HashMap::new());
        for i in 0..205u32 {
            push_room_message(&rooms, "room-a", "sender", &format!("msg {i}")).unwrap();
        }

        let msgs = read_room_messages(&rooms, "room-a", 200).unwrap();
        assert_eq!(msgs.len(), 200);
        assert_eq!(msgs[0].body, "msg 5");
        assert_eq!(msgs[199].body, "msg 204");

        // limit clamps: 0 -> 1, oversize -> MAX_MESSAGES_PER_ROOM
        let one = read_room_messages(&rooms, "room-a", 0).unwrap();
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].body, "msg 204");
        let big = read_room_messages(&rooms, "room-a", 9999).unwrap();
        assert_eq!(big.len(), 200);
        assert_eq!(big[0].body, "msg 5");
    }
}
