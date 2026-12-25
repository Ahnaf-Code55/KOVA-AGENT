use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;

const SCHEMA_SQL: &str = "
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 5000;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS command_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                workspace_id TEXT NOT NULL DEFAULT 'company',
                agent_id TEXT NOT NULL,
                text TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_history_agent ON command_history(workspace_id, agent_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS team_members (
                workspace_id TEXT NOT NULL DEFAULT 'company',
                id TEXT NOT NULL,
                display_name TEXT NOT NULL,
                control_level TEXT NOT NULL DEFAULT 'task-requests',
                pinned_at INTEGER NOT NULL,
                PRIMARY KEY (workspace_id, id)
            );

            CREATE TABLE IF NOT EXISTS ai_team_agents (
                workspace_id TEXT NOT NULL,
                id TEXT NOT NULL,
                name TEXT NOT NULL,
                role TEXT NOT NULL,
                kind TEXT NOT NULL,
                department TEXT NOT NULL,
                icon TEXT NOT NULL,
                provider TEXT NOT NULL,
                device TEXT NOT NULL,
                online INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL,
                permissions TEXT NOT NULL,
                budget TEXT NOT NULL,
                approvals TEXT NOT NULL,
                action_label TEXT NOT NULL,
                memory_json TEXT NOT NULL DEFAULT '[]',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (workspace_id, id)
            );
            CREATE INDEX IF NOT EXISTS idx_ai_team_agents_workspace
                ON ai_team_agents(workspace_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS team_activity (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                workspace_id TEXT NOT NULL,
                action TEXT NOT NULL,
                actor TEXT NOT NULL,
                subject_id TEXT NOT NULL,
                summary TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_team_activity_workspace
                ON team_activity(workspace_id, created_at DESC, id DESC);
            ";

const TEAM_MEMBER_MAX_PER_WORKSPACE: i64 = 128;
const TEAM_CONTROL_LEVELS: &[&str] = &["observer", "task-requests", "manage-members"];
const TEAM_ACTIVITY_MAX_LIMIT: i64 = 200;
const TEAM_ACTIVITY_RETENTION: i64 = 500;

const AI_TEAM_MAX_AGENTS: i64 = 128;
const AI_TEAM_MAX_MEMORY_ITEMS: usize = 50;
const AI_TEAM_MAX_MEMORY_JSON_BYTES: usize = 64 * 1024;
const AI_AGENT_KINDS: &[&str] = &["orchestrator", "manager", "assistant", "employee"];
const AI_AGENT_STATUSES: &[&str] = &["Ready", "In queue", "Working"];
const AI_AGENT_PERMISSIONS: &[&str] = &[
    "Read-only",
    "Draft only",
    "Edit with approval",
    "Local drafts only",
];
const AI_AGENT_BUDGETS: &[&str] = &["$1.00", "$2.00", "$5.00"];
const AI_AGENT_APPROVALS: &[&str] = &["Required", "Ask first", "Not required"];
const AI_AGENT_ICONS: &[&str] = &[
    "brand",
    "home",
    "layers",
    "sparkle",
    "check-square",
    "calendar",
    "search",
    "bell",
    "code",
    "cube",
    "leaf",
    "gear",
    "user",
    "users",
    "chevron-down",
    "ellipsis",
    "board",
    "list",
    "plus",
    "check-circle",
    "check",
    "message",
    "activity",
    "database",
    "paperclip",
    "send",
    "play",
    "external",
    "shield",
    "laptop",
    "wallet",
    "pencil",
    "file-text",
    "flask",
    "thumb",
    "close",
    "branch",
    "folder",
    "flag",
    "trash",
];

pub struct DbState {
    conn: Mutex<Connection>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandHistoryRow {
    pub id: i64,
    pub workspace_id: String,
    pub agent_id: String,
    pub text: String,
    pub created_at: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TeamMemberRow {
    pub workspace_id: String,
    pub id: String,
    pub display_name: String,
    pub control_level: String,
    pub pinned_at: i64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TeamActivityRow {
    pub id: i64,
    pub workspace_id: String,
    pub action: String,
    pub actor: String,
    pub subject_id: String,
    pub summary: String,
    pub created_at: i64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TeamPresenceEntry {
    pub workspace_id: String,
    pub member_id: String,
    pub kind: String,
    pub state: String,
    pub source: String,
    pub observed_at_ms: Option<i64>,
}

fn valid_workspace_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// Add `workspace_id` to pre-existing (legacy) history/team tables.
/// Legacy rows are attributed to the default `company` workspace; fresh
/// installs already get the column from `SCHEMA_SQL`, so this is idempotent.
fn migrate_workspace_columns(conn: &Connection) -> Result<(), String> {
    for table in ["command_history", "team_members"] {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .map_err(|e| format!("prepare failed: {e}"))?;
        let columns = stmt
            .query_map([], |r| r.get::<_, String>(1))
            .map_err(|e| format!("query failed: {e}"))?;
        let mut has_workspace_id = false;
        for col in columns {
            if col.map_err(|e| format!("row error: {e}"))?.as_str() == "workspace_id" {
                has_workspace_id = true;
            }
        }
        drop(stmt);
        if !has_workspace_id {
            conn.execute(
                &format!(
                    "ALTER TABLE {table} ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'company'"
                ),
                [],
            )
            .map_err(|e| format!("migrate {table} failed: {e}"))?;
        }
    }
    Ok(())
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
        let _ = conn.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;",
        );
        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| format!("sqlite schema failed: {e}"))?;
        migrate_workspace_columns(&conn)?;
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

fn add_history(
    conn: &Connection,
    workspace_id: &str,
    agent_id: &str,
    text: &str,
    created_at: i64,
) -> Result<CommandHistoryRow, String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    conn.execute(
        "INSERT INTO command_history (workspace_id, agent_id, text, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![workspace_id, agent_id, text, created_at],
    )
    .map_err(|e| format!("history_add failed: {e}"))?;
    Ok(CommandHistoryRow {
        id: conn.last_insert_rowid(),
        workspace_id: workspace_id.to_string(),
        agent_id: agent_id.to_string(),
        text: text.to_string(),
        created_at,
    })
}

#[tauri::command]
pub fn history_add(
    db: State<'_, DbState>,
    workspace_id: String,
    agent_id: String,
    text: String,
) -> Result<CommandHistoryRow, String> {
    let conn = db.conn.lock().map_err(|_| "db lock poisoned")?;
    add_history(&conn, &workspace_id, &agent_id, &text, now_ms())
}

fn list_history(
    conn: &Connection,
    workspace_id: &str,
    agent_id: Option<&str>,
    limit: i64,
) -> Result<Vec<CommandHistoryRow>, String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let lim = limit.clamp(1, 1000);
    let mut stmt = if agent_id.filter(|s| !s.trim().is_empty()).is_some() {
        conn.prepare(
            "SELECT id, workspace_id, agent_id, text, created_at FROM command_history WHERE workspace_id = ?1 AND agent_id = ?2 ORDER BY created_at DESC LIMIT ?3",
        )
        .map_err(|e| format!("prepare failed: {e}"))?
    } else {
        conn.prepare(
            "SELECT id, workspace_id, agent_id, text, created_at FROM command_history WHERE workspace_id = ?1 ORDER BY created_at DESC LIMIT ?2",
        )
        .map_err(|e| format!("prepare failed: {e}"))?
    };
    let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<CommandHistoryRow> {
        Ok(CommandHistoryRow {
            id: r.get(0)?,
            workspace_id: r.get(1)?,
            agent_id: r.get(2)?,
            text: r.get(3)?,
            created_at: r.get(4)?,
        })
    };
    let mut rows = Vec::new();
    if let Some(aid) = agent_id.filter(|s| !s.trim().is_empty()) {
        let iter = stmt
            .query_map(params![workspace_id, aid, lim], map_row)
            .map_err(|e| format!("query failed: {e}"))?;
        for r in iter {
            rows.push(r.map_err(|e| format!("row error: {e}"))?);
        }
    } else {
        let iter = stmt
            .query_map(params![workspace_id, lim], map_row)
            .map_err(|e| format!("query failed: {e}"))?;
        for r in iter {
            rows.push(r.map_err(|e| format!("row error: {e}"))?);
        }
    }
    Ok(rows)
}

#[tauri::command]
pub fn history_list(
    db: State<'_, DbState>,
    workspace_id: String,
    agent_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<CommandHistoryRow>, String> {
    let conn = db.conn.lock().map_err(|_| "db lock poisoned")?;
    list_history(
        &conn,
        &workspace_id,
        agent_id.as_deref(),
        limit.unwrap_or(100),
    )
}

fn list_team_members(
    conn: &Connection,
    workspace_id: &str,
) -> Result<Vec<TeamMemberRow>, String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let mut stmt = conn
        .prepare(
            "SELECT workspace_id, id, display_name, control_level, pinned_at FROM team_members WHERE workspace_id = ?1 ORDER BY pinned_at DESC",
        )
        .map_err(|e| format!("prepare failed: {e}"))?;
    let iter = stmt
        .query_map(params![workspace_id], |r| {
            Ok(TeamMemberRow {
                workspace_id: r.get(0)?,
                id: r.get(1)?,
                display_name: r.get(2)?,
                control_level: r.get(3)?,
                pinned_at: r.get(4)?,
            })
        })
        .map_err(|e| format!("query failed: {e}"))?;
    let mut out = Vec::new();
    for r in iter {
        out.push(r.map_err(|e| format!("row error: {e}"))?);
    }
    Ok(out)
}

#[tauri::command]
pub fn team_list_members(
    db: State<'_, DbState>,
    workspace_id: String,
) -> Result<Vec<TeamMemberRow>, String> {
    let conn = db.conn.lock().map_err(|_| "db lock poisoned")?;
    list_team_members(&conn, &workspace_id)
}

fn clean_team_text(
    field: &str,
    value: &str,
    min_chars: usize,
    max_chars: usize,
) -> Result<String, String> {
    let trimmed = value.trim();
    let count = trimmed.chars().count();
    if count < min_chars || count > max_chars {
        return Err(format!("{field} must be {min_chars}-{max_chars} characters"));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(format!("{field} must not contain control characters"));
    }
    Ok(trimmed.to_string())
}

fn normalize_control_level(raw: Option<&str>) -> Result<&'static str, String> {
    let candidate = raw.unwrap_or("task-requests").trim();
    TEAM_CONTROL_LEVELS
        .iter()
        .copied()
        .find(|level| *level == candidate)
        .ok_or_else(|| "unsupported control_level".to_string())
}

fn normalize_actor(raw: Option<&str>) -> Result<String, String> {
    match raw {
        Some(s) if !s.trim().is_empty() => clean_team_text("actor", s, 1, 64),
        _ => Ok("local-owner".to_string()),
    }
}

fn insert_team_activity(
    conn: &Connection,
    workspace_id: &str,
    action: &str,
    actor: &str,
    subject_id: &str,
    summary: &str,
    created_at: i64,
) -> Result<TeamActivityRow, String> {
    conn.execute(
        "INSERT INTO team_activity (workspace_id, action, actor, subject_id, summary, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![workspace_id, action, actor, subject_id, summary, created_at],
    )
    .map_err(|e| format!("team_activity insert failed: {e}"))?;
    let id = conn.last_insert_rowid();
    conn.execute(
        "DELETE FROM team_activity
         WHERE workspace_id = ?1 AND id NOT IN (
             SELECT id FROM team_activity
             WHERE workspace_id = ?1
             ORDER BY created_at DESC, id DESC
             LIMIT ?2
         )",
        params![workspace_id, TEAM_ACTIVITY_RETENTION],
    )
    .map_err(|e| format!("team_activity prune failed: {e}"))?;
    Ok(TeamActivityRow {
        id,
        workspace_id: workspace_id.to_string(),
        action: action.to_string(),
        actor: actor.to_string(),
        subject_id: subject_id.to_string(),
        summary: summary.to_string(),
        created_at,
    })
}

fn add_team_member(
    conn: &Connection,
    workspace_id: &str,
    id: &str,
    display_name: &str,
    control_level: Option<&str>,
    actor: Option<&str>,
    created_at: i64,
) -> Result<(TeamMemberRow, TeamActivityRow), String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    if !valid_ai_team_id(id) {
        return Err("invalid member id".to_string());
    }
    let clean_name = clean_team_text("display_name", display_name, 1, 80)?;
    let level = normalize_control_level(control_level)?;
    let clean_actor = normalize_actor(actor)?;

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("begin tx failed: {e}"))?;
    let existing_pinned_at: Option<i64> = tx
        .query_row(
            "SELECT pinned_at FROM team_members WHERE workspace_id = ?1 AND id = ?2",
            params![workspace_id, id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("team member lookup failed: {e}"))?;

    let (pinned_at, action, summary) = if let Some(prev) = existing_pinned_at {
        tx.execute(
            "UPDATE team_members
             SET display_name = ?3, control_level = ?4
             WHERE workspace_id = ?1 AND id = ?2",
            params![workspace_id, id, clean_name, level],
        )
        .map_err(|e| format!("team_member update failed: {e}"))?;
        (
            prev,
            "member_updated",
            format!("Updated {clean_name} ({level})"),
        )
    } else {
        let count: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM team_members WHERE workspace_id = ?1",
                params![workspace_id],
                |r| r.get(0),
            )
            .map_err(|e| format!("team member count failed: {e}"))?;
        if count >= TEAM_MEMBER_MAX_PER_WORKSPACE {
            return Err("workspace team member limit reached (128)".to_string());
        }
        tx.execute(
            "INSERT INTO team_members (workspace_id, id, display_name, control_level, pinned_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![workspace_id, id, clean_name, level, created_at],
        )
        .map_err(|e| format!("team_member insert failed: {e}"))?;
        (
            created_at,
            "member_added",
            format!("Added {clean_name} ({level})"),
        )
    };

    let activity = insert_team_activity(
        &tx,
        workspace_id,
        action,
        &clean_actor,
        id,
        &summary,
        created_at,
    )?;
    tx.commit().map_err(|e| format!("commit tx failed: {e}"))?;

    Ok((
        TeamMemberRow {
            workspace_id: workspace_id.to_string(),
            id: id.to_string(),
            display_name: clean_name,
            control_level: level.to_string(),
            pinned_at,
        },
        activity,
    ))
}

fn remove_team_member(
    conn: &Connection,
    workspace_id: &str,
    id: &str,
    actor: Option<&str>,
    created_at: i64,
) -> Result<TeamActivityRow, String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    if !valid_ai_team_id(id) {
        return Err("invalid member id".to_string());
    }
    let clean_actor = normalize_actor(actor)?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("begin tx failed: {e}"))?;
    let display_name: Option<String> = tx
        .query_row(
            "SELECT display_name FROM team_members WHERE workspace_id = ?1 AND id = ?2",
            params![workspace_id, id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("team member lookup failed: {e}"))?;
    let Some(name) = display_name else {
        return Err(format!("team member not found in workspace: {id}"));
    };
    tx.execute(
        "DELETE FROM team_members WHERE workspace_id = ?1 AND id = ?2",
        params![workspace_id, id],
    )
    .map_err(|e| format!("team_member delete failed: {e}"))?;
    let summary = format!("Removed {name}");
    let activity = insert_team_activity(
        &tx,
        workspace_id,
        "member_removed",
        &clean_actor,
        id,
        &summary,
        created_at,
    )?;
    tx.commit().map_err(|e| format!("commit tx failed: {e}"))?;
    Ok(activity)
}

