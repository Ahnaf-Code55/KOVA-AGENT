use crate::util::now_epoch_ms;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

const DEFAULT_RELAY_PORT: u16 = 48120;
const MAX_BODY_BYTES: usize = 256 * 1024;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_HEADERS: usize = 64;
const MAX_MESSAGES_PER_ROOM: usize = 200;
const MAX_ROOMS: usize = 64;
const REQUEST_DEADLINE: Duration = Duration::from_secs(5);
const ENVELOPE_NONCE_MIN_LEN: usize = 12;
const ENVELOPE_NONCE_MAX_LEN: usize = 128;
const ENVELOPE_CIPHERTEXT_MAX_LEN: usize = 65_536;
const E2E_KEY_BYTES: usize = 32;
const E2E_NONCE_BYTES: usize = 24;
const E2E_TAG_BYTES: usize = 16;
const E2E_MAX_PLAINTEXT_BYTES: usize = 48 * 1024;
const ENVELOPE_NONCE_CACHE_CAP: usize = 4_096;
const ENVELOPE_RATE_WINDOW_MS: u64 = 10_000;
const ENVELOPE_RATE_MAX_REQUESTS: usize = 60;
const ENVELOPE_RATE_MAX_CLIENTS: usize = 1_024;
const ENVELOPE_PRIVATE_MARKERS: [&str; 6] = [
    "BEGIN PRIVATE KEY",
    "BEGIN OPENSSH",
    "sk-",
    "ghp_",
    "gho_",
    "AKIA",
];
static RELAY_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone)]
struct ParsedRelayRequest {
    method: String,
    path: String,
    auth_header: Option<String>,
    host_header: Option<String>,
    origin_header: Option<String>,
    workspace: Option<String>,
    body: String,
}

#[cfg(test)]
type RequestParts = (String, String, Option<String>, Option<String>, String);

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RelayMessage {
    pub id: String,
    #[serde(default)]
    pub workspace_id: String,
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

/// Wire type for the E2E federation envelope (#102, delivered by #246).
///
/// AEAD is XChaCha20-Poly1305 from the audited `chacha20poly1305` crate (see
/// `encrypt_envelope_with_key` / `decrypt_envelope_with_key`); this struct is
/// only the serialized envelope that travels over HTTP/relay — ciphertext and
/// metadata, never plaintext or key bytes.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EncryptedEnvelope {
    pub workspace_id: String,
    pub room_id: String,
    pub key_id: String,
    pub nonce: String,
    pub ciphertext: String,
    pub sent_at: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvelopeForwardResult {
    pub accepted: bool,
    pub workspace_id: String,
    pub room_id: String,
    pub key_id: String,
    pub sent_at: u64,
    pub nonce_cache_size: usize,
    pub client_requests_in_window: usize,
}

struct NonceCache {
    cap: usize,
    seen: HashSet<String>,
    order: VecDeque<String>,
}

impl Default for NonceCache {
    fn default() -> Self {
        Self::new(ENVELOPE_NONCE_CACHE_CAP)
    }
}

impl NonceCache {
    fn new(cap: usize) -> Self {
        Self {
            cap: cap.max(1),
            seen: HashSet::new(),
            order: VecDeque::new(),
        }
    }

    fn check_and_insert(&mut self, key: String) -> Result<usize, String> {
        if self.seen.contains(&key) {
            return Err("replayed envelope nonce".to_string());
        }
        while self.order.len() >= self.cap {
            if let Some(evicted) = self.order.pop_front() {
                self.seen.remove(&evicted);
            }
        }
        self.seen.insert(key.clone());
        self.order.push_back(key);
        Ok(self.seen.len())
    }
}

struct ClientRateLimiter {
    window_ms: u64,
    max_requests: usize,
    max_clients: usize,
    buckets: HashMap<String, VecDeque<u64>>,
}

impl Default for ClientRateLimiter {
    fn default() -> Self {
        Self::new(
            ENVELOPE_RATE_WINDOW_MS,
            ENVELOPE_RATE_MAX_REQUESTS,
            ENVELOPE_RATE_MAX_CLIENTS,
        )
    }
}

impl ClientRateLimiter {
    fn new(window_ms: u64, max_requests: usize, max_clients: usize) -> Self {
        Self {
            window_ms: window_ms.max(1),
            max_requests: max_requests.max(1),
            max_clients: max_clients.max(1),
            buckets: HashMap::new(),
        }
    }

    fn allow(&mut self, client_id: &str, now_ms: u64) -> Result<usize, String> {
        let cutoff = now_ms.saturating_sub(self.window_ms);
        if !self.buckets.contains_key(client_id) && self.buckets.len() >= self.max_clients {
            self.buckets.retain(|_, hits| {
                while matches!(hits.front(), Some(&ts) if ts <= cutoff) {
                    hits.pop_front();
                }
                !hits.is_empty()
            });
            if self.buckets.len() >= self.max_clients {
                return Err("envelope rate limit client table full".to_string());
            }
        }
        let hits = self.buckets.entry(client_id.to_string()).or_default();
        while matches!(hits.front(), Some(&ts) if ts <= cutoff) {
            hits.pop_front();
        }
        if hits.len() >= self.max_requests {
            return Err("envelope rate limit exceeded".to_string());
        }
        hits.push_back(now_ms);
        Ok(hits.len())
    }
}

#[derive(Default)]
struct EnvelopeGate {
    nonces: NonceCache,
    limiter: ClientRateLimiter,
}

impl EnvelopeGate {
    fn admit(
        &mut self,
        client_id: &str,
        envelope: &EncryptedEnvelope,
        now_ms: u64,
    ) -> Result<EnvelopeForwardResult, String> {
        let client = normalize_client_id(client_id)?;
        let client_requests_in_window = self.limiter.allow(client, now_ms)?;
        validate_encrypted_envelope(envelope)?;
        let nonce_key = format!(
            "{}|{}|{}|{}",
            envelope.workspace_id,
            envelope.room_id,
            envelope.key_id,
            envelope.nonce.trim()
        );
        let nonce_cache_size = self.nonces.check_and_insert(nonce_key)?;
        Ok(EnvelopeForwardResult {
            accepted: true,
            workspace_id: envelope.workspace_id.clone(),
            room_id: envelope.room_id.clone(),
            key_id: envelope.key_id.clone(),
            sent_at: envelope.sent_at,
            nonce_cache_size,
            client_requests_in_window,
        })
    }
}

#[derive(Default)]
pub struct EnvelopeGateState(Arc<Mutex<EnvelopeGate>>);

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SafetyNumberInfo {
    pub workspace_id: String,
    pub room_id: String,
    pub key_id: String,
    pub safety_number: String,
    pub key_stored: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DecryptedEnvelope {
    pub workspace_id: String,
    pub room_id: String,
    pub key_id: String,
    pub sent_at: u64,
    pub plaintext: String,
    pub nonce_cache_size: usize,
    pub client_requests_in_window: usize,
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// Formats a SHA-256 digest of key material into 16 uppercase 4-char blocks,
/// matching `frontend-upgrade/src/relayFederation.ts:formatSafetyNumber`.
fn safety_number_from_key_material(key_bytes: &[u8]) -> String {
    let digest = Sha256::digest(key_bytes);
    let upper = hex_lower(&digest).to_ascii_uppercase();
    upper
        .as_bytes()
        .chunks(4)
        .map(|chunk| std::str::from_utf8(chunk).unwrap_or(""))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Deterministic, collision-resistant vault key name (always 34 ASCII chars)
/// derived from `(workspace_id, room_id, key_id)`.
fn e2e_vault_key_name(workspace_id: &str, room_id: &str, key_id: &str) -> String {
    let mut hasher = Sha256::new();
    for field in [workspace_id, room_id, key_id] {
        hasher.update((field.len() as u32).to_be_bytes());
        hasher.update(field.as_bytes());
    }
    let hex = hex_lower(&hasher.finalize());
    format!("relay_e2e_{}", &hex[..24])
}

/// Canonical length-prefixed AEAD associated data binding `(workspaceId, roomId, keyId, sentAt)`.
fn compute_envelope_aad(workspace_id: &str, room_id: &str, key_id: &str, sent_at: u64) -> Vec<u8> {
    let mut aad = Vec::with_capacity(workspace_id.len() + room_id.len() + key_id.len() + 20);
    for field in [workspace_id, room_id, key_id] {
        aad.extend_from_slice(&(field.len() as u32).to_be_bytes());
        aad.extend_from_slice(field.as_bytes());
    }
    aad.extend_from_slice(&sent_at.to_be_bytes());
    aad
}

fn encrypt_envelope_with_key(
    key: &[u8; E2E_KEY_BYTES],
    workspace_id: &str,
    room_id: &str,
    key_id: &str,
    plaintext: &str,
    sent_at: u64,
) -> Result<EncryptedEnvelope, String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace id".to_string());
    }
    if !valid_room_id(room_id) {
        return Err("invalid room id".to_string());
    }
    if !valid_room_id(key_id) {
        return Err("invalid key id".to_string());
    }
    if plaintext.is_empty() || plaintext.len() > E2E_MAX_PLAINTEXT_BYTES {
        return Err("plaintext must be 1..=49152 bytes".to_string());
    }
    let mut nonce = [0u8; E2E_NONCE_BYTES];
    getrandom::getrandom(&mut nonce).map_err(|e| format!("csprng failed: {e}"))?;
    let cipher = XChaCha20Poly1305::new(key.into());
    let aad = compute_envelope_aad(workspace_id, room_id, key_id, sent_at);
    let ct = cipher
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: plaintext.as_bytes(),
                aad: &aad,
            },
        )
        .map_err(|_| "envelope encryption failed".to_string())?;
    let env = EncryptedEnvelope {
        workspace_id: workspace_id.to_string(),
        room_id: room_id.to_string(),
        key_id: key_id.to_string(),
        nonce: BASE64_STD.encode(nonce),
        ciphertext: BASE64_STD.encode(ct),
        sent_at,
    };
    validate_encrypted_envelope(&env)?;
    Ok(env)
}

