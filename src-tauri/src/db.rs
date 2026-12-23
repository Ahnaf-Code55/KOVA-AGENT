use rusqlite::{params, Connection};
use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;

pub struct DbState {
    conn: Mutex<Connection>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandHistoryRow {
    pub id: i64,
    pub agent_id: String,
    pub text: String,
    pub created_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamMemberRow {
    pub id: String,
    pub display_name: String,
    pub control_level: String,
    pub pinned_at: i64,
}

fn db_path() -> Result<PathBuf, String> {
    let base = dirs::data_dir().ok_or_else(|| "Unable to locate data directory".to_string())?;
    let dir = base.join("kova-agent");
    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating data dir: {e}"))?;
    Ok(dir.join("kova-agent.db"))
}

impl DbState {
    pub fn init() -> Result<Self, String> {
        let path = db_path()?;
        let conn = Connection::open(path).map_err(|e| format!("sqlite open failed: {e}"))?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 5000;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS command_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                agent_id TEXT NOT NULL,
                text TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_history_agent ON command_history(agent_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS team_members (
                id TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                control_level TEXT NOT NULL DEFAULT 'task-requests',
                pinned_at INTEGER NOT NULL
            );
            ",
        )
        .map_err(|e| format!("sqlite schema failed: {e}"))?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }
}

fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[tauri::command]
pub fn history_add(
    db: State<'_, DbState>,
    agent_id: String,
    text: String,
) -> Result<CommandHistoryRow, String> {
    let created_at = now_ms();
    let conn = db.conn.lock().map_err(|_| "db lock poisoned")?;
    conn.execute(
        "INSERT INTO command_history (agent_id, text, created_at) VALUES (?1, ?2, ?3)",
        params![agent_id, text, created_at],
    )
    .map_err(|e| format!("history_add failed: {e}"))?;
    let id = conn.last_insert_rowid();
    Ok(CommandHistoryRow {
        id,
        agent_id,
        text,
        created_at,
    })
}

#[tauri::command]
pub fn history_list(
    db: State<'_, DbState>,
    agent_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<CommandHistoryRow>, String> {
    let lim = limit.unwrap_or(100).clamp(1, 1000);
    let conn = db.conn.lock().map_err(|_| "db lock poisoned")?;
    let mut rows = Vec::new();
    if let Some(aid) = agent_id {
        let mut stmt = conn
            .prepare("SELECT id, agent_id, text, created_at FROM command_history WHERE agent_id = ?1 ORDER BY created_at DESC LIMIT ?2")
            .map_err(|e| format!("prepare failed: {e}"))?;
        let iter = stmt
            .query_map(params![aid, lim], |r| {
                Ok(CommandHistoryRow {
                    id: r.get(0)?,
                    agent_id: r.get(1)?,
                    text: r.get(2)?,
                    created_at: r.get(3)?,
                })
            })
            .map_err(|e| format!("query failed: {e}"))?;
        for r in iter {
            rows.push(r.map_err(|e| format!("row error: {e}"))?);
        }
    } else {
        let mut stmt = conn
            .prepare("SELECT id, agent_id, text, created_at FROM command_history ORDER BY created_at DESC LIMIT ?1")
            .map_err(|e| format!("prepare failed: {e}"))?;
        let iter = stmt
            .query_map(params![lim], |r| {
                Ok(CommandHistoryRow {
                    id: r.get(0)?,
                    agent_id: r.get(1)?,
                    text: r.get(2)?,
                    created_at: r.get(3)?,
                })
            })
            .map_err(|e| format!("query failed: {e}"))?;
        for r in iter {
            rows.push(r.map_err(|e| format!("row error: {e}"))?);
        }
    }
    Ok(rows)
}

#[tauri::command]
pub fn team_list_members(db: State<'_, DbState>) -> Result<Vec<TeamMemberRow>, String> {
    let conn = db.conn.lock().map_err(|_| "db lock poisoned")?;
    let mut stmt = conn
        .prepare("SELECT id, display_name, control_level, pinned_at FROM team_members ORDER BY pinned_at DESC")
        .map_err(|e| format!("prepare failed: {e}"))?;
    let iter = stmt
        .query_map([], |r| {
            Ok(TeamMemberRow {
                id: r.get(0)?,
                display_name: r.get(1)?,
                control_level: r.get(2)?,
                pinned_at: r.get(3)?,
            })
        })
        .map_err(|e| format!("query failed: {e}"))?;
    let mut out = Vec::new();
    for r in iter {
        out.push(r.map_err(|e| format!("row error: {e}"))?);
    }
    Ok(out)
}
