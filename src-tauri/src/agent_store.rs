//! Event-Sourced Hash-Chained Session Store & FTS5 Progressive Memory Engine.
//!
//! Combines:
//! - DSH-class append-only event sourcing with SHA-256 hash chaining, native
//!   session branching/forking (`fork_session`), revert (`revert_session`), and
//!   tamper verification (`verify_session_chain`).
//! - Hermes-class cross-session memory backed by bundled SQLite FTS5 (zero
//!   external Python/Chroma dependency) with workspace isolation, secret
//!   redaction before write, and byte-capped progressive disclosure recall.

use crate::extensions::looks_like_raw_secret;
use crate::util::now_epoch_ms;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::State;

static ID_SEQ: AtomicU64 = AtomicU64::new(1);

const MAX_MEMORY_TITLE: usize = 120;
const MAX_MEMORY_CONTENT: usize = 4096;
const MAX_SCOPE_TAG: usize = 64;
const MAX_SESSIONS_LIST: usize = 100;
const GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

const SCHEMA_SQL: &str = "
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS runner_retries (
    task_id TEXT PRIMARY KEY,
    attempt INTEGER NOT NULL DEFAULT 0,
    used_turns INTEGER NOT NULL DEFAULT 0,
    used_minutes REAL NOT NULL DEFAULT 0,
    used_cost_usd REAL NOT NULL DEFAULT 0,
    next_at_ms INTEGER NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS agent_sessions (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    title TEXT NOT NULL,
    repo_cwd TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    model TEXT NOT NULL,
    head_seq INTEGER NOT NULL DEFAULT 0,
    forked_from_session_id TEXT,
    forked_from_seq INTEGER,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_sessions_ws
    ON agent_sessions(workspace_id, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS agent_events (
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    parent_seq INTEGER,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    entry_hash TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    PRIMARY KEY (session_id, seq),
    FOREIGN KEY (session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS agent_memories (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    scope_tag TEXT NOT NULL DEFAULT 'general',
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    salience REAL NOT NULL DEFAULT 1.0,
    access_count INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_memories_ws
    ON agent_memories(workspace_id, updated_at_ms DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS agent_memories_fts USING fts5(
    id UNINDEXED,
    workspace_id UNINDEXED,
    scope_tag,
    title,
    content
);
";

#[derive(Clone)]
pub struct AgentStoreState(pub Arc<Mutex<Connection>>);

impl AgentStoreState {
    pub fn init() -> Result<Self, String> {
        let base = dirs::data_local_dir()
            .or_else(dirs::config_dir)
            .ok_or_else(|| "Unable to locate local data directory".to_string())?;
        let dir = base.join("kova-agent");
        fs::create_dir_all(&dir).map_err(|e| format!("Failed creating data dir: {e}"))?;
        Self::open(&dir.join("agent_engine.sqlite"))
    }

    pub fn open(path: &Path) -> Result<Self, String> {
        let conn = Connection::open(path)
            .map_err(|e| format!("Failed opening agent_engine.sqlite: {e}"))?;
        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| format!("Failed initializing agent store schema: {e}"))?;
        Ok(Self(Arc::new(Mutex::new(conn))))
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("Failed opening in-memory sqlite: {e}"))?;
        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| format!("Failed initializing in-memory schema: {e}"))?;
        Ok(Self(Arc::new(Mutex::new(conn))))
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub repo_cwd: String,
    pub provider_id: String,
    pub model: String,
    pub head_seq: i64,
    pub forked_from_session_id: Option<String>,
    pub forked_from_seq: Option<i64>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionEvent {
    pub session_id: String,
    pub seq: i64,
    pub parent_seq: Option<i64>,
    pub event_type: String,
    pub payload_json: String,
    pub prev_hash: String,
    pub entry_hash: String,
    pub created_at_ms: i64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChainVerification {
    pub session_id: String,
    pub ok: bool,
    pub checked: usize,
    pub broken_at_seq: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryEntry {
    pub id: String,
    pub workspace_id: String,
    pub scope_tag: String,
    pub title: String,
    pub content: String,
    pub salience: f64,
    pub access_count: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct DeleteResult {
    pub removed: bool,
}

fn next_id(prefix: &str) -> String {
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{}-{seq}", now_epoch_ms())
}

fn validate_ws(raw: &str) -> Result<String, String> {
    let ws = raw.trim();
    if ws.is_empty()
        || ws.len() > 64
        || !ws
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err("Invalid workspace ID".into());
    }
    Ok(ws.to_string())
}

fn compute_entry_hash(
    session_id: &str,
    seq: i64,
    parent_seq: Option<i64>,
    event_type: &str,
    payload_json: &str,
    prev_hash: &str,
) -> String {
    let mut hasher = Sha256::new();
    let parent_str = parent_seq.map(|n| n.to_string()).unwrap_or_default();
    hasher.update(
        format!("{session_id}|{seq}|{parent_str}|{event_type}|{payload_json}|{prev_hash}")
            .as_bytes(),
    );
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn sanitize_fts_query(raw: &str) -> Option<String> {
    let terms: Vec<String> = raw
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .map(str::trim)
        .filter(|t| t.len() >= 2 && t.len() <= 48)
        .take(12)
        .map(|t| format!("\"{}\"*", t.to_ascii_lowercase()))
        .collect();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" OR "))
    }
}

fn scrub_memory_text(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    let safe = if looks_like_raw_secret(trimmed) {
        "[REDACTED — secret-like text removed before persisting]"
    } else {
        trimmed
    };
    safe.chars().take(max_chars).collect()
}

pub fn create_session(
    conn: &Connection,
    workspace_id: &str,
    title: &str,
    repo_cwd: &str,
    provider_id: &str,
    model: &str,
) -> Result<SessionSummary, String> {
    let ws = validate_ws(workspace_id)?;
    let id = next_id("esess");
    let now = now_epoch_ms() as i64;
    let clean_title: String = title.trim().chars().take(120).collect();
    let clean_title = if clean_title.is_empty() {
        "New session".to_string()
    } else {
        clean_title
    };
    conn.execute(
        "INSERT INTO agent_sessions (id, workspace_id, title, repo_cwd, provider_id, model, head_seq, created_at_ms, updated_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?7)",
        params![id, ws, clean_title, repo_cwd, provider_id, model, now],
    )
    .map_err(|e| format!("Failed creating session: {e}"))?;
    get_session(conn, &id)
}

pub fn get_session(conn: &Connection, session_id: &str) -> Result<SessionSummary, String> {
    conn.query_row(
        "SELECT id, workspace_id, title, repo_cwd, provider_id, model, head_seq,
                forked_from_session_id, forked_from_seq, created_at_ms, updated_at_ms
         FROM agent_sessions WHERE id = ?1",
        params![session_id],
        |r| {
            Ok(SessionSummary {
                id: r.get(0)?,
                workspace_id: r.get(1)?,
                title: r.get(2)?,
                repo_cwd: r.get(3)?,
                provider_id: r.get(4)?,
                model: r.get(5)?,
                head_seq: r.get(6)?,
                forked_from_session_id: r.get(7)?,
                forked_from_seq: r.get(8)?,
                created_at_ms: r.get(9)?,
                updated_at_ms: r.get(10)?,
            })
        },
    )
    .map_err(|e| format!("Session not found ({session_id}): {e}"))
}

pub fn append_event(
    conn: &Connection,
    session_id: &str,
    event_type: &str,
    payload_json: &str,
) -> Result<SessionEvent, String> {
    let last: Option<(i64, String)> = conn
        .query_row(
            "SELECT seq, entry_hash FROM agent_events WHERE session_id = ?1 ORDER BY seq DESC LIMIT 1",
            params![session_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("Failed reading tail event: {e}"))?;

    let (parent_seq, prev_hash) = match last {
        Some((s, h)) => (Some(s), h),
        None => (None, GENESIS_HASH.to_string()),
    };
    let seq = parent_seq.unwrap_or(0) + 1;
    let entry_hash =
        compute_entry_hash(session_id, seq, parent_seq, event_type, payload_json, &prev_hash);
    let now = now_epoch_ms() as i64;

    conn.execute(
        "INSERT INTO agent_events (session_id, seq, parent_seq, event_type, payload_json, prev_hash, entry_hash, created_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![session_id, seq, parent_seq, event_type, payload_json, prev_hash, entry_hash, now],
    )
    .map_err(|e| format!("Failed appending event: {e}"))?;
    conn.execute(
        "UPDATE agent_sessions SET head_seq = ?1, updated_at_ms = ?2 WHERE id = ?3",
        params![seq, now, session_id],
    )
    .map_err(|e| format!("Failed updating session head: {e}"))?;

    Ok(SessionEvent {
        session_id: session_id.to_string(),
        seq,
        parent_seq,
        event_type: event_type.to_string(),
        payload_json: payload_json.to_string(),
        prev_hash,
        entry_hash,
        created_at_ms: now,
    })
}

pub fn list_sessions(conn: &Connection, workspace_id: &str) -> Result<Vec<SessionSummary>, String> {
    let ws = validate_ws(workspace_id)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, workspace_id, title, repo_cwd, provider_id, model, head_seq,
                    forked_from_session_id, forked_from_seq, created_at_ms, updated_at_ms
             FROM agent_sessions WHERE workspace_id = ?1 ORDER BY updated_at_ms DESC LIMIT ?2",
        )
        .map_err(|e| format!("Prepare failed: {e}"))?;
    let rows = stmt
        .query_map(params![ws, MAX_SESSIONS_LIST as i64], |r| {
            Ok(SessionSummary {
                id: r.get(0)?,
                workspace_id: r.get(1)?,
                title: r.get(2)?,
                repo_cwd: r.get(3)?,
                provider_id: r.get(4)?,
                model: r.get(5)?,
                head_seq: r.get(6)?,
                forked_from_session_id: r.get(7)?,
                forked_from_seq: r.get(8)?,
                created_at_ms: r.get(9)?,
                updated_at_ms: r.get(10)?,
            })
        })
        .map_err(|e| format!("Query failed: {e}"))?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| format!("Row decode failed: {e}"))?);
    }
    Ok(out)
}

pub fn list_events(conn: &Connection, session_id: &str) -> Result<Vec<SessionEvent>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT session_id, seq, parent_seq, event_type, payload_json, prev_hash, entry_hash, created_at_ms
             FROM agent_events WHERE session_id = ?1 ORDER BY seq ASC",
        )
        .map_err(|e| format!("Prepare failed: {e}"))?;
    let rows = stmt
        .query_map(params![session_id], |r| {
            Ok(SessionEvent {
                session_id: r.get(0)?,
                seq: r.get(1)?,
                parent_seq: r.get(2)?,
                event_type: r.get(3)?,
                payload_json: r.get(4)?,
                prev_hash: r.get(5)?,
                entry_hash: r.get(6)?,
                created_at_ms: r.get(7)?,
            })
        })
        .map_err(|e| format!("Query failed: {e}"))?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|e| format!("Row decode failed: {e}"))?);
    }
    Ok(out)
}