fn decrypt_envelope_with_key(
    key: &[u8; E2E_KEY_BYTES],
    envelope: &EncryptedEnvelope,
) -> Result<String, String> {
    validate_encrypted_envelope(envelope)?;
    let nonce_bytes = BASE64_STD
        .decode(envelope.nonce.trim())
        .map_err(|_| "invalid base64 nonce".to_string())?;
    if nonce_bytes.len() != E2E_NONCE_BYTES {
        return Err("envelope nonce must decode to 24 bytes".to_string());
    }
    let ct_bytes = BASE64_STD
        .decode(envelope.ciphertext.trim())
        .map_err(|_| "invalid base64 ciphertext".to_string())?;
    if ct_bytes.len() <= E2E_TAG_BYTES {
        return Err("envelope ciphertext too short".to_string());
    }
    let cipher = XChaCha20Poly1305::new(key.into());
    let aad = compute_envelope_aad(
        &envelope.workspace_id,
        &envelope.room_id,
        &envelope.key_id,
        envelope.sent_at,
    );
    let plain = cipher
        .decrypt(
            XNonce::from_slice(&nonce_bytes),
            Payload {
                msg: &ct_bytes,
                aad: &aad,
            },
        )
        .map_err(|_| "envelope decryption failed: authentication tag or AAD mismatch".to_string())?;
    String::from_utf8(plain).map_err(|_| "decrypted plaintext is not valid UTF-8".to_string())
}

fn load_room_key_from_vault(
    workspace_id: &str,
    room_id: &str,
    key_id: &str,
) -> Result<[u8; E2E_KEY_BYTES], String> {
    if !valid_workspace_id(workspace_id) || !valid_room_id(room_id) || !valid_room_id(key_id) {
        return Err("invalid workspace, room, or key id".to_string());
    }
    let name = e2e_vault_key_name(workspace_id, room_id, key_id);
    let raw = crate::secrets::read_secret_internal(&name)
        .ok_or_else(|| "room encryption key not found in vault".to_string())?;
    let bytes = BASE64_STD
        .decode(raw.trim())
        .map_err(|_| "stored room key is corrupt".to_string())?;
    bytes
        .try_into()
        .map_err(|_| "stored room key must be 32 bytes".to_string())
}

struct RelayThread {
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

pub struct RelayState {
    running: Arc<AtomicBool>,
    host: Arc<Mutex<String>>,
    port: Arc<Mutex<u16>>,
    auth_enabled: Arc<AtomicBool>,
    db: Arc<Mutex<Connection>>,
    thread: Mutex<Option<RelayThread>>,
}

impl RelayState {
    pub fn init() -> Result<Self, String> {
        let base = dirs::data_local_dir()
            .or_else(dirs::home_dir)
            .ok_or_else(|| "Unable to locate data directory".to_string())?;
        let dir = base.join("kova-agent");
        fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
        }
        let db_path: PathBuf = dir.join("relay.db");
        let conn = Connection::open(db_path).map_err(|e| format!("relay db open failed: {e}"))?;
        let _ = conn.execute_batch(
            "PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;",
        );
        init_schema(&conn).map_err(|e| format!("relay schema init failed: {e}"))?;
        Ok(Self {
            running: Arc::default(),
            host: Arc::default(),
            port: Arc::default(),
            auth_enabled: Arc::default(),
            db: Arc::new(Mutex::new(conn)),
            thread: Mutex::new(None),
        })
    }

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

fn init_schema(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA journal_mode = WAL;

         CREATE TABLE IF NOT EXISTS relay_rooms (
           workspace_id TEXT NOT NULL,
           room_id      TEXT NOT NULL,
           created_at   INTEGER NOT NULL,
           PRIMARY KEY (workspace_id, room_id)
         );

         CREATE TABLE IF NOT EXISTS relay_messages (
           seq          INTEGER PRIMARY KEY AUTOINCREMENT,
           id           TEXT NOT NULL UNIQUE,
           workspace_id TEXT NOT NULL,
           room_id      TEXT NOT NULL,
           sender       TEXT NOT NULL,
           body         TEXT NOT NULL,
           sent_at      INTEGER NOT NULL
         );

         CREATE INDEX IF NOT EXISTS idx_relay_room_seq
           ON relay_messages (workspace_id, room_id, seq DESC);

         CREATE TABLE IF NOT EXISTS relay_envelopes (
           seq          INTEGER PRIMARY KEY AUTOINCREMENT,
           workspace_id TEXT NOT NULL,
           room_id      TEXT NOT NULL,
           key_id       TEXT NOT NULL,
           nonce        TEXT NOT NULL,
           ciphertext   TEXT NOT NULL,
           sent_at      INTEGER NOT NULL,
           UNIQUE (workspace_id, room_id, key_id, nonce)
         );

         CREATE INDEX IF NOT EXISTS idx_relay_envelopes_room_seq
           ON relay_envelopes (workspace_id, room_id, seq DESC);

         INSERT OR IGNORE INTO relay_rooms (workspace_id, room_id, created_at)
           SELECT workspace_id, room_id, MIN(sent_at)
           FROM relay_messages
           GROUP BY workspace_id, room_id;",
    )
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

fn valid_workspace_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn normalize_client_id(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok("local");
    }
    if trimmed.len() > 128 || !trimmed.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("invalid client id".to_string());
    }
    Ok(trimmed)
}

fn validate_encrypted_envelope(envelope: &EncryptedEnvelope) -> Result<(), String> {
    if !valid_workspace_id(&envelope.workspace_id) {
        return Err("invalid workspace id".to_string());
    }
    if !valid_room_id(&envelope.room_id) {
        return Err("invalid room id".to_string());
    }
    if !valid_room_id(&envelope.key_id) {
        return Err("invalid key id".to_string());
    }
    let nonce_trimmed_len = envelope.nonce.trim().len();
    if nonce_trimmed_len < ENVELOPE_NONCE_MIN_LEN || envelope.nonce.len() > ENVELOPE_NONCE_MAX_LEN {
        return Err("invalid envelope nonce length".to_string());
    }
    if envelope.ciphertext.trim().is_empty()
        || envelope.ciphertext.len() > ENVELOPE_CIPHERTEXT_MAX_LEN
    {
        return Err("invalid envelope ciphertext length".to_string());
    }
    for field in [&envelope.key_id, &envelope.nonce, &envelope.ciphertext] {
        if ENVELOPE_PRIVATE_MARKERS
            .iter()
            .any(|marker| field.contains(marker))
        {
            return Err("envelope contains forbidden key material marker".to_string());
        }
    }
    Ok(())
}

fn db_err(e: impl std::fmt::Display) -> String {
    format!("relay db error: {e}")
}

fn ensure_room(conn: &Connection, workspace_id: &str, room_id: &str) -> Result<(), String> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM relay_rooms WHERE workspace_id = ?1 AND room_id = ?2",
            params![workspace_id, room_id],
            |r| r.get(0),
        )
        .map_err(db_err)?;
    if exists > 0 {
        return Ok(());
    }
    let room_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM relay_rooms", [], |r| r.get(0))
        .map_err(db_err)?;
    if room_count >= MAX_ROOMS as i64 {
        return Err("room limit".to_string());
    }
    conn.execute(
        "INSERT OR IGNORE INTO relay_rooms (workspace_id, room_id, created_at)
         VALUES (?1, ?2, ?3)",
        params![workspace_id, room_id, now_epoch_ms() as i64],
    )
    .map_err(db_err)?;
    Ok(())
}

fn create_room(db: &Mutex<Connection>, workspace_id: &str, room_id: &str) -> Result<(), String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace id".to_string());
    }
    if !valid_room_id(room_id) {
        return Err("invalid room id".to_string());
    }
    let conn = db
        .lock()
        .map_err(|_| "relay db lock poisoned".to_string())?;
    ensure_room(&conn, workspace_id, room_id)
}

fn sanitize_sender(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|&c| {
            !c.is_control()
                && !matches!(
                    c,
                    '\u{0080}'..='\u{009f}'
                        | '\u{200b}'..='\u{200f}'
                        | '\u{202a}'..='\u{202e}'
                        | '\u{2060}'..='\u{206f}'
                        | '\u{feff}'
                )
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "peer".to_string()
    } else {
        trimmed.chars().take(64).collect()
    }
}

fn push_room_message(
    db: &Mutex<Connection>,
    workspace_id: &str,
    room_id: &str,
    sender: &str,
    body: &str,
) -> Result<RelayMessage, String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace id".to_string());
    }
    if !valid_room_id(room_id) {
        return Err("invalid room id".to_string());
    }
    let text = body.trim();
    if text.is_empty() {
        return Err("empty body".to_string());
    }
    let seq = RELAY_SEQ.fetch_add(1, Ordering::Relaxed);
    let now = now_epoch_ms();
    let msg = RelayMessage {
        id: format!("rel-{now}-{seq}"),
        workspace_id: workspace_id.to_string(),
        room_id: room_id.to_string(),
        sender: sanitize_sender(sender),
        body: text.chars().take(8192).collect(),
        sent_at: now,
    };
    let conn = db
        .lock()
        .map_err(|_| "relay db lock poisoned".to_string())?;
    ensure_room(&conn, workspace_id, room_id)?;
    conn.execute(
        "INSERT INTO relay_messages (id, workspace_id, room_id, sender, body, sent_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            msg.id,
            msg.workspace_id,
            msg.room_id,
            msg.sender,
            msg.body,
            msg.sent_at as i64
        ],
    )
    .map_err(db_err)?;
    conn.execute(
        "DELETE FROM relay_messages
         WHERE workspace_id = ?1 AND room_id = ?2 AND seq NOT IN (
           SELECT seq FROM relay_messages
           WHERE workspace_id = ?1 AND room_id = ?2
           ORDER BY seq DESC LIMIT ?3
         )",
        params![workspace_id, room_id, MAX_MESSAGES_PER_ROOM as i64],
    )
    .map_err(db_err)?;
    Ok(msg)
}

fn read_room_messages(
    db: &Mutex<Connection>,
    workspace_id: &str,
    room_id: &str,
    limit: usize,
) -> Result<Vec<RelayMessage>, String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace id".to_string());
    }
    if !valid_room_id(room_id) {
        return Err("invalid room id".to_string());
    }
    let take = limit.clamp(1, MAX_MESSAGES_PER_ROOM);
    let conn = db
        .lock()
        .map_err(|_| "relay db lock poisoned".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, workspace_id, room_id, sender, body, sent_at
             FROM relay_messages
             WHERE workspace_id = ?1 AND room_id = ?2
             ORDER BY seq DESC LIMIT ?3",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![workspace_id, room_id, take as i64], |r| {
            Ok(RelayMessage {
                id: r.get(0)?,
                workspace_id: r.get(1)?,
                room_id: r.get(2)?,
                sender: r.get(3)?,
                body: r.get(4)?,
                sent_at: r.get::<_, i64>(5)? as u64,
            })
        })
        .map_err(db_err)?;
    let mut msgs = rows.collect::<Result<Vec<_>, _>>().map_err(db_err)?;
    msgs.reverse();
    Ok(msgs)
}

