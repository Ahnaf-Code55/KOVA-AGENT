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
            ";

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
        conn.execute_batch(SCHEMA_SQL)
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
}