pub fn verify_session_chain(
    conn: &Connection,
    session_id: &str,
) -> Result<ChainVerification, String> {
    let events = list_events(conn, session_id)?;
    let mut expected_prev = GENESIS_HASH.to_string();
    let mut expected_parent: Option<i64> = None;

    for (expected_seq, ev) in (1i64..).zip(&events) {
        let recomputed = compute_entry_hash(
            &ev.session_id,
            ev.seq,
            ev.parent_seq,
            &ev.event_type,
            &ev.payload_json,
            &ev.prev_hash,
        );
        if ev.seq != expected_seq
            || ev.parent_seq != expected_parent
            || ev.prev_hash != expected_prev
            || ev.entry_hash != recomputed
        {
            return Ok(ChainVerification {
                session_id: session_id.to_string(),
                ok: false,
                checked: events.len(),
                broken_at_seq: Some(ev.seq),
            });
        }
        expected_prev = ev.entry_hash.clone();
        expected_parent = Some(ev.seq);
    }

    Ok(ChainVerification {
        session_id: session_id.to_string(),
        ok: true,
        checked: events.len(),
        broken_at_seq: None,
    })
}

pub fn fork_session(
    conn: &Connection,
    source_id: &str,
    at_seq: i64,
    new_title: Option<&str>,
) -> Result<SessionSummary, String> {
    let src = get_session(conn, source_id)?;
    let cut = at_seq.clamp(0, src.head_seq);
    let events = list_events(conn, source_id)?;
    let id = next_id("esess");
    let now = now_epoch_ms() as i64;
    let title = new_title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(120).collect::<String>())
        .unwrap_or_else(|| format!("Fork: {}", src.title));

    conn.execute(
        "INSERT INTO agent_sessions (id, workspace_id, title, repo_cwd, provider_id, model, head_seq, forked_from_session_id, forked_from_seq, created_at_ms, updated_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8, ?9, ?9)",
        params![
            id,
            src.workspace_id,
            title,
            src.repo_cwd,
            src.provider_id,
            src.model,
            src.id,
            cut,
            now
        ],
    )
    .map_err(|e| format!("Failed creating forked session: {e}"))?;

    for ev in events.into_iter().filter(|e| e.seq <= cut) {
        append_event(conn, &id, &ev.event_type, &ev.payload_json)?;
    }
    get_session(conn, &id)
}