fn list_workspace_rooms(db: &Mutex<Connection>, workspace_id: &str) -> Result<Vec<String>, String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace id".to_string());
    }
    let conn = db
        .lock()
        .map_err(|_| "relay db lock poisoned".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT room_id FROM relay_rooms
             WHERE workspace_id = ?1 ORDER BY room_id ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![workspace_id], |r| r.get::<_, String>(0))
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

fn push_room_envelope(
    db: &Mutex<Connection>,
    gate: &Mutex<EnvelopeGate>,
    client_id: &str,
    expected_workspace: &str,
    expected_room: &str,
    envelope: &EncryptedEnvelope,
    now_ms: u64,
) -> Result<EnvelopeForwardResult, String> {
    if envelope.workspace_id != expected_workspace || envelope.room_id != expected_room {
        return Err("envelope workspace or room does not match route".to_string());
    }
    let admitted = {
        let mut guard = gate
            .lock()
            .map_err(|_| "envelope gate lock poisoned".to_string())?;
        guard.admit(client_id, envelope, now_ms)?
    };
    let conn = db
        .lock()
        .map_err(|_| "relay db lock poisoned".to_string())?;
    ensure_room(&conn, expected_workspace, expected_room)?;
    let inserted = conn.execute(
        "INSERT INTO relay_envelopes (workspace_id, room_id, key_id, nonce, ciphertext, sent_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            envelope.workspace_id,
            envelope.room_id,
            envelope.key_id,
            envelope.nonce.trim(),
            envelope.ciphertext.trim(),
            envelope.sent_at as i64
        ],
    );
    if let Err(e) = inserted {
        let msg = e.to_string();
        if msg.contains("UNIQUE constraint") {
            return Err("replayed envelope nonce".to_string());
        }
        return Err(db_err(e));
    }
    conn.execute(
        "DELETE FROM relay_envelopes
         WHERE workspace_id = ?1 AND room_id = ?2 AND seq NOT IN (
           SELECT seq FROM relay_envelopes
           WHERE workspace_id = ?1 AND room_id = ?2
           ORDER BY seq DESC LIMIT ?3
         )",
        params![expected_workspace, expected_room, MAX_MESSAGES_PER_ROOM as i64],
    )
    .map_err(db_err)?;
    Ok(admitted)
}

fn read_room_envelopes(
    db: &Mutex<Connection>,
    workspace_id: &str,
    room_id: &str,
    limit: usize,
) -> Result<Vec<EncryptedEnvelope>, String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace id".to_string());
    }
    if !valid_room_id(room_id) {
        return Err("invalid room id".to_string());
    }
    let take = limit.clamp(1, MAX_MESSAGES_PER_ROOM);
    let conn = db
        .lock()
        .map_err(|_| "relay db lock poisoned".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT workspace_id, room_id, key_id, nonce, ciphertext, sent_at
             FROM relay_envelopes
             WHERE workspace_id = ?1 AND room_id = ?2
             ORDER BY seq DESC LIMIT ?3",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![workspace_id, room_id, take as i64], |r| {
            Ok(EncryptedEnvelope {
                workspace_id: r.get(0)?,
                room_id: r.get(1)?,
                key_id: r.get(2)?,
                nonce: r.get(3)?,
                ciphertext: r.get(4)?,
                sent_at: r.get::<_, i64>(5)? as u64,
            })
        })
        .map_err(db_err)?;
    let mut out = rows.collect::<Result<Vec<_>, _>>().map_err(db_err)?;
    out.reverse();
    Ok(out)
}

fn status_counts(conn: &Connection) -> Result<(usize, usize), rusqlite::Error> {
    let rooms: i64 = conn.query_row("SELECT COUNT(*) FROM relay_rooms", [], |r| r.get(0))?;
    let total: i64 = conn.query_row("SELECT COUNT(*) FROM relay_messages", [], |r| r.get(0))?;
    Ok((rooms.max(0) as usize, total.max(0) as usize))
}

fn send_json(stream: &mut TcpStream, status: &str, body: &str) {
    // Bound response writes so a stalled peer cannot block the relay loop (#112).
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    // Fold the length difference into the accumulator and always scan the
    // longer input, so a mismatch does not short-circuit on the first
    // differing length check. (Timing still scales with the longer input,
    // which the caller controls; the comparison itself never short-circuits
    // on a matching prefix.)
    let mut diff: u8 = if a.len() == b.len() { 0 } else { 1 };
    for i in 0..a.len().max(b.len()) {
        diff |= a.get(i).copied().unwrap_or(0) ^ b.get(i).copied().unwrap_or(0);
    }
    diff == 0
}

fn is_loopback_host(host: &str) -> bool {
    matches!(
        host.trim().to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1"
    )
}

fn normalize_relay_token(raw: Option<String>) -> Option<String> {
    raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn host_allowed(host: Option<&str>, bind_host: &str, port: u16) -> bool {
    let Some(h) = host else { return false };
    let h = h.trim().to_ascii_lowercase();
    if h == format!("127.0.0.1:{port}")
        || h == format!("localhost:{port}")
        || h == format!("[::1]:{port}")
    {
        return true;
    }
    let bind = bind_host.trim().to_ascii_lowercase();
    if !is_loopback_host(&bind) && !bind.is_empty() {
        let formatted = if bind.contains(':') && !bind.starts_with('[') {
            format!("[{bind}]:{port}")
        } else {
            format!("{bind}:{port}")
        };
        if h == formatted {
            return true;
        }
    }
    false
}

fn origin_allowed(origin: Option<&str>, bind_host: &str, port: u16) -> bool {
    let Some(raw) = origin else { return true };
    let o = raw.trim().to_ascii_lowercase();
    if o.is_empty() || o == "null" {
        return false;
    }
    let Some(authority) = o
        .strip_prefix("http://")
        .or_else(|| o.strip_prefix("https://"))
    else {
        return false;
    };
    host_allowed(Some(authority), bind_host, port)
}

fn bearer_matches(auth_header: Option<&str>, expected: &str) -> bool {
    if expected.is_empty() {
        return false;
    }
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

fn read_request_full(stream: &mut TcpStream) -> Option<ParsedRelayRequest> {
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
                    let end = pos + 4;
                    if end > MAX_HEADER_BYTES {
                        return None;
                    }
                    header_end = Some(end);
                    break;
                }
                if buf.len() >= MAX_HEADER_BYTES {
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
    // Reject invalid UTF-8 in the request head rather than silently replacing bytes.
    let head = std::str::from_utf8(&buf[..h_end]).ok()?;
    let mut lines = head.split("\r\n");
    let req_line = lines.next()?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next()?;
    let raw_path = parts.next()?;
    let version = parts.next()?;
    if parts.next().is_some() || !matches!(version, "HTTP/1.1" | "HTTP/1.0") {
        return None;
    }
    if method.is_empty() || raw_path.is_empty() {
        return None;
    }
    let method = method.to_ascii_uppercase();
    let (path, query) = raw_path.split_once('?').unwrap_or((raw_path, ""));
    let workspace = query.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        if k == "workspace" {
            Some(v.to_string())
        } else {
            None
        }
    });
    let path = path.to_string();

    let mut content_len: Option<usize> = None;
    let mut auth_header: Option<String> = None;
    let mut host_header: Option<String> = None;
    let mut origin_header: Option<String> = None;
    let mut header_count = 0usize;
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if header_count >= MAX_HEADERS {
            return None;
        }
        header_count += 1;
        let (k, v) = line.split_once(':')?;
        let key = k.trim();
        if key.is_empty() {
            return None;
        }
        if key.eq_ignore_ascii_case("transfer-encoding") {
            return None;
        } else if key.eq_ignore_ascii_case("content-length") {
            if content_len.is_some() {
                return None;
            }
            let parsed = v.trim().parse::<usize>().ok()?;
            if parsed > MAX_BODY_BYTES {
                return None;
            }
            content_len = Some(parsed);
        } else if key.eq_ignore_ascii_case("authorization") {
            // Duplicate auth headers are ambiguous (last-wins would let a
            // sender smuggle a second credential past a front check), so
            // reject the whole request like duplicate Host/Content-Length.
            if auth_header.is_some() {
                return None;
            }
            auth_header = Some(v.trim().to_string());
        } else if key.eq_ignore_ascii_case("host") {
            if host_header.is_some() {
                return None;
            }
            host_header = Some(v.trim().to_string());
        } else if key.eq_ignore_ascii_case("origin") {
            if origin_header.is_some() {
                return None;
            }
            origin_header = Some(v.trim().to_string());
        }
    }
    let content_len = content_len.unwrap_or(0);
    let mut body = buf[h_end..].to_vec();
    while body.len() < content_len {
        if Instant::now() >= deadline {
            return None;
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
            Err(_) => return None,
        }
    }
    if body.len() < content_len {
        return None;
    }
    body.truncate(content_len);
    Some(ParsedRelayRequest {
        method,
        path,
        auth_header,
        host_header,
        origin_header,
        workspace,
        body: String::from_utf8_lossy(&body).to_string(),
    })
}