fn list_team_activity(
    conn: &Connection,
    workspace_id: &str,
    limit: i64,
) -> Result<Vec<TeamActivityRow>, String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let lim = limit.clamp(1, TEAM_ACTIVITY_MAX_LIMIT);
    let mut stmt = conn
        .prepare(
            "SELECT id, workspace_id, action, actor, subject_id, summary, created_at
             FROM team_activity
             WHERE workspace_id = ?1
             ORDER BY created_at DESC, id DESC
             LIMIT ?2",
        )
        .map_err(|e| format!("prepare failed: {e}"))?;
    let rows = stmt
        .query_map(params![workspace_id, lim], |r| {
            Ok(TeamActivityRow {
                id: r.get(0)?,
                workspace_id: r.get(1)?,
                action: r.get(2)?,
                actor: r.get(3)?,
                subject_id: r.get(4)?,
                summary: r.get(5)?,
                created_at: r.get(6)?,
            })
        })
        .map_err(|e| format!("query failed: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("row error: {e}"))
}

fn list_team_presence(
    conn: &Connection,
    workspace_id: &str,
) -> Result<Vec<TeamPresenceEntry>, String> {
    if !valid_workspace_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let members = list_team_members(conn, workspace_id)?;
    let agents = list_ai_agents(conn, workspace_id)?;
    let mut out = Vec::with_capacity(members.len() + agents.len());
    // No live peer heartbeat store exists yet for human members or AI agents;
    // ai_team_agents.online is a static display label, not runtime presence.
    for m in members {
        out.push(TeamPresenceEntry {
            workspace_id: m.workspace_id,
            member_id: m.id,
            kind: "person".to_string(),
            state: "unknown".to_string(),
            source: "no_heartbeat_source".to_string(),
            observed_at_ms: None,
        });
    }
    for a in agents {
        out.push(TeamPresenceEntry {
            workspace_id: a.workspace_id,
            member_id: a.id,
            kind: "agent".to_string(),
            state: "unknown".to_string(),
            source: "config_flag_only".to_string(),
            observed_at_ms: None,
        });
    }
    Ok(out)
}

#[tauri::command]
pub fn team_member_add(
    db: State<'_, DbState>,
    workspace_id: String,
    id: String,
    display_name: String,
    control_level: Option<String>,
    actor: Option<String>,
) -> Result<TeamMemberRow, String> {
    let (member, activity) = {
        let conn = db.conn.lock().map_err(|_| "db lock poisoned")?;
        add_team_member(
            &conn,
            &workspace_id,
            &id,
            &display_name,
            control_level.as_deref(),
            actor.as_deref(),
            now_ms(),
        )?
    };
    crate::audit::record_event(
        "team",
        &activity.action,
        &activity.actor,
        serde_json::json!({
            "workspaceId": activity.workspace_id,
            "memberId": activity.subject_id,
            "controlLevel": member.control_level,
        }),
    );
    Ok(member)
}

#[tauri::command]
pub fn team_member_remove(
    db: State<'_, DbState>,
    workspace_id: String,
    id: String,
    actor: Option<String>,
) -> Result<TeamActivityRow, String> {
    let activity = {
        let conn = db.conn.lock().map_err(|_| "db lock poisoned")?;
        remove_team_member(&conn, &workspace_id, &id, actor.as_deref(), now_ms())?
    };
    crate::audit::record_event(
        "team",
        &activity.action,
        &activity.actor,
        serde_json::json!({
            "workspaceId": activity.workspace_id,
            "memberId": activity.subject_id,
        }),
    );
    Ok(activity)
}

#[tauri::command]
pub fn team_activity_list(
    db: State<'_, DbState>,
    workspace_id: String,
    limit: Option<i64>,
) -> Result<Vec<TeamActivityRow>, String> {
    let conn = db.conn.lock().map_err(|_| "db lock poisoned")?;
    list_team_activity(&conn, &workspace_id, limit.unwrap_or(50))
}

#[tauri::command]
pub fn team_presence_list(
    db: State<'_, DbState>,
    workspace_id: String,
) -> Result<Vec<TeamPresenceEntry>, String> {
    let conn = db.conn.lock().map_err(|_| "db lock poisoned")?;
    list_team_presence(&conn, &workspace_id)
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiTeamMemoryItem {
    pub id: String,
    pub label: String,
    pub value: String,
}

fn default_agent_online() -> bool {
    true
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AiTeamAgentInput {
    pub id: String,
    pub name: String,
    pub role: String,
    pub kind: String,
    pub department: String,
    pub icon: String,
    pub provider: String,
    pub device: String,
    #[serde(default = "default_agent_online")]
    pub online: bool,
    pub status: String,
    pub permissions: String,
    pub budget: String,
    pub approvals: String,
    pub action_label: String,
    #[serde(default)]
    pub memory: Vec<AiTeamMemoryItem>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AiTeamAgentRow {
    pub workspace_id: String,
    pub id: String,
    pub name: String,
    pub role: String,
    pub kind: String,
    pub department: String,
    pub icon: String,
    pub provider: String,
    pub device: String,
    pub online: bool,
    pub status: String,
    pub permissions: String,
    pub budget: String,
    pub approvals: String,
    pub action_label: String,
    pub memory: Vec<AiTeamMemoryItem>,
    pub created_at: i64,
    pub updated_at: i64,
}

struct NormalizedAiAgent {
    id: String,
    name: String,
    role: String,
    kind: String,
    department: String,
    icon: String,
    provider: String,
    device: String,
    online: bool,
    status: String,
    permissions: String,
    budget: String,
    approvals: String,
    action_label: String,
    memory: Vec<AiTeamMemoryItem>,
    memory_json: String,
}

fn valid_ai_team_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 96
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'@'))
}

fn clean_text(field: &str, value: &str, min_chars: usize, max_chars: usize) -> Result<String, String> {
    let trimmed = value.trim();
    let count = trimmed.chars().count();
    if count < min_chars || count > max_chars {
        return Err(format!("{field} must be {min_chars}-{max_chars} characters"));
    }
    Ok(trimmed.to_string())
}

fn normalize_ai_agent(
    workspace_id: &str,
    input: AiTeamAgentInput,
) -> Result<NormalizedAiAgent, String> {
    if !valid_ai_team_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    if !valid_ai_team_id(&input.id) {
        return Err("invalid agent id".to_string());
    }
    let name = clean_text("agent name", &input.name, 1, 80)?;
    let role = clean_text("agent role", &input.role, 1, 120)?;
    let department = clean_text("department", &input.department, 1, 64)?;
    let provider = clean_text("provider", &input.provider, 1, 64)?;
    let device = clean_text("device", &input.device, 1, 120)?;
    let action_label = clean_text("action label", &input.action_label, 1, 80)?;
    if !AI_AGENT_KINDS.contains(&input.kind.as_str()) {
        return Err("unsupported agent kind".to_string());
    }
    if !AI_AGENT_ICONS.contains(&input.icon.as_str()) {
        return Err("unsupported agent icon".to_string());
    }
    if !AI_AGENT_STATUSES.contains(&input.status.as_str()) {
        return Err("unsupported agent status".to_string());
    }
    if !AI_AGENT_PERMISSIONS.contains(&input.permissions.as_str()) {
        return Err("unsupported agent permissions".to_string());
    }
    if !AI_AGENT_BUDGETS.contains(&input.budget.as_str()) {
        return Err("unsupported agent budget".to_string());
    }
    if !AI_AGENT_APPROVALS.contains(&input.approvals.as_str()) {
        return Err("unsupported agent approvals".to_string());
    }
    if input.memory.len() > AI_TEAM_MAX_MEMORY_ITEMS {
        return Err(format!(
            "agent memory must contain {AI_TEAM_MAX_MEMORY_ITEMS} items or fewer"
        ));
    }
    let mut memory = Vec::with_capacity(input.memory.len());
    let mut seen_ids = std::collections::HashSet::new();
    for item in input.memory {
        if !valid_ai_team_id(&item.id) {
            return Err("invalid agent memory id".to_string());
        }
        if !seen_ids.insert(item.id.clone()) {
            return Err("duplicate agent memory id".to_string());
        }
        memory.push(AiTeamMemoryItem {
            id: item.id,
            label: clean_text("memory label", &item.label, 1, 80)?,
            value: clean_text("memory value", &item.value, 1, 1000)?,
        });
    }
    let memory_json = serde_json::to_string(&memory)
        .map_err(|e| format!("serialize agent memory failed: {e}"))?;
    if memory_json.len() > AI_TEAM_MAX_MEMORY_JSON_BYTES {
        return Err(format!(
            "agent memory exceeds {AI_TEAM_MAX_MEMORY_JSON_BYTES} bytes"
        ));
    }
    Ok(NormalizedAiAgent {
        id: input.id,
        name,
        role,
        kind: input.kind,
        department,
        icon: input.icon,
        provider,
        device,
        online: input.online,
        status: input.status,
        permissions: input.permissions,
        budget: input.budget,
        approvals: input.approvals,
        action_label,
        memory,
        memory_json,
    })
}

fn agent_row_from_sql(row: &rusqlite::Row<'_>) -> rusqlite::Result<AiTeamAgentRow> {
    let memory_json: String = row.get(15)?;
    let memory = serde_json::from_str(&memory_json).unwrap_or_default();
    Ok(AiTeamAgentRow {
        workspace_id: row.get(0)?,
        id: row.get(1)?,
        name: row.get(2)?,
        role: row.get(3)?,
        kind: row.get(4)?,
        department: row.get(5)?,
        icon: row.get(6)?,
        provider: row.get(7)?,
        device: row.get(8)?,
        online: row.get::<_, i64>(9)? != 0,
        status: row.get(10)?,
        permissions: row.get(11)?,
        budget: row.get(12)?,
        approvals: row.get(13)?,
        action_label: row.get(14)?,
        memory,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

fn list_ai_agents(conn: &Connection, workspace_id: &str) -> Result<Vec<AiTeamAgentRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT workspace_id, id, name, role, kind, department, icon, provider, device,
                    online, status, permissions, budget, approvals, action_label, memory_json,
                    created_at, updated_at
             FROM ai_team_agents
             WHERE workspace_id = ?1
             ORDER BY updated_at DESC, name ASC, id ASC",
        )
        .map_err(|e| format!("prepare failed: {e}"))?;
    let iter = stmt
        .query_map(params![workspace_id], agent_row_from_sql)
        .map_err(|e| format!("query failed: {e}"))?;
    let mut out = Vec::new();
    for row in iter {
        out.push(row.map_err(|e| format!("row error: {e}"))?);
    }
    Ok(out)
}

fn upsert_ai_agent(
    conn: &Connection,
    workspace_id: &str,
    input: AiTeamAgentInput,
) -> Result<AiTeamAgentRow, String> {
    if !valid_ai_team_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let agent = normalize_ai_agent(workspace_id, input)?;
    let ts = now_ms();
    let existing_created: Option<i64> = conn
        .query_row(
            "SELECT created_at FROM ai_team_agents WHERE workspace_id = ?1 AND id = ?2",
            params![workspace_id, agent.id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("lookup failed: {e}"))?;
    let created_at = match existing_created {
        Some(value) => value,
        None => {
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM ai_team_agents WHERE workspace_id = ?1",
                    params![workspace_id],
                    |row| row.get(0),
                )
                .map_err(|e| format!("count failed: {e}"))?;
            if count >= AI_TEAM_MAX_AGENTS {
                return Err(format!(
                    "AI team agent limit reached ({AI_TEAM_MAX_AGENTS})"
                ));
            }
            ts
        }
    };
    conn.execute(
        "INSERT INTO ai_team_agents (
            workspace_id, id, name, role, kind, department, icon, provider, device,
            online, status, permissions, budget, approvals, action_label, memory_json,
            created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
         ON CONFLICT(workspace_id, id) DO UPDATE SET
            name = excluded.name,
            role = excluded.role,
            kind = excluded.kind,
            department = excluded.department,
            icon = excluded.icon,
            provider = excluded.provider,
            device = excluded.device,
            online = excluded.online,
            status = excluded.status,
            permissions = excluded.permissions,
            budget = excluded.budget,
            approvals = excluded.approvals,
            action_label = excluded.action_label,
            memory_json = excluded.memory_json,
            updated_at = excluded.updated_at",
        params![
            workspace_id,
            agent.id,
            agent.name,
            agent.role,
            agent.kind,
            agent.department,
            agent.icon,
            agent.provider,
            agent.device,
            agent.online,
            agent.status,
            agent.permissions,
            agent.budget,
            agent.approvals,
            agent.action_label,
            agent.memory_json,
            created_at,
            ts
        ],
    )
    .map_err(|e| format!("ai_team_upsert failed: {e}"))?;
    Ok(AiTeamAgentRow {
        workspace_id: workspace_id.to_string(),
        id: agent.id,
        name: agent.name,
        role: agent.role,
        kind: agent.kind,
        department: agent.department,
        icon: agent.icon,
        provider: agent.provider,
        device: agent.device,
        online: agent.online,
        status: agent.status,
        permissions: agent.permissions,
        budget: agent.budget,
        approvals: agent.approvals,
        action_label: agent.action_label,
        memory: agent.memory,
        created_at,
        updated_at: ts,
    })
}

#[tauri::command]
pub fn ai_team_list(
    db: State<'_, DbState>,
    workspace_id: String,
) -> Result<Vec<AiTeamAgentRow>, String> {
    if !valid_ai_team_id(&workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let conn = db.conn.lock().map_err(|_| "db lock poisoned")?;
    list_ai_agents(&conn, &workspace_id)
}

#[tauri::command]
pub fn ai_team_upsert(
    db: State<'_, DbState>,
    workspace_id: String,
    agent: AiTeamAgentInput,
) -> Result<AiTeamAgentRow, String> {
    let conn = db.conn.lock().map_err(|_| "db lock poisoned")?;
    upsert_ai_agent(&conn, &workspace_id, agent)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_agent() -> AiTeamAgentInput {
        AiTeamAgentInput {
            id: "atlas".to_string(),
            name: "Atlas".to_string(),
            role: "Engineering orchestrator".to_string(),
            kind: "orchestrator".to_string(),
            department: "Engineering".to_string(),
            icon: "brand".to_string(),
            provider: "Codex".to_string(),
            device: "Workstation".to_string(),
            online: true,
            status: "Ready".to_string(),
            permissions: "Read-only".to_string(),
            budget: "$2.00".to_string(),
            approvals: "Required".to_string(),
            action_label: "Review assigned tasks".to_string(),
            memory: vec![AiTeamMemoryItem {
                id: "atlas-mem1".to_string(),
                label: "Scope".to_string(),
                value: "Release review".to_string(),
            }],
        }
    }

    #[test]
    fn history_and_team_members_are_workspace_isolated() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        conn.execute_batch(SCHEMA_SQL).expect("schema");
        migrate_workspace_columns(&conn).expect("migrate is idempotent");

        add_history(&conn, "company", "atlas", "company-only history", 100)
            .expect("add company history");
        add_history(&conn, "personal", "atlas", "personal-only history", 200)
            .expect("add personal history");

        let company = list_history(&conn, "company", None, 100).expect("list company");
        assert_eq!(company.len(), 1);
        assert_eq!(company[0].workspace_id, "company");
        assert_eq!(company[0].text, "company-only history");
        let personal = list_history(&conn, "personal", Some("atlas"), 100).expect("list personal");
        assert_eq!(personal.len(), 1);
        assert_eq!(personal[0].text, "personal-only history");
        assert!(list_history(&conn, "../escape", None, 100).is_err());
        assert!(add_history(&conn, "", "atlas", "x", 300).is_err());

        for (ws, name) in [("company", "Company Member"), ("personal", "Personal Member")] {
            conn.execute(
                "INSERT INTO team_members (workspace_id, id, display_name, control_level, pinned_at) VALUES (?1, 'same-id', ?2, 'task-requests', 1)",
                params![ws, name],
            )
            .expect("insert team member");
        }
        let company_members = list_team_members(&conn, "company").expect("list company members");
        assert_eq!(company_members.len(), 1);
        assert_eq!(company_members[0].display_name, "Company Member");
        let personal_members = list_team_members(&conn, "personal").expect("list personal members");
        assert_eq!(personal_members.len(), 1);
        assert_eq!(personal_members[0].display_name, "Personal Member");
        assert!(list_team_members(&conn, "a/b").is_err());
    }

    #[test]
    fn workspace_migration_defaults_legacy_rows_to_company() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        conn.execute_batch(
            "CREATE TABLE command_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                agent_id TEXT NOT NULL,
                text TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE team_members (
                id TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                control_level TEXT NOT NULL DEFAULT 'task-requests',
                pinned_at INTEGER NOT NULL
            );",
        )
        .expect("legacy schema");
        conn.execute(
            "INSERT INTO command_history (agent_id, text, created_at) VALUES ('atlas', 'legacy entry', 1)",
            [],
        )
        .expect("insert legacy history");

        migrate_workspace_columns(&conn).expect("migrate legacy schema");
        migrate_workspace_columns(&conn).expect("migrate is idempotent");

        let company = list_history(&conn, "company", None, 100).expect("list migrated");
        assert_eq!(company.len(), 1);
        assert_eq!(company[0].workspace_id, "company");
        assert!(list_history(&conn, "personal", None, 100)
            .expect("list personal after migration")
            .is_empty());
    }

    #[test]
    fn ai_team_ids_block_traversal() {
        assert!(valid_ai_team_id("company"));
        assert!(valid_ai_team_id("eng-atlas_1"));
        assert!(!valid_ai_team_id(""));
        assert!(!valid_ai_team_id("../escape"));
        assert!(!valid_ai_team_id("a/b"));
        assert!(!valid_ai_team_id(&"x".repeat(97)));
    }

    #[test]
    fn ai_team_upsert_validates_isolates_and_preserves_created_at() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        conn.execute_batch(SCHEMA_SQL).expect("schema");

        let saved = upsert_ai_agent(&conn, "company", sample_agent()).expect("upsert");
        assert_eq!(saved.workspace_id, "company");
        assert_eq!(saved.id, "atlas");
        assert_eq!(saved.memory.len(), 1);
        assert!(list_ai_agents(&conn, "personal").expect("list personal").is_empty());

        let mut edited = sample_agent();
        edited.name = "Atlas Two".to_string();
        edited.budget = "$5.00".to_string();
        edited.memory.clear();
        let updated = upsert_ai_agent(&conn, "company", edited).expect("update");
        assert_eq!(updated.name, "Atlas Two");
        assert_eq!(updated.budget, "$5.00");
        assert!(updated.memory.is_empty());
        assert_eq!(updated.created_at, saved.created_at);
        assert_eq!(list_ai_agents(&conn, "company").expect("list company").len(), 1);

        let mut invalid = sample_agent();
        invalid.kind = "robot".to_string();
        assert!(upsert_ai_agent(&conn, "company", invalid).is_err());

        let mut traversal = sample_agent();
        traversal.id = "../escape".to_string();
        assert!(upsert_ai_agent(&conn, "company", traversal).is_err());
    }

    #[test]
    fn team_member_add_remove_and_activity_are_workspace_isolated() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        conn.execute_batch(SCHEMA_SQL).expect("schema");

        let (c1, a1) = add_team_member(
            &conn,
            "company",
            "rahat",
            "Rahat",
            Some("task-requests"),
            Some("ahnaf"),
            100,
        )
        .expect("add company member");
        assert_eq!(c1.workspace_id, "company");
        assert_eq!(c1.pinned_at, 100);
        assert_eq!(a1.action, "member_added");

        let (p1, _) = add_team_member(
            &conn,
            "personal",
            "rahat",
            "Rahat Personal",
            None,
            None,
            110,
        )
        .expect("add personal member with same id");
        assert_eq!(p1.control_level, "task-requests");

        // Update keeps original pinned_at and logs member_updated in company only.
        let (c1_upd, a2) = add_team_member(
            &conn,
            "company",
            "rahat",
            "Rahat Lead",
            Some("manage-members"),
            Some("ahnaf"),
            200,
        )
        .expect("update company member");
        assert_eq!(c1_upd.pinned_at, 100);
        assert_eq!(c1_upd.control_level, "manage-members");
        assert_eq!(a2.action, "member_updated");

        // Cross-workspace removal fails explicitly when member exists only elsewhere.
        add_team_member(&conn, "personal", "solo", "Solo", None, None, 210)
            .expect("add personal-only member");
        assert_eq!(
            remove_team_member(&conn, "company", "solo", Some("ahnaf"), 220).unwrap_err(),
            "team member not found in workspace: solo"
        );

        let a3 = remove_team_member(&conn, "company", "rahat", Some("ahnaf"), 300)
            .expect("remove company member");
        assert_eq!(a3.action, "member_removed");
        assert!(list_team_members(&conn, "company").unwrap().is_empty());
        assert_eq!(list_team_members(&conn, "personal").unwrap().len(), 2);

        let company_act = list_team_activity(&conn, "company", 50).unwrap();
        assert_eq!(
            company_act.iter().map(|r| r.action.as_str()).collect::<Vec<_>>(),
            vec!["member_removed", "member_updated", "member_added"]
        );
        let personal_act = list_team_activity(&conn, "personal", 50).unwrap();
        assert_eq!(personal_act.len(), 2);
        assert!(personal_act.iter().all(|r| r.workspace_id == "personal"));
    }

    #[test]
    fn team_member_validation_rejects_invalid_inputs_and_enforces_cap() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        conn.execute_batch(SCHEMA_SQL).expect("schema");

        assert!(add_team_member(&conn, "../bad", "u1", "User", None, None, 1).is_err());
        assert!(add_team_member(&conn, "company", "../bad", "User", None, None, 1).is_err());
        assert!(add_team_member(&conn, "company", "u1", "   ", None, None, 1).is_err());
        assert!(add_team_member(&conn, "company", "u1", "Bad\nName", None, None, 1).is_err());
        assert!(add_team_member(&conn, "company", "u1", "User", Some("superadmin"), None, 1).is_err());
        assert!(add_team_member(&conn, "company", "u1", "User", None, Some("bad\0actor"), 1).is_err());
        assert!(list_team_activity(&conn, "a/b", 10).is_err());
        assert!(list_team_presence(&conn, "a/b").is_err());

        for i in 0..TEAM_MEMBER_MAX_PER_WORKSPACE {
            add_team_member(
                &conn,
                "company",
                &format!("m-{i}"),
                &format!("Member {i}"),
                None,
                None,
                i + 1,
            )
            .expect("within cap");
        }
        assert_eq!(
            add_team_member(&conn, "company", "m-overflow", "Overflow", None, None, 999)
                .unwrap_err(),
            "workspace team member limit reached (128)"
        );
        // Existing member update still succeeds at capacity.
        assert!(add_team_member(&conn, "company", "m-0", "Member Zero", None, None, 1000).is_ok());
    }

    #[test]
    fn team_presence_reports_unknown_without_live_heartbeat_source() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        conn.execute_batch(SCHEMA_SQL).expect("schema");

        add_team_member(&conn, "company", "trahman", "TRahman", None, None, 10).unwrap();
        upsert_ai_agent(&conn, "company", sample_agent()).unwrap();
        add_team_member(&conn, "personal", "other", "Other", None, None, 20).unwrap();

        let presence = list_team_presence(&conn, "company").unwrap();
        assert_eq!(presence.len(), 2);
        let person = presence.iter().find(|p| p.member_id == "trahman").unwrap();
        assert_eq!(person.kind, "person");
        assert_eq!(person.state, "unknown");
        assert_eq!(person.source, "no_heartbeat_source");
        assert_eq!(person.observed_at_ms, None);

        let agent = presence.iter().find(|p| p.member_id == "atlas").unwrap();
        assert_eq!(agent.kind, "agent");
        assert_eq!(agent.state, "unknown");
        assert_eq!(agent.source, "config_flag_only");
        assert_eq!(agent.observed_at_ms, None);
    }
}