pub fn revert_session(
    conn: &Connection,
    session_id: &str,
    to_seq: i64,
) -> Result<SessionSummary, String> {
    let session = get_session(conn, session_id)?;
    let target = to_seq.clamp(0, session.head_seq);
    conn.execute(
        "DELETE FROM agent_events WHERE session_id = ?1 AND seq > ?2",
        params![session_id, target],
    )
    .map_err(|e| format!("Failed reverting events: {e}"))?;
    let now = now_epoch_ms() as i64;
    conn.execute(
        "UPDATE agent_sessions SET head_seq = ?1, updated_at_ms = ?2 WHERE id = ?3",
        params![target, now, session_id],
    )
    .map_err(|e| format!("Failed updating session head: {e}"))?;
    get_session(conn, session_id)
}

pub fn save_memory(
    conn: &Connection,
    workspace_id: &str,
    title: &str,
    content: &str,
    scope_tag: Option<&str>,
    salience: Option<f64>,
) -> Result<MemoryEntry, String> {
    let ws = validate_ws(workspace_id)?;
    let clean_title = scrub_memory_text(title, MAX_MEMORY_TITLE);
    let clean_content = scrub_memory_text(content, MAX_MEMORY_CONTENT);
    if clean_title.is_empty() || clean_content.is_empty() {
        return Err("Memory title and content cannot be empty".into());
    }
    let clean_tag: String = scope_tag
        .unwrap_or("general")
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .take(MAX_SCOPE_TAG)
        .collect();
    let tag = if clean_tag.is_empty() {
        "general".to_string()
    } else {
        clean_tag
    };
    let sal = salience.unwrap_or(1.0).clamp(0.1, 10.0);
    let id = next_id("mem");
    let now = now_epoch_ms() as i64;

    conn.execute(
        "INSERT INTO agent_memories (id, workspace_id, scope_tag, title, content, salience, access_count, created_at_ms, updated_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?7)",
        params![id, ws, tag, clean_title, clean_content, sal, now],
    )
    .map_err(|e| format!("Failed saving memory: {e}"))?;
    conn.execute(
        "INSERT INTO agent_memories_fts (id, workspace_id, scope_tag, title, content)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, ws, tag, clean_title, clean_content],
    )
    .map_err(|e| format!("Failed indexing memory in FTS5: {e}"))?;

    Ok(MemoryEntry {
        id,
        workspace_id: ws,
        scope_tag: tag,
        title: clean_title,
        content: clean_content,
        salience: sal,
        access_count: 0,
        created_at_ms: now,
        updated_at_ms: now,
    })
}