#[cfg(test)]
fn read_request(stream: &mut TcpStream) -> Option<RequestParts> {
    let req = read_request_full(stream)?;
    Some((
        req.method,
        req.path,
        req.auth_header,
        req.workspace,
        req.body,
    ))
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
        .db
        .lock()
        .ok()
        .and_then(|conn| status_counts(&conn).ok())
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
pub fn relay_list_rooms(
    state: State<'_, RelayState>,
    workspace_id: String,
) -> Result<Vec<String>, String> {
    list_workspace_rooms(&state.db, &workspace_id)
}

#[tauri::command]
pub fn relay_create_room(
    state: State<'_, RelayState>,
    workspace_id: String,
    room_id: String,
) -> Result<String, String> {
    create_room(&state.db, &workspace_id, &room_id)?;
    Ok(room_id)
}

#[tauri::command]
pub fn relay_list_messages(
    state: State<'_, RelayState>,
    workspace_id: String,
    room_id: String,
    limit: Option<usize>,
) -> Result<Vec<RelayMessage>, String> {
    read_room_messages(
        &state.db,
        &workspace_id,
        &room_id,
        limit.unwrap_or(MAX_MESSAGES_PER_ROOM),
    )
}

#[tauri::command]
pub fn relay_send_message(
    app: AppHandle,
    state: State<'_, RelayState>,
    workspace_id: String,
    room_id: String,
    sender: String,
    body: String,
) -> Result<RelayMessage, String> {
    let msg = push_room_message(&state.db, &workspace_id, &room_id, &sender, &body)?;
    let _ = app.emit(
        format!("relay:message:{workspace_id}").as_str(),
        msg.clone(),
    );
    let _ = app.emit("relay:message", msg.clone());
    Ok(msg)
}

/// Non-crypto admission gate for opaque federation envelopes (#102).
/// Validates envelope shape, rejects secret markers, enforces per-client rate
/// limits, and rejects replayed nonces within `(workspaceId, roomId, keyId)`.
#[tauri::command]
pub fn relay_forward_envelope(
    gate: State<'_, EnvelopeGateState>,
    client_id: Option<String>,
    envelope: EncryptedEnvelope,
) -> Result<EnvelopeForwardResult, String> {
    let mut guard = gate
        .0
        .lock()
        .map_err(|_| "envelope gate lock poisoned".to_string())?;
    guard.admit(client_id.as_deref().unwrap_or("local"), &envelope, now_epoch_ms())
}

/// Generates a 32-byte CSPRNG XChaCha20-Poly1305 room key and stores it only
/// inside the OS keychain / `0o600` vault (#102). Never returns raw key bytes.
#[tauri::command]
pub fn relay_e2e_generate_key(
    vault_lock: State<'_, crate::secrets::SecretVaultLock>,
    workspace_id: String,
    room_id: String,
    key_id: String,
) -> Result<SafetyNumberInfo, String> {
    if !valid_workspace_id(&workspace_id) || !valid_room_id(&room_id) || !valid_room_id(&key_id) {
        return Err("invalid workspace, room, or key id".to_string());
    }
    let mut key = [0u8; E2E_KEY_BYTES];
    getrandom::getrandom(&mut key).map_err(|e| format!("csprng failed: {e}"))?;
    let name = e2e_vault_key_name(&workspace_id, &room_id, &key_id);
    let encoded = BASE64_STD.encode(key);
    {
        let _g = vault_lock
            .0
            .lock()
            .map_err(|_| "vault lock poisoned".to_string())?;
        crate::secrets::write_new_secret_internal(&name, &encoded)?;
    }
    let safety_number = safety_number_from_key_material(&key);
    Ok(SafetyNumberInfo {
        workspace_id,
        room_id,
        key_id,
        safety_number,
        key_stored: true,
    })
}

/// Returns the 16-block SHA-256 safety number for an existing vault-stored room key.
#[tauri::command]
pub fn relay_e2e_safety_number(
    workspace_id: String,
    room_id: String,
    key_id: String,
) -> Result<SafetyNumberInfo, String> {
    let key = load_room_key_from_vault(&workspace_id, &room_id, &key_id)?;
    Ok(SafetyNumberInfo {
        workspace_id,
        room_id,
        key_id,
        safety_number: safety_number_from_key_material(&key),
        key_stored: true,
    })
}

/// Encrypts plaintext into an AAD-bound XChaCha20-Poly1305 envelope using the vault key.
#[tauri::command]
pub fn relay_e2e_encrypt(
    workspace_id: String,
    room_id: String,
    key_id: String,
    plaintext: String,
) -> Result<EncryptedEnvelope, String> {
    let key = load_room_key_from_vault(&workspace_id, &room_id, &key_id)?;
    encrypt_envelope_with_key(
        &key,
        &workspace_id,
        &room_id,
        &key_id,
        &plaintext,
        now_epoch_ms(),
    )
}

/// Admits an envelope through the replay-nonce cache and rate limiter, then
/// decrypts it with XChaCha20-Poly1305 + canonical AAD verification (#102).
#[tauri::command]
pub fn relay_e2e_decrypt(
    gate: State<'_, EnvelopeGateState>,
    client_id: Option<String>,
    envelope: EncryptedEnvelope,
) -> Result<DecryptedEnvelope, String> {
    let admitted = {
        let mut guard = gate
            .0
            .lock()
            .map_err(|_| "envelope gate lock poisoned".to_string())?;
        guard.admit(client_id.as_deref().unwrap_or("local"), &envelope, now_epoch_ms())?
    };
    let key = load_room_key_from_vault(&envelope.workspace_id, &envelope.room_id, &envelope.key_id)?;
    let plaintext = decrypt_envelope_with_key(&key, &envelope)?;
    Ok(DecryptedEnvelope {
        workspace_id: admitted.workspace_id,
        room_id: admitted.room_id,
        key_id: admitted.key_id,
        sent_at: admitted.sent_at,
        plaintext,
        nonce_cache_size: admitted.nonce_cache_size,
        client_requests_in_window: admitted.client_requests_in_window,
    })
}

#[tauri::command]
pub fn relay_list_envelopes(
    state: State<'_, RelayState>,
    workspace_id: String,
    room_id: String,
    limit: Option<usize>,
) -> Result<Vec<EncryptedEnvelope>, String> {
    read_room_envelopes(
        &state.db,
        &workspace_id,
        &room_id,
        limit.unwrap_or(MAX_MESSAGES_PER_ROOM),
    )
}

#[tauri::command]
pub fn relay_send_envelope(
    app: AppHandle,
    state: State<'_, RelayState>,
    gate: State<'_, EnvelopeGateState>,
    client_id: Option<String>,
    envelope: EncryptedEnvelope,
) -> Result<EnvelopeForwardResult, String> {
    let res = push_room_envelope(
        &state.db,
        &gate.0,
        client_id.as_deref().unwrap_or("local"),
        &envelope.workspace_id,
        &envelope.room_id,
        &envelope,
        now_epoch_ms(),
    )?;
    let _ = app.emit(
        format!("relay:envelope:{}", envelope.workspace_id).as_str(),
        envelope.clone(),
    );
    let _ = app.emit("relay:envelope", envelope);
    Ok(res)
}

#[tauri::command]
pub fn relay_start(
    app: AppHandle,
    state: State<'_, RelayState>,
    gate: State<'_, EnvelopeGateState>,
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
    let auth_token = normalize_relay_token(crate::secrets::read_secret_internal("relay_token"));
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

    let bind_host_for_check = host.clone();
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
    let db = state.db.clone();
    let gate_arc = gate.0.clone();

    let handle = std::thread::spawn(move || {
        let _guard = RunningGuard(running_flag);
        let mut message_limiter = ClientRateLimiter::new(
            ENVELOPE_RATE_WINDOW_MS,
            ENVELOPE_RATE_MAX_REQUESTS,
            ENVELOPE_RATE_MAX_CLIENTS,
        );
        while !stop_flag.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let Some(req) = read_request_full(&mut stream) else {
                        send_json(&mut stream, "400 Bad Request", r#"{"ok":false}"#);
                        continue;
                    };
                    if !host_allowed(req.host_header.as_deref(), &bind_host_for_check, bind_port) {
                        send_json(
                            &mut stream,
                            "403 Forbidden",
                            r#"{"ok":false,"error":"invalid host header"}"#,
                        );
                        continue;
                    }
                    if !origin_allowed(
                        req.origin_header.as_deref(),
                        &bind_host_for_check,
                        bind_port,
                    ) {
                        send_json(
                            &mut stream,
                            "403 Forbidden",
                            r#"{"ok":false,"error":"invalid origin header"}"#,
                        );
                        continue;
                    }
                    let method = req.method;
                    let path = req.path;
                    let auth_hdr = req.auth_header;
                    let workspace = req.workspace;
                    let body = req.body;
                    let workspace = workspace.as_deref().unwrap_or("default");
                    if !valid_workspace_id(workspace) {
                        send_json(
                            &mut stream,
                            "400 Bad Request",
                            r#"{"ok":false,"error":"invalid workspace id"}"#,
                        );
                        continue;
                    }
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
                        if let Some(env_room) = rest.strip_suffix("/envelopes") {
                            let room_id = env_room.trim_matches('/');
                            let peer_id = stream
                                .peer_addr()
                                .map(|a| a.ip().to_string())
                                .unwrap_or_else(|_| "http-peer".to_string());
                            if !valid_workspace_id(workspace) || !valid_room_id(room_id) {
                                send_json(
                                    &mut stream,
                                    "400 Bad Request",
                                    r#"{"ok":false,"error":"invalid workspace or room id"}"#,
                                );
                            } else if method == "GET" {
                                let envs =
                                    read_room_envelopes(&db, workspace, room_id, MAX_MESSAGES_PER_ROOM)
                                        .unwrap_or_default();
                                let out = json!({ "ok": true, "roomId": room_id, "envelopes": envs })
                                    .to_string();
                                send_json(&mut stream, "200 OK", &out);
                            } else if method == "POST" {
                                let parsed: Result<EncryptedEnvelope, _> =
                                    serde_json::from_str(&body);
                                match parsed {
                                    Ok(env) => match push_room_envelope(
                                        &db,
                                        &gate_arc,
                                        &peer_id,
                                        workspace,
                                        room_id,
                                        &env,
                                        now_epoch_ms(),
                                    ) {
                                        Ok(res) => {
                                            let _ = app.emit(
                                                format!("relay:envelope:{workspace}").as_str(),
                                                env.clone(),
                                            );
                                            let _ = app.emit("relay:envelope", env);
                                            send_json(
                                                &mut stream,
                                                "202 Accepted",
                                                &json!({ "ok": true, "result": res }).to_string(),
                                            );
                                        }
                                        Err(err) => {
                                            let status = if err == "replayed envelope nonce" {
                                                "409 Conflict"
                                            } else if err == "room limit"
                                                || err.starts_with("envelope rate limit")
                                            {
                                                "429 Too Many Requests"
                                            } else {
                                                "400 Bad Request"
                                            };
                                            send_json(
                                                &mut stream,
                                                status,
                                                &json!({ "ok": false, "error": err }).to_string(),
                                            );
                                        }
                                    },
                                    Err(e) => send_json(
                                        &mut stream,
                                        "400 Bad Request",
                                        &json!({ "ok": false, "error": format!("invalid envelope JSON: {e}") }).to_string(),
                                    ),
                                }
                            } else {
                                send_json(&mut stream, "405 Method Not Allowed", r#"{"ok":false}"#);
                            }
                            continue;
                        }
                        let Some(msg_room) = rest.strip_suffix("/messages") else {
                            send_json(&mut stream, "404 Not Found", r#"{"ok":false}"#);
                            continue;
                        };
                        let room_id = msg_room.trim_matches('/');
                        let peer_id = stream
                            .peer_addr()
                            .map(|a| a.ip().to_string())
                            .unwrap_or_else(|_| "http-peer".to_string());
                        if !valid_workspace_id(workspace) || !valid_room_id(room_id) {
                            send_json(
                                &mut stream,
                                "400 Bad Request",
                                r#"{"ok":false,"error":"invalid workspace or room id"}"#,
                            );
                        } else if method == "GET" {
                            let msgs =
                                read_room_messages(&db, workspace, room_id, MAX_MESSAGES_PER_ROOM)
                                    .unwrap_or_default();
                            let out = json!({ "ok": true, "roomId": room_id, "messages": msgs })
                                .to_string();
                            send_json(&mut stream, "200 OK", &out);
                        } else if method == "POST" {
                            if let Err(err) = message_limiter.allow(&peer_id, now_epoch_ms()) {
                                send_json(
                                    &mut stream,
                                    "429 Too Many Requests",
                                    &json!({ "ok": false, "error": err }).to_string(),
                                );
                                continue;
                            }
                            let v: Value =
                                serde_json::from_str(&body).unwrap_or_else(|_| json!({}));
                            let sender = v.get("sender").and_then(|x| x.as_str()).unwrap_or("peer");
                            let text = v.get("body").and_then(|x| x.as_str()).unwrap_or("");
                            match push_room_message(&db, workspace, room_id, sender, text) {
                                Ok(msg) => {
                                    let _ = app.emit(
                                        format!("relay:message:{workspace}").as_str(),
                                        msg.clone(),
                                    );
                                    let _ = app.emit("relay:message", msg.clone());
                                    send_json(
                                        &mut stream,
                                        "202 Accepted",
                                        &json!({ "ok": true, "message": msg }).to_string(),
                                    );
                                }
                                Err(err) => {
                                    let status = if err == "room limit" {
                                        "429 Too Many Requests"
                                    } else {
                                        "400 Bad Request"
                                    };
                                    send_json(
                                        &mut stream,
                                        status,
                                        &json!({ "ok": false, "error": err }).to_string(),
                                    );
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

    static TEST_DB_SEQ: AtomicU64 = AtomicU64::new(1);

    fn test_db() -> Mutex<Connection> {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        Mutex::new(conn)
    }

    fn temp_db_path() -> PathBuf {
        std::env::temp_dir().join(format!(
            "kova-relay-test-{}-{}-{}.db",
            std::process::id(),
            now_epoch_ms(),
            TEST_DB_SEQ.fetch_add(1, Ordering::Relaxed)
        ))
    }

    fn cleanup_db(path: &std::path::Path) {
        let _ = fs::remove_file(path);
        for suffix in ["-wal", "-shm"] {
            let mut sidecar = path.as_os_str().to_os_string();
            sidecar.push(suffix);
            let _ = fs::remove_file(PathBuf::from(sidecar));
        }
    }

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
    fn host_origin_and_empty_token_fail_closed() {
        assert!(host_allowed(Some("127.0.0.1:48120"), "127.0.0.1", 48120));
        assert!(host_allowed(Some("localhost:48120"), "127.0.0.1", 48120));
        assert!(host_allowed(Some("[::1]:48120"), "127.0.0.1", 48120));
        assert!(host_allowed(Some("192.168.1.50:48120"), "192.168.1.50", 48120));
        assert!(!host_allowed(Some("127.0.0.1"), "127.0.0.1", 48120));
        assert!(!host_allowed(Some("127.0.0.1:9999"), "127.0.0.1", 48120));
        assert!(!host_allowed(Some("evil.example:48120"), "127.0.0.1", 48120));
        assert!(!host_allowed(None, "127.0.0.1", 48120));

        assert!(origin_allowed(None, "127.0.0.1", 48120));
        assert!(origin_allowed(Some("http://127.0.0.1:48120"), "127.0.0.1", 48120));
        assert!(origin_allowed(Some("http://localhost:48120"), "127.0.0.1", 48120));
        assert!(origin_allowed(Some("http://[::1]:48120"), "127.0.0.1", 48120));
        assert!(!origin_allowed(Some("https://evil.example"), "127.0.0.1", 48120));
        assert!(!origin_allowed(Some("null"), "127.0.0.1", 48120));
        assert!(!origin_allowed(Some("http://127.0.0.1:9999"), "127.0.0.1", 48120));
        assert!(!origin_allowed(Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop"), "127.0.0.1", 48120));

        assert_eq!(normalize_relay_token(None), None);
        assert_eq!(normalize_relay_token(Some("".into())), None);
        assert_eq!(normalize_relay_token(Some("   \t\n ".into())), None);
        assert_eq!(normalize_relay_token(Some("  tok-123  ".into())), Some("tok-123".into()));
        assert!(!bearer_matches(Some("Bearer "), ""));

        assert_eq!(sanitize_sender("alice\u{202e}\n\x07bob"), "alicebob");
        assert_eq!(sanitize_sender("\u{200b}\r\n\t"), "peer");
    }

    #[test]
    fn bearer_fuzz_headers_never_match_unless_exact() {
        let expected = "secret-123";
        // Accepted forms: exact token with the Bearer/bearer scheme.
        assert!(bearer_matches(Some("Bearer secret-123"), expected));
        assert!(bearer_matches(Some("bearer secret-123"), expected));

        // Everything else must fail closed (Issue #145 fuzz matrix).
        for header in [
            "",
            "   ",
            "Bearer",
            "Bearer ",
            "secret-123",
            "Basic secret-123",
            "Token secret-123",
            "BEARER secret-123",
            "Bearer\tsecret-123",
            "Bearer secret-12",
            "Bearer secret-1234",
            "Bearer secret-123x",
            "xBearer secret-123",
            "Bearer sécret-123",
            "Bearer 🔑secret-123",
            "Bearer secret-123🔑",
        ] {
            assert!(
                !bearer_matches(Some(header), expected),
                "bearer fuzz header must not match: {header:?}"
            );
        }
        assert!(!bearer_matches(Some("Bearer secret-123"), ""));
        assert!(!constant_time_eq(b"secret-123", b"secret-12"));
        assert!(!constant_time_eq(b"secret-12", b"secret-123"));
        assert!(constant_time_eq(b"secret-123", b"secret-123"));
        assert!(constant_time_eq(b"", b""));
    }

    #[test]
    fn relay_http_parser_rejects_duplicate_authorization_headers() {
        // Duplicate Authorization is ambiguous; reject instead of last-wins.
        assert!(request_over_tcp(
            b"GET /rooms/general/messages?workspace=ws-1 HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer wrong\r\nAuthorization: Bearer secret-123\r\n\r\n"
        )
        .is_none());
        assert!(request_over_tcp(
            b"GET /rooms/general/messages?workspace=ws-1 HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer secret-123\r\nAuthorization: Bearer wrong\r\n\r\n"
        )
        .is_none());
        // A single Authorization header still parses.
        let parsed = request_over_tcp(
            b"GET /rooms/general/messages?workspace=ws-1 HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer secret-123\r\n\r\n",
        )
        .expect("single authorization header parses");
        assert_eq!(parsed.2.as_deref(), Some("Bearer secret-123"));
    }

    #[test]
    fn valid_workspace_id_blocks_traversal() {
        assert!(valid_workspace_id("company"));
        assert!(valid_workspace_id("personal-work_1"));
        assert!(!valid_workspace_id("../evil"));
        assert!(!valid_workspace_id("a/b"));
        assert!(!valid_workspace_id(""));
    }

    #[test]
    fn room_isolation_and_message_validation() {
        let db = test_db();

        let m1 = push_room_message(&db, "ws-1", "room-a", "alice", "hello").unwrap();
        assert_eq!(m1.workspace_id, "ws-1");
        assert_eq!(m1.room_id, "room-a");
        assert_eq!(m1.sender, "alice");
        assert_eq!(m1.body, "hello");
        let m2 = push_room_message(&db, "ws-1", "room-b", "bob", "hi").unwrap();
        assert_eq!(m2.workspace_id, "ws-1");
        assert_eq!(m2.room_id, "room-b");

        // room-b messages do not leak into room-a and vice versa
        let a_msgs = read_room_messages(&db, "ws-1", "room-a", 10).unwrap();
        assert_eq!(a_msgs.len(), 1);
        assert_eq!(a_msgs[0].id, m1.id);
        let b_msgs = read_room_messages(&db, "ws-1", "room-b", 10).unwrap();
        assert_eq!(b_msgs.len(), 1);
        assert_eq!(b_msgs[0].id, m2.id);

        // invalid workspace / room ids rejected for both write and read
        assert!(push_room_message(&db, "../evil", "room-a", "x", "y").is_err());
        assert!(push_room_message(&db, "", "room-a", "x", "y").is_err());
        assert!(push_room_message(&db, "ws-1", "../evil", "x", "y").is_err());
        assert!(read_room_messages(&db, "../evil", "room-a", 10).is_err());
        assert!(read_room_messages(&db, "ws-1", "../evil", 10).is_err());

        // empty / whitespace-only body rejected
        assert!(push_room_message(&db, "ws-1", "room-a", "x", "").is_err());
        assert!(push_room_message(&db, "ws-1", "room-a", "x", "   ").is_err());

        // sender truncated to 64 chars, body truncated to 8192 chars
        let long_sender = "x".repeat(100);
        let m3 = push_room_message(&db, "ws-1", "room-a", &long_sender, "t").unwrap();
        assert_eq!(m3.sender.len(), 64);
        let long_body = "z".repeat(9000);
        let m4 = push_room_message(&db, "ws-1", "room-a", "s", &long_body).unwrap();
        assert_eq!(m4.body.len(), 8192);
    }

    #[test]
    fn room_message_limit_caps_history() {
        let db = test_db();
        for i in 0..205u32 {
            push_room_message(&db, "ws-1", "room-a", "sender", &format!("msg {i}")).unwrap();
        }

        let msgs = read_room_messages(&db, "ws-1", "room-a", 200).unwrap();
        assert_eq!(msgs.len(), 200);
        assert_eq!(msgs[0].body, "msg 5");
        assert_eq!(msgs[199].body, "msg 204");

        // limit clamps: 0 -> 1, oversize -> MAX_MESSAGES_PER_ROOM
        let one = read_room_messages(&db, "ws-1", "room-a", 0).unwrap();
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].body, "msg 204");
        let big = read_room_messages(&db, "ws-1", "room-a", 9999).unwrap();
        assert_eq!(big.len(), 200);
        assert_eq!(big[0].body, "msg 5");
    }

    #[test]
    fn workspace_boundary_isolates_rooms_and_messages() {
        let db = test_db();

        // same room_id in two workspaces never leaks messages
        push_room_message(&db, "company", "general", "alice", "secret-a").unwrap();
        push_room_message(&db, "personal", "general", "bob", "secret-b").unwrap();

        let company_msgs = read_room_messages(&db, "company", "general", 10).unwrap();
        assert_eq!(company_msgs.len(), 1);
        assert_eq!(company_msgs[0].body, "secret-a");
        assert_eq!(company_msgs[0].workspace_id, "company");
        let personal_msgs = read_room_messages(&db, "personal", "general", 10).unwrap();
        assert_eq!(personal_msgs.len(), 1);
        assert_eq!(personal_msgs[0].body, "secret-b");
        assert_eq!(personal_msgs[0].workspace_id, "personal");

        // list_workspace_rooms('company') never returns rooms created only in 'personal'
        let company_rooms = list_workspace_rooms(&db, "company").unwrap();
        assert_eq!(company_rooms, vec!["general".to_string()]);
        push_room_message(&db, "personal", "personal-only", "bob", "x").unwrap();
        let company_rooms = list_workspace_rooms(&db, "company").unwrap();
        assert!(!company_rooms.contains(&"personal-only".to_string()));
        let personal_rooms = list_workspace_rooms(&db, "personal").unwrap();
        assert!(personal_rooms.contains(&"general".to_string()));
        assert!(personal_rooms.contains(&"personal-only".to_string()));

        // invalid workspace ids rejected on read, write, and list
        assert!(push_room_message(&db, "../evil", "r", "x", "y").is_err());
        assert!(push_room_message(&db, "", "r", "x", "y").is_err());
        assert!(push_room_message(&db, "a/b", "r", "x", "y").is_err());
        assert!(read_room_messages(&db, "../evil", "r", 10).is_err());
        assert!(read_room_messages(&db, "", "r", 10).is_err());
        assert!(read_room_messages(&db, "a/b", "r", 10).is_err());
        assert!(list_workspace_rooms(&db, "../evil").is_err());
        assert!(list_workspace_rooms(&db, "").is_err());
        assert!(list_workspace_rooms(&db, "a/b").is_err());
    }

    #[test]
    fn global_room_limit_caps_distinct_rooms() {
        let db = test_db();
        for i in 0..MAX_ROOMS {
            push_room_message(&db, "ws-1", &format!("room-{i}"), "alice", "hi").unwrap();
        }
        assert_eq!(
            push_room_message(&db, "ws-1", "room-overflow", "alice", "hi").unwrap_err(),
            "room limit"
        );
        assert_eq!(
            push_room_message(&db, "ws-2", "room-0", "alice", "hi").unwrap_err(),
            "room limit"
        );
        // existing room still accepts messages at capacity
        let msg = push_room_message(&db, "ws-1", "room-0", "alice", "still works").unwrap();
        assert_eq!(msg.body, "still works");
        let counts = status_counts(&db.lock().unwrap()).unwrap();
        assert_eq!(counts, (MAX_ROOMS, MAX_ROOMS + 1));
    }

    #[test]
    fn relay_persists_across_reopen() {
        let path = temp_db_path();
        {
            let conn = Connection::open(&path).unwrap();
            init_schema(&conn).unwrap();
            let db = Mutex::new(conn);
            push_room_message(&db, "ws-1", "room-a", "alice", "first").unwrap();
            push_room_message(&db, "ws-1", "room-a", "bob", "second").unwrap();
            push_room_message(&db, "ws-1", "room-b", "alice", "other").unwrap();
            push_room_message(&db, "ws-2", "room-a", "carol", "elsewhere").unwrap();
        }
        {
            let conn = Connection::open(&path).unwrap();
            init_schema(&conn).unwrap();
            let db = Mutex::new(conn);

            let msgs = read_room_messages(&db, "ws-1", "room-a", 10).unwrap();
            let bodies: Vec<&str> = msgs.iter().map(|m| m.body.as_str()).collect();
            assert_eq!(bodies, vec!["first", "second"]);
            assert_eq!(
                list_workspace_rooms(&db, "ws-1").unwrap(),
                vec!["room-a".to_string(), "room-b".to_string()]
            );
            let other_room = read_room_messages(&db, "ws-1", "room-b", 10).unwrap();
            assert_eq!(other_room[0].body, "other");
            let other_ws = read_room_messages(&db, "ws-2", "room-a", 10).unwrap();
            assert_eq!(other_ws[0].body, "elsewhere");
            assert_eq!(status_counts(&db.lock().unwrap()).unwrap(), (3, 4));

            push_room_message(&db, "ws-1", "room-a", "bob", "third").unwrap();
            let msgs = read_room_messages(&db, "ws-1", "room-a", 10).unwrap();
            assert_eq!(msgs.len(), 3);
            assert_eq!(msgs[2].body, "third");
        }
        cleanup_db(&path);
    }

    #[test]
    fn relay_pruning_persists_across_reopen() {
        let path = temp_db_path();
        {
            let conn = Connection::open(&path).unwrap();
            init_schema(&conn).unwrap();
            let db = Mutex::new(conn);
            for i in 0..205u32 {
                push_room_message(&db, "ws-1", "room-a", "sender", &format!("m{i}")).unwrap();
            }
            assert_eq!(status_counts(&db.lock().unwrap()).unwrap(), (1, 200));
        }
        {
            let conn = Connection::open(&path).unwrap();
            init_schema(&conn).unwrap();
            let db = Mutex::new(conn);
            let msgs = read_room_messages(&db, "ws-1", "room-a", 200).unwrap();
            assert_eq!(msgs.len(), 200);
            assert_eq!(msgs[0].body, "m5");
            assert_eq!(msgs[199].body, "m204");
        }
        cleanup_db(&path);
    }

    #[test]
    fn empty_room_persists_across_reopen_and_is_workspace_scoped() {
        let path = temp_db_path();
        {
            let conn = Connection::open(&path).unwrap();
            init_schema(&conn).unwrap();
            let db = Mutex::new(conn);
            create_room(&db, "ws-1", "empty-room").unwrap();
            create_room(&db, "ws-2", "empty-other").unwrap();
            // Creating an existing room is idempotent.
            create_room(&db, "ws-1", "empty-room").unwrap();
            // Invalid ids are rejected.
            assert!(create_room(&db, "../evil", "room").is_err());
            assert!(create_room(&db, "ws-1", "../evil").is_err());
            assert!(create_room(&db, "", "room").is_err());
            assert!(create_room(&db, "ws-1", "").is_err());
        }
        {
            let conn = Connection::open(&path).unwrap();
            init_schema(&conn).unwrap();
            let db = Mutex::new(conn);
            assert_eq!(
                list_workspace_rooms(&db, "ws-1").unwrap(),
                vec!["empty-room".to_string()]
            );
            assert_eq!(
                list_workspace_rooms(&db, "ws-2").unwrap(),
                vec!["empty-other".to_string()]
            );
            assert!(list_workspace_rooms(&db, "ws-3").unwrap().is_empty());
            assert!(read_room_messages(&db, "ws-1", "empty-room", 10)
                .unwrap()
                .is_empty());
            assert_eq!(status_counts(&db.lock().unwrap()).unwrap(), (2, 0));

            // Sending into a persisted empty room keeps exactly one room row.
            push_room_message(&db, "ws-1", "empty-room", "alice", "hello").unwrap();
            assert_eq!(
                list_workspace_rooms(&db, "ws-1").unwrap(),
                vec!["empty-room".to_string()]
            );
            assert_eq!(status_counts(&db.lock().unwrap()).unwrap(), (2, 1));
        }
        cleanup_db(&path);
    }

    #[test]
    fn create_room_enforces_global_limit() {
        let db = test_db();
        for i in 0..MAX_ROOMS {
            create_room(&db, "ws-1", &format!("empty-{i}")).unwrap();
        }
        assert_eq!(
            create_room(&db, "ws-1", "over-limit").unwrap_err(),
            "room limit"
        );
        assert_eq!(
            push_room_message(&db, "ws-2", "new-room", "alice", "hi").unwrap_err(),
            "room limit"
        );
        // Existing room remains usable at capacity.
        create_room(&db, "ws-1", "empty-0").unwrap();
        push_room_message(&db, "ws-1", "empty-0", "alice", "hi").unwrap();
    }

    fn request_over_tcp(raw: &[u8]) -> Option<RequestParts> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let payload = raw.to_vec();
        let client = std::thread::spawn(move || {
            let mut stream = TcpStream::connect(addr).unwrap();
            let _ = stream.write_all(&payload);
            let _ = stream.shutdown(std::net::Shutdown::Write);
        });
        let (mut server, _) = listener.accept().unwrap();
        let result = read_request(&mut server);
        client.join().unwrap();
        result
    }

    fn slow_request_over_tcp(prefix: &[u8], suffix: &[u8]) -> Option<RequestParts> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let prefix = prefix.to_vec();
        let suffix = suffix.to_vec();
        let client = std::thread::spawn(move || {
            let mut stream = TcpStream::connect(addr).unwrap();
            let _ = stream.write_all(&prefix);
            let _ = stream.flush();
            std::thread::sleep(Duration::from_millis(650));
            let _ = stream.write_all(&suffix);
            let _ = stream.shutdown(std::net::Shutdown::Write);
        });
        let (mut server, _) = listener.accept().unwrap();
        let result = read_request(&mut server);
        client.join().unwrap();
        result
    }

    #[test]
    fn relay_http_parser_rejects_malformed_inputs() {
        // Malformed / incomplete request lines.
        assert!(request_over_tcp(b"").is_none());
        assert!(request_over_tcp(b"GET\r\n\r\n").is_none());
        assert!(request_over_tcp(b"GET /only-two\r\n\r\n").is_none());
        assert!(request_over_tcp(b"GET / HTTP/1.1 extra\r\n\r\n").is_none());
        assert!(request_over_tcp(b"GET / HTTP/2.0\r\n\r\n").is_none());
        assert!(request_over_tcp(b"GET / HTTP/1.1\r\nBrokenHeader\r\n\r\n").is_none());

        // Invalid UTF-8 in the request line/headers.
        assert!(request_over_tcp(b"GET /\xff\xfe HTTP/1.1\r\nHost: x\r\n\r\n").is_none());
        assert!(request_over_tcp(b"GET / HTTP/1.1\r\nX-Bad: \xff\r\n\r\n").is_none());

        // Duplicate Host and duplicate Content-Length are rejected.
        assert!(request_over_tcp(b"GET / HTTP/1.1\r\nHost: a\r\nHost: b\r\n\r\n").is_none());
        assert!(request_over_tcp(
            b"POST / HTTP/1.1\r\nContent-Length: 1\r\nContent-Length: 1\r\n\r\nx"
        )
        .is_none());

        // Invalid / oversized Content-Length.
        assert!(request_over_tcp(b"POST / HTTP/1.1\r\nContent-Length: nope\r\n\r\n").is_none());
        let oversized = format!(
            "POST / HTTP/1.1\r\nContent-Length: {}\r\n\r\n",
            MAX_BODY_BYTES + 1
        );
        assert!(request_over_tcp(oversized.as_bytes()).is_none());

        // Unsupported transfer encoding / too many headers / oversized headers.
        assert!(
            request_over_tcp(b"POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n").is_none()
        );
        let mut too_many = String::from("GET / HTTP/1.1\r\n");
        for i in 0..=MAX_HEADERS {
            too_many.push_str(&format!("X-H-{i}: 1\r\n"));
        }
        too_many.push_str("\r\n");
        assert!(request_over_tcp(too_many.as_bytes()).is_none());
        let huge_header = format!(
            "GET / HTTP/1.1\r\nX-Big: {}\r\n\r\n",
            "a".repeat(MAX_HEADER_BYTES)
        );
        assert!(request_over_tcp(huge_header.as_bytes()).is_none());

        // Partial EOF before headers complete or with a truncated body.
        assert!(request_over_tcp(b"GET / HTTP/1.1\r\nHost: 127.0.0.1").is_none());
        assert!(request_over_tcp(b"POST / HTTP/1.1\r\nContent-Length: 10\r\n\r\nabc").is_none());
    }

    #[test]
    fn relay_http_parser_handles_missing_content_length_and_slow_reads() {
        // Missing Content-Length means an empty body, which is valid for GET.
        let parsed = request_over_tcp(
            b"GET /rooms/general/messages?workspace=ws-1 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .expect("valid request without Content-Length");
        assert_eq!(parsed.0, "GET");
        assert_eq!(parsed.1, "/rooms/general/messages");
        assert_eq!(parsed.3.as_deref(), Some("ws-1"));
        assert_eq!(parsed.4, "");

        // A slow client that stalls past the per-read timeout still completes before deadline.
        let parsed = slow_request_over_tcp(
            b"POST /rooms/general/messages HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 5\r\n\r\n",
            b"hello",
        )
        .expect("slow partial read should complete");
        assert_eq!(parsed.0, "POST");
        assert_eq!(parsed.4, "hello");
    }

    #[test]
    fn schema_migration_backfills_rooms_from_existing_messages() {
        let path = temp_db_path();
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE relay_messages (
                   seq          INTEGER PRIMARY KEY AUTOINCREMENT,
                   id           TEXT NOT NULL UNIQUE,
                   workspace_id TEXT NOT NULL,
                   room_id      TEXT NOT NULL,
                   sender       TEXT NOT NULL,
                   body         TEXT NOT NULL,
                   sent_at      INTEGER NOT NULL
                 );",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO relay_messages (id, workspace_id, room_id, sender, body, sent_at)
                 VALUES ('legacy-1', 'ws-1', 'legacy-room', 'alice', 'old', 1234)",
                [],
            )
            .unwrap();
        }
        {
            let conn = Connection::open(&path).unwrap();
            init_schema(&conn).unwrap();
            let db = Mutex::new(conn);
            assert_eq!(
                list_workspace_rooms(&db, "ws-1").unwrap(),
                vec!["legacy-room".to_string()]
            );
            assert_eq!(status_counts(&db.lock().unwrap()).unwrap(), (1, 1));
        }
        cleanup_db(&path);
    }
}

#[cfg(test)]
mod fuzz_and_concurrency_tests {
    use super::*;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::AtomicU64;

    static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

    fn tmp_db_path() -> PathBuf {
        std::env::temp_dir().join(format!(
            "kova-relay-fuzz-{}-{}-{}.db",
            std::process::id(),
            now_epoch_ms(),
            TMP_SEQ.fetch_add(1, Ordering::Relaxed)
        ))
    }

    fn tmp_cleanup(path: &Path) {
        let _ = fs::remove_file(path);
        for suffix in ["-wal", "-shm"] {
            let mut sidecar = path.as_os_str().to_os_string();
            sidecar.push(suffix);
            let _ = fs::remove_file(PathBuf::from(sidecar));
        }
    }

    #[test]
    fn id_validators_fuzz_matrix() {
        let valid: Vec<String> = vec![
            "company".into(),
            "personal-work_1".into(),
            "a".into(),
            "0".into(),
            "A-Z".into(),
            "a".repeat(64),
            "-".into(),
            "_".into(),
        ];
        let invalid: Vec<String> = vec![
            String::new(),
            " ".into(),
            "..".into(),
            "../admin".into(),
            "a/b".into(),
            "a\\b".into(),
            "a:b".into(),
            "a\0b".into(),
            "a.".into(),
            "a ".into(),
            ".a".into(),
            "a b".into(),
            "a\tb".into(),
            "😀_room".into(),
            "a".repeat(65),
            "a".repeat(10_000),
            "CON".into(), // valid ASCII here; see note below
        ];
        // Note: this validator is ASCII alnum/-/_ only; Windows reserved names
        // (CON/NUL/AUX) are accepted as ordinary IDs — they cannot traverse or
        // escape scope, which is the actual security property.
        for id in &valid {
            assert!(valid_workspace_id(id), "workspace should be valid: {id:?}");
            assert!(valid_room_id(id), "room should be valid: {id:?}");
        }
        for id in &invalid {
            if id == "CON" {
                continue;
            }
            assert!(
                !valid_workspace_id(id),
                "workspace should be invalid: {id:?}"
            );
            assert!(!valid_room_id(id), "room should be invalid: {id:?}");
        }
        // Reserved names are accepted but harmless (no path/scope meaning):
        assert!(valid_workspace_id("CON") && valid_room_id("CON"));
    }

    fn execute_with_busy_retry<F>(mut op: F) -> Result<(), rusqlite::Error>
    where
        F: FnMut() -> Result<usize, rusqlite::Error>,
    {
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut backoff = Duration::from_millis(5);
        loop {
            match op() {
                Ok(_) => return Ok(()),
                Err(rusqlite::Error::SqliteFailure(err, msg))
                    if matches!(
                        err.code,
                        rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
                    ) && Instant::now() < deadline =>
                {
                    let _ = msg;
                    std::thread::sleep(backoff);
                    backoff = (backoff * 2).min(Duration::from_millis(50));
                }
                Err(e) => return Err(e),
            }
        }
    }

    #[test]
    fn busy_retry_never_swallows_real_sqlite_errors() {
        let mut attempts = 0usize;
        let err = execute_with_busy_retry(|| {
            attempts += 1;
            Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some("unique constraint failed".to_string()),
            ))
        })
        .unwrap_err();
        assert_eq!(attempts, 1, "non-busy error must fail immediately");
        assert!(err.to_string().contains("unique constraint failed"), "{err}");
    }

    #[test]
    fn concurrent_writers_no_drops_or_duplicates() {
        let path = tmp_db_path();
        // Keep the WAL-initializing connection open while worker threads run so
        // Windows does not tear down/recreate `-wal`/`-shm` mid-burst (which can
        // bypass SQLite's busy_timeout with SQLITE_BUSY/ERROR_SHARING_VIOLATION).
        let setup_conn = Connection::open(&path).unwrap();
        init_schema(&setup_conn).unwrap();

        const THREADS: usize = 8;
        const PER: usize = 50;
        let mut handles = Vec::new();
        for t in 0..THREADS {
            let p = path.clone();
            let ws = if t % 2 == 0 { "company" } else { "personal" };
            handles.push(std::thread::spawn(move || {
                let conn = Connection::open(&p).unwrap();
                // Schema already exists (created before spawning). Keep
                // busy_timeout set per connection and retry only transient
                // SQLITE_BUSY / SQLITE_LOCKED while propagating real errors.
                conn.busy_timeout(Duration::from_secs(10))
                    .expect("busy timeout");
                for i in 0..PER {
                    let id = format!("rel-{t}-{i}");
                    let ts = now_epoch_ms();
                    execute_with_busy_retry(|| {
                        conn.execute(
                            "INSERT INTO relay_messages (id, workspace_id, room_id, sender, body, sent_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                            params![id, ws, "room-a", "alice", "hello", ts],
                        )
                    })
                    .unwrap();
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }

        let total: i64 = setup_conn
            .query_row("SELECT COUNT(*) FROM relay_messages", [], |r| r.get(0))
            .unwrap();
        let unique: i64 = setup_conn
            .query_row("SELECT COUNT(DISTINCT id) FROM relay_messages", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(total, (THREADS * PER) as i64, "message dropped");
        assert_eq!(unique, total, "duplicate message ids");

        let comp: i64 = setup_conn
            .query_row(
                "SELECT COUNT(*) FROM relay_messages WHERE workspace_id = 'company'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let pers: i64 = setup_conn
            .query_row(
                "SELECT COUNT(*) FROM relay_messages WHERE workspace_id = 'personal'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(comp, (THREADS / 2 * PER) as i64);
        assert_eq!(pers, (THREADS / 2 * PER) as i64);
        drop(setup_conn);
        tmp_cleanup(&path);
    }

    fn sample_envelope(workspace_id: &str, room_id: &str, nonce: &str) -> EncryptedEnvelope {
        EncryptedEnvelope {
            workspace_id: workspace_id.to_string(),
            room_id: room_id.to_string(),
            key_id: "k-2026-12".to_string(),
            nonce: nonce.to_string(),
            ciphertext: "b3BhcXVlLWNpcGhlcnRleHQ=".to_string(),
            sent_at: 1_735_000_000_000,
        }
    }

    #[test]
    fn envelope_gate_accepts_valid_and_rejects_replay_and_bad_shapes() {
        let mut gate = EnvelopeGate::default();
        let env = sample_envelope("company", "general", "nonce-1234567890");
        let ok = gate.admit("peer-a", &env, 1_000).unwrap();
        assert!(ok.accepted);
        assert_eq!(ok.workspace_id, "company");
        assert_eq!(ok.room_id, "general");
        assert_eq!(ok.key_id, "k-2026-12");
        assert_eq!(ok.nonce_cache_size, 1);
        assert_eq!(ok.client_requests_in_window, 1);

        // Exact replay and whitespace-padded replay are rejected.
        assert_eq!(
            gate.admit("peer-a", &env, 1_001).unwrap_err(),
            "replayed envelope nonce"
        );
        let padded = sample_envelope("company", "general", "  nonce-1234567890  ");
        assert_eq!(
            gate.admit("peer-b", &padded, 1_002).unwrap_err(),
            "replayed envelope nonce"
        );

        // Same nonce in a different workspace is accepted because scope is part of the key.
        let other_ws = sample_envelope("personal", "general", "nonce-1234567890");
        let ok_other = gate.admit("peer-a", &other_ws, 1_003).unwrap();
        assert_eq!(ok_other.nonce_cache_size, 2);

        // Forbidden secret markers rejected.
        let mut with_sk = sample_envelope("company", "general", "nonce-secret-01");
        with_sk.ciphertext = "sk-live-not-ciphertext".to_string();
        assert_eq!(
            gate.admit("peer-a", &with_sk, 1_004).unwrap_err(),
            "envelope contains forbidden key material marker"
        );
        let mut with_pem = sample_envelope("company", "general", "nonce-secret-02");
        with_pem.ciphertext = "-----BEGIN PRIVATE KEY-----".to_string();
        assert_eq!(
            gate.admit("peer-a", &with_pem, 1_005).unwrap_err(),
            "envelope contains forbidden key material marker"
        );

        // Short nonce and oversized ciphertext rejected.
        let short_nonce = sample_envelope("company", "general", "too-short");
        assert_eq!(
            gate.admit("peer-a", &short_nonce, 1_006).unwrap_err(),
            "invalid envelope nonce length"
        );
        let mut huge_ct = sample_envelope("company", "general", "nonce-huge-0001");
        huge_ct.ciphertext = "A".repeat(ENVELOPE_CIPHERTEXT_MAX_LEN + 1);
        assert_eq!(
            gate.admit("peer-a", &huge_ct, 1_007).unwrap_err(),
            "invalid envelope ciphertext length"
        );
    }

    #[test]
    fn envelope_nonce_cache_evicts_fifo_and_rate_limiter_resets_after_window() {
        let mut cache = NonceCache::new(2);
        assert_eq!(cache.check_and_insert("a".into()).unwrap(), 1);
        assert_eq!(cache.check_and_insert("b".into()).unwrap(), 2);
        assert!(cache.check_and_insert("a".into()).is_err());
        assert_eq!(cache.check_and_insert("c".into()).unwrap(), 2);
        // "a" was evicted FIFO, so it can enter again once displaced.
        assert_eq!(cache.check_and_insert("a".into()).unwrap(), 2);

        let mut limiter = ClientRateLimiter::new(10_000, 2, 2);
        assert_eq!(limiter.allow("peer-1", 1_000).unwrap(), 1);
        assert_eq!(limiter.allow("peer-1", 2_000).unwrap(), 2);
        assert_eq!(
            limiter.allow("peer-1", 3_000).unwrap_err(),
            "envelope rate limit exceeded"
        );
        // Other client still allowed within its own bucket.
        assert_eq!(limiter.allow("peer-2", 3_000).unwrap(), 1);
        // Table full fails closed until a bucket expires.
        assert_eq!(
            limiter.allow("peer-3", 3_500).unwrap_err(),
            "envelope rate limit client table full"
        );
        // After the 10s window elapses, peer-1 is allowed again and expired buckets evict.
        assert_eq!(limiter.allow("peer-1", 12_001).unwrap(), 1);
        assert_eq!(limiter.allow("peer-3", 13_501).unwrap(), 1);
    }

    #[test]
    fn e2e_encrypt_decrypt_round_trip_and_two_workspace_isolation() {
        let key_a = [0x11u8; E2E_KEY_BYTES];
        let key_b = [0x22u8; E2E_KEY_BYTES];
        let env_a = encrypt_envelope_with_key(
            &key_a,
            "company",
            "general",
            "k-2026-12",
            "secret company standup",
            1_735_000_000_123,
        )
        .unwrap();
        let env_b = encrypt_envelope_with_key(
            &key_b,
            "personal",
            "general",
            "k-2026-12",
            "private personal note",
            1_735_000_000_456,
        )
        .unwrap();
        assert!(!env_a.ciphertext.contains("secret company standup"));
        assert_eq!(
            decrypt_envelope_with_key(&key_a, &env_a).unwrap(),
            "secret company standup"
        );
        assert_eq!(
            decrypt_envelope_with_key(&key_b, &env_b).unwrap(),
            "private personal note"
        );
        // Cross-workspace key fails loudly.
        assert!(decrypt_envelope_with_key(&key_b, &env_a).is_err());
        assert!(decrypt_envelope_with_key(&key_a, &env_b).is_err());
    }

    #[test]
    fn e2e_decrypt_rejects_wrong_key_tampered_ciphertext_and_aad_swap() {
        let key = [0x33u8; E2E_KEY_BYTES];
        let wrong_key = [0x44u8; E2E_KEY_BYTES];
        let env = encrypt_envelope_with_key(
            &key,
            "company",
            "room-a",
            "k-1",
            "launch check",
            1_735_000_000_999,
        )
        .unwrap();

        assert!(decrypt_envelope_with_key(&wrong_key, &env).is_err());

        // Flip one byte in decoded ciphertext.
        let mut raw_ct = BASE64_STD.decode(&env.ciphertext).unwrap();
        raw_ct[0] ^= 0x01;
        let mut tampered = env.clone();
        tampered.ciphertext = BASE64_STD.encode(raw_ct);
        assert!(decrypt_envelope_with_key(&key, &tampered).is_err());

        // Any AAD field mutation fails authentication tag check.
        let mut ws_swap = env.clone();
        ws_swap.workspace_id = "personal".to_string();
        assert!(decrypt_envelope_with_key(&key, &ws_swap).is_err());

        let mut room_swap = env.clone();
        room_swap.room_id = "room-b".to_string();
        assert!(decrypt_envelope_with_key(&key, &room_swap).is_err());

        let mut key_swap = env.clone();
        key_swap.key_id = "k-2".to_string();
        assert!(decrypt_envelope_with_key(&key, &key_swap).is_err());

        let mut ts_swap = env;
        ts_swap.sent_at += 1;
        assert!(decrypt_envelope_with_key(&key, &ts_swap).is_err());
    }

    #[test]
    fn e2e_gate_plus_decrypt_rejects_replayed_nonce_and_bad_inputs() {
        let key = [0x55u8; E2E_KEY_BYTES];
        let env = encrypt_envelope_with_key(&key, "company", "general", "k-1", "hi", 1000).unwrap();
        let mut gate = EnvelopeGate::default();
        assert!(gate.admit("peer-a", &env, 1001).is_ok());
        assert_eq!(decrypt_envelope_with_key(&key, &env).unwrap(), "hi");
        assert_eq!(
            gate.admit("peer-a", &env, 1002).unwrap_err(),
            "replayed envelope nonce"
        );

        assert!(encrypt_envelope_with_key(&key, "company", "general", "k-1", "", 1000).is_err());
        let huge = "x".repeat(E2E_MAX_PLAINTEXT_BYTES + 1);
        assert!(encrypt_envelope_with_key(&key, "company", "general", "k-1", &huge, 1000).is_err());

        let mut short_nonce = env;
        short_nonce.nonce = BASE64_STD.encode([1u8; 12]);
        assert_eq!(
            decrypt_envelope_with_key(&key, &short_nonce).unwrap_err(),
            "envelope nonce must decode to 24 bytes"
        );
    }

    #[test]
    fn e2e_safety_number_matches_16_block_uppercase_format() {
        let fp = safety_number_from_key_material(&[0xab; E2E_KEY_BYTES]);
        let parts: Vec<&str> = fp.split(' ').collect();
        assert_eq!(parts.len(), 16);
        assert!(parts
            .iter()
            .all(|p| p.len() == 4 && p.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_lowercase())));
        assert_eq!(e2e_vault_key_name("company", "general", "k-1").len(), 34);
        assert_ne!(
            e2e_vault_key_name("a|b", "c", "k"),
            e2e_vault_key_name("a", "b|c", "k")
        );
    }

    #[test]
    fn e2e_envelopes_persist_isolate_workspaces_and_reject_replay_across_reopen() {
        let path = tmp_db_path();
        let key_company = [0x61u8; E2E_KEY_BYTES];
        let key_personal = [0x72u8; E2E_KEY_BYTES];
        let secret_company = "COMPANY-ONLY-SUPERSECRET-MSG";
        let secret_personal = "PERSONAL-ONLY-PRIVATE-MSG";

        let env_company = encrypt_envelope_with_key(
            &key_company,
            "company",
            "general",
            "k-2026-12",
            secret_company,
            1_735_100_000_001,
        )
        .unwrap();
        let env_personal = encrypt_envelope_with_key(
            &key_personal,
            "personal",
            "general",
            "k-2026-12",
            secret_personal,
            1_735_100_000_002,
        )
        .unwrap();

        {
            let conn = Connection::open(&path).unwrap();
            init_schema(&conn).unwrap();
            let db = Mutex::new(conn);
            let gate = Mutex::new(EnvelopeGate::default());

            // Normal sends into two isolated workspaces with identical room_id.
            assert!(
                push_room_envelope(&db, &gate, "peer-a", "company", "general", &env_company, 1000)
                    .unwrap()
                    .accepted
            );
            assert!(
                push_room_envelope(&db, &gate, "peer-b", "personal", "general", &env_personal, 1001)
                    .unwrap()
                    .accepted
            );

            // Replay fails immediately in gate.
            assert_eq!(
                push_room_envelope(&db, &gate, "peer-a", "company", "general", &env_company, 1002)
                    .unwrap_err(),
                "replayed envelope nonce"
            );

            // Route / envelope workspace mismatch fails loudly.
            assert_eq!(
                push_room_envelope(&db, &gate, "peer-a", "personal", "general", &env_company, 1003)
                    .unwrap_err(),
                "envelope workspace or room does not match route"
            );
        }

        // Simulate restart/reconnect with a brand-new DB handle and empty in-memory gate:
        // SQLite UNIQUE constraint still rejects replay, and raw DB bytes hold zero plaintext.
        {
            let conn = Connection::open(&path).unwrap();
            init_schema(&conn).unwrap();
            let db = Mutex::new(conn);
            let fresh_gate = Mutex::new(EnvelopeGate::default());

            assert_eq!(
                push_room_envelope(
                    &db,
                    &fresh_gate,
                    "peer-a",
                    "company",
                    "general",
                    &env_company,
                    2000
                )
                .unwrap_err(),
                "replayed envelope nonce"
            );

            let company_envs = read_room_envelopes(&db, "company", "general", 50).unwrap();
            assert_eq!(company_envs.len(), 1);
            assert_eq!(
                decrypt_envelope_with_key(&key_company, &company_envs[0]).unwrap(),
                secret_company
            );
            assert!(decrypt_envelope_with_key(&key_personal, &company_envs[0]).is_err());

            let personal_envs = read_room_envelopes(&db, "personal", "general", 50).unwrap();
            assert_eq!(personal_envs.len(), 1);
            assert_eq!(
                decrypt_envelope_with_key(&key_personal, &personal_envs[0]).unwrap(),
                secret_personal
            );
        }

        let raw_db = fs::read(&path).unwrap();
        assert!(!raw_db
            .windows(secret_company.len())
            .any(|w| w == secret_company.as_bytes()));
        assert!(!raw_db
            .windows(secret_personal.len())
            .any(|w| w == secret_personal.as_bytes()));

        tmp_cleanup(&path);
    }
}