pub fn search_memories(
    conn: &Connection,
    workspace_id: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<MemoryEntry>, String> {
    let ws = validate_ws(workspace_id)?;
    let cap = limit.clamp(1, 50) as i64;
    let mut results = Vec::new();

    if let Some(fts_q) = sanitize_fts_query(query) {
        let mut stmt = conn
            .prepare(
                "SELECT m.id, m.workspace_id, m.scope_tag, m.title, m.content,
                        m.salience, m.access_count, m.created_at_ms, m.updated_at_ms
                 FROM agent_memories_fts f
                 JOIN agent_memories m ON m.id = f.id
                 WHERE agent_memories_fts MATCH ?1 AND m.workspace_id = ?2
                 ORDER BY (bm25(agent_memories_fts) - m.salience * 0.5) ASC, m.updated_at_ms DESC
                 LIMIT ?3",
            )
            .map_err(|e| format!("FTS query prepare failed: {e}"))?;
        let rows = stmt
            .query_map(params![fts_q, ws, cap], |r| {
                Ok(MemoryEntry {
                    id: r.get(0)?,
                    workspace_id: r.get(1)?,
                    scope_tag: r.get(2)?,
                    title: r.get(3)?,
                    content: r.get(4)?,
                    salience: r.get(5)?,
                    access_count: r.get(6)?,
                    created_at_ms: r.get(7)?,
                    updated_at_ms: r.get(8)?,
                })
            })
            .map_err(|e| format!("FTS query failed: {e}"))?;
        for item in rows {
            results.push(item.map_err(|e| format!("Row decode failed: {e}"))?);
        }
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, workspace_id, scope_tag, title, content,
                        salience, access_count, created_at_ms, updated_at_ms
                 FROM agent_memories WHERE workspace_id = ?1
                 ORDER BY salience DESC, updated_at_ms DESC LIMIT ?2",
            )
            .map_err(|e| format!("Memory list prepare failed: {e}"))?;
        let rows = stmt
            .query_map(params![ws, cap], |r| {
                Ok(MemoryEntry {
                    id: r.get(0)?,
                    workspace_id: r.get(1)?,
                    scope_tag: r.get(2)?,
                    title: r.get(3)?,
                    content: r.get(4)?,
                    salience: r.get(5)?,
                    access_count: r.get(6)?,
                    created_at_ms: r.get(7)?,
                    updated_at_ms: r.get(8)?,
                })
            })
            .map_err(|e| format!("Memory list failed: {e}"))?;
        for item in rows {
            results.push(item.map_err(|e| format!("Row decode failed: {e}"))?);
        }
    }

    for entry in &results {
        let _ = conn.execute(
            "UPDATE agent_memories SET access_count = access_count + 1 WHERE id = ?1 AND workspace_id = ?2",
            params![entry.id, ws],
        );
    }
    Ok(results)
}

pub fn delete_memory(conn: &Connection, workspace_id: &str, id: &str) -> Result<bool, String> {
    let ws = validate_ws(workspace_id)?;
    let changed = conn
        .execute(
            "DELETE FROM agent_memories WHERE id = ?1 AND workspace_id = ?2",
            params![id, ws],
        )
        .map_err(|e| format!("Failed deleting memory: {e}"))?;
    if changed > 0 {
        let _ = conn.execute(
            "DELETE FROM agent_memories_fts WHERE id = ?1 AND workspace_id = ?2",
            params![id, ws],
        );
    }
    Ok(changed > 0)
}

/// Level-0 progressive disclosure recall formatted for system prompt injection.
pub fn recall_memories_context(
    conn: &Connection,
    workspace_id: &str,
    query: &str,
    max_items: usize,
    max_bytes: usize,
) -> Option<String> {
    let hits = search_memories(conn, workspace_id, query, max_items).ok()?;
    if hits.is_empty() || max_bytes == 0 {
        return None;
    }
    let mut lines = vec!["[Recalled workspace memory]".to_string()];
    for m in hits {
        let snippet: String = m.content.chars().take(180).collect();
        lines.push(format!("- [{}] {}: {}", m.scope_tag, m.title, snippet));
    }
    let joined = lines.join("\n");
    if joined.len() <= max_bytes {
        return Some(joined);
    }
    let mut cut = max_bytes;
    while cut > 0 && !joined.is_char_boundary(cut) {
        cut -= 1;
    }
    Some(joined[..cut].to_string())
}

// Keep unused import check clean across platforms
#[allow(dead_code)]
fn _keep_path(_: PathBuf) {}

// ---------------------------------------------------------------------------
// Tauri IPC commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn engine_session_list(
    store: State<'_, AgentStoreState>,
    workspace_id: String,
) -> Result<Vec<SessionSummary>, String> {
    let conn = store.0.lock().map_err(|_| "agent store lock poisoned")?;
    list_sessions(&conn, &workspace_id)
}

#[tauri::command]
pub fn engine_session_events(
    store: State<'_, AgentStoreState>,
    session_id: String,
) -> Result<Vec<SessionEvent>, String> {
    let conn = store.0.lock().map_err(|_| "agent store lock poisoned")?;
    list_events(&conn, &session_id)
}

#[tauri::command]
pub fn engine_session_verify(
    store: State<'_, AgentStoreState>,
    session_id: String,
) -> Result<ChainVerification, String> {
    let conn = store.0.lock().map_err(|_| "agent store lock poisoned")?;
    verify_session_chain(&conn, &session_id)
}

#[tauri::command]
pub fn engine_session_fork(
    store: State<'_, AgentStoreState>,
    session_id: String,
    at_seq: i64,
    title: Option<String>,
) -> Result<SessionSummary, String> {
    let conn = store.0.lock().map_err(|_| "agent store lock poisoned")?;
    fork_session(&conn, &session_id, at_seq, title.as_deref())
}

#[tauri::command]
pub fn engine_session_revert(
    store: State<'_, AgentStoreState>,
    session_id: String,
    to_seq: i64,
) -> Result<SessionSummary, String> {
    let conn = store.0.lock().map_err(|_| "agent store lock poisoned")?;
    revert_session(&conn, &session_id, to_seq)
}

#[tauri::command]
pub fn engine_memory_save(
    store: State<'_, AgentStoreState>,
    workspace_id: String,
    title: String,
    content: String,
    scope_tag: Option<String>,
    salience: Option<f64>,
) -> Result<MemoryEntry, String> {
    let conn = store.0.lock().map_err(|_| "agent store lock poisoned")?;
    save_memory(
        &conn,
        &workspace_id,
        &title,
        &content,
        scope_tag.as_deref(),
        salience,
    )
}

#[tauri::command]
pub fn engine_memory_search(
    store: State<'_, AgentStoreState>,
    workspace_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<MemoryEntry>, String> {
    let conn = store.0.lock().map_err(|_| "agent store lock poisoned")?;
    search_memories(&conn, &workspace_id, &query, limit.unwrap_or(10))
}

#[tauri::command]
pub fn engine_memory_delete(
    store: State<'_, AgentStoreState>,
    workspace_id: String,
    id: String,
) -> Result<DeleteResult, String> {
    let conn = store.0.lock().map_err(|_| "agent store lock poisoned")?;
    let removed = delete_memory(&conn, &workspace_id, &id)?;
    Ok(DeleteResult { removed })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_chain_verifies_detects_tamper_forks_and_reverts() {
        let store = AgentStoreState::open_in_memory().unwrap();
        let conn = store.0.lock().unwrap();
        let s = create_session(&conn, "company", "Fix auth", "/repo", "openai", "gpt-4.1").unwrap();
        append_event(&conn, &s.id, "user_prompt", r#"{"text":"hi"}"#).unwrap();
        append_event(&conn, &s.id, "tool_call", r#"{"tool":"read_file"}"#).unwrap();
        append_event(&conn, &s.id, "assistant_message", r#"{"text":"done"}"#).unwrap();

        let v = verify_session_chain(&conn, &s.id).unwrap();
        assert!(v.ok && v.checked == 3);

        // Fork at seq 2 produces an independent valid branch with lineage.
        let branch = fork_session(&conn, &s.id, 2, Some("Alt branch")).unwrap();
        assert_eq!(branch.head_seq, 2);
        assert_eq!(branch.forked_from_session_id.as_deref(), Some(s.id.as_str()));
        assert_eq!(branch.forked_from_seq, Some(2));
        assert!(verify_session_chain(&conn, &branch.id).unwrap().ok);

        // Revert main session back to seq 1 stays chain-valid.
        let rev = revert_session(&conn, &s.id, 1).unwrap();
        assert_eq!(rev.head_seq, 1);
        assert!(verify_session_chain(&conn, &s.id).unwrap().ok);

        // Tampering with payload breaks SHA-256 verification.
        conn.execute(
            "UPDATE agent_events SET payload_json = '{\"text\":\"hacked\"}' WHERE session_id = ?1 AND seq = 1",
            params![s.id],
        )
        .unwrap();
        let bad = verify_session_chain(&conn, &s.id).unwrap();
        assert!(!bad.ok);
        assert_eq!(bad.broken_at_seq, Some(1));
    }

    #[test]
    fn fts5_memory_isolates_workspaces_redacts_secrets_and_recalls() {
        let store = AgentStoreState::open_in_memory().unwrap();
        let conn = store.0.lock().unwrap();

        save_memory(
            &conn,
            "company",
            "Auth middleware rule",
            "Always verify JWT issuer before parsing claims.",
            Some("security"),
            Some(3.0),
        )
        .unwrap();
        save_memory(
            &conn,
            "personal",
            "Auth hobby note",
            "Personal oauth experiment",
            Some("notes"),
            Some(1.0),
        )
        .unwrap();
        let secret_mem = save_memory(
            &conn,
            "company",
            "Bad paste",
            "my key is sk-live-secret9999",
            None,
            None,
        )
        .unwrap();
        assert!(secret_mem.content.contains("[REDACTED"));

        // Workspace isolation: company search never returns personal memory.
        let hits = search_memories(&conn, "company", "auth", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Auth middleware rule");

        // Punctuation-heavy query never breaks FTS5 syntax.
        let safe = search_memories(&conn, "company", "auth-middleware \"OR\" *", 5).unwrap();
        assert_eq!(safe.len(), 1);

        let ctx = recall_memories_context(&conn, "company", "JWT issuer", 3, 512).unwrap();
        assert!(ctx.contains("Auth middleware rule"));
        assert!(!ctx.contains("Personal oauth"));
    }
}
