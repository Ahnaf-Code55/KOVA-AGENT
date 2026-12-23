use crate::util::now_epoch_ms_i64 as now_epoch_ms;
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::json;
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::State;

static USAGE_SEQ: AtomicU64 = AtomicU64::new(1);

pub struct UsageDbState {
    conn: Mutex<Connection>,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 96
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':' | b'/'))
}

fn init_schema(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA busy_timeout = 5000;

         CREATE TABLE IF NOT EXISTS usage_events (
           id                TEXT PRIMARY KEY,
           workspace_id      TEXT NOT NULL,
           agent_id          TEXT NOT NULL,
           model             TEXT NOT NULL,
           task_id           TEXT NOT NULL DEFAULT '',
           input_tokens      INTEGER NOT NULL,
           output_tokens     INTEGER NOT NULL,
           cache_read_tokens INTEGER NOT NULL DEFAULT 0,
           cost_usd          REAL NOT NULL DEFAULT 0.0,
           created_at        INTEGER NOT NULL
         );

         CREATE INDEX IF NOT EXISTS idx_usage_ws_time
           ON usage_events (workspace_id, created_at DESC);",
    )
}

impl UsageDbState {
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
        let db_path: PathBuf = dir.join("usage.db");
        let conn = Connection::open(db_path).map_err(|e| format!("usage db open failed: {e}"))?;
        init_schema(&conn).map_err(|e| format!("usage schema init failed: {e}"))?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UsageRecord {
    pub id: String,
    pub workspace_id: String,
    pub agent_id: String,
    pub model: String,
    pub task_id: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cost_usd: f64,
    pub created_at: i64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageBucket {
    pub key: String,
    pub turns: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cost_usd: f64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    pub workspace_id: String,
    pub turns: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub total_tokens: u64,
    pub cache_hit_pct: f32,
    pub total_cost_usd: f64,
    pub by_agent: Vec<UsageBucket>,
    pub by_model: Vec<UsageBucket>,
}

fn aggregate(workspace_id: String, rows: &[UsageRecord]) -> UsageSummary {
    let mut turns = 0u64;
    let mut input_tokens = 0u64;
    let mut output_tokens = 0u64;
    let mut cache_read_tokens = 0u64;
    let mut total_cost_usd = 0.0f64;

    let mut agents: BTreeMap<String, UsageBucket> = BTreeMap::new();
    let mut models: BTreeMap<String, UsageBucket> = BTreeMap::new();

    for r in rows {
        turns += 1;
        input_tokens += r.input_tokens;
        output_tokens += r.output_tokens;
        cache_read_tokens += r.cache_read_tokens;
        total_cost_usd += r.cost_usd;

        let a = agents.entry(r.agent_id.clone()).or_insert_with(|| UsageBucket {
            key: r.agent_id.clone(),
            ..Default::default()
        });
        a.turns += 1;
        a.input_tokens += r.input_tokens;
        a.output_tokens += r.output_tokens;
        a.cache_read_tokens += r.cache_read_tokens;
        a.cost_usd += r.cost_usd;

        let m = models.entry(r.model.clone()).or_insert_with(|| UsageBucket {
            key: r.model.clone(),
            ..Default::default()
        });
        m.turns += 1;
        m.input_tokens += r.input_tokens;
        m.output_tokens += r.output_tokens;
        m.cache_read_tokens += r.cache_read_tokens;
        m.cost_usd += r.cost_usd;
    }

    let total_input_all = input_tokens + cache_read_tokens;
    let cache_hit_pct = if total_input_all == 0 {
        0.0
    } else {
        (cache_read_tokens as f32 / total_input_all as f32) * 100.0
    };

    UsageSummary {
        workspace_id,
        turns,
        input_tokens,
        output_tokens,
        cache_read_tokens,
        total_tokens: input_tokens + output_tokens + cache_read_tokens,
        cache_hit_pct,
        total_cost_usd,
        by_agent: agents.into_values().collect(),
        by_model: models.into_values().collect(),
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn usage_record(
    state: State<'_, UsageDbState>,
    workspace_id: String,
    agent_id: String,
    model: String,
    task_id: Option<String>,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: Option<u64>,
    cost_usd: Option<f64>,
) -> Result<UsageRecord, String> {
    if !valid_id(&workspace_id) || !valid_id(&agent_id) {
        return Err("invalid workspace_id or agent_id".to_string());
    }
    let clean_model: String = model.trim().chars().take(96).collect();
    if clean_model.is_empty() {
        return Err("model is required".to_string());
    }
    let cost = cost_usd.unwrap_or(0.0).max(0.0);
    if !cost.is_finite() {
        return Err("invalid cost_usd".to_string());
    }
    let ts = now_epoch_ms();
    let seq = USAGE_SEQ.fetch_add(1, Ordering::Relaxed);
    let rec = UsageRecord {
        id: format!("use-{ts}-{seq}"),
        workspace_id,
        agent_id,
        model: clean_model,
        task_id: task_id.unwrap_or_default().chars().take(64).collect(),
        input_tokens,
        output_tokens,
        cache_read_tokens: cache_read_tokens.unwrap_or(0),
        cost_usd: cost,
        created_at: ts,
    };
    let conn = state.conn.lock().map_err(|_| "usage db lock poisoned")?;
    conn.execute(
        "INSERT INTO usage_events (id, workspace_id, agent_id, model, task_id, input_tokens, output_tokens, cache_read_tokens, cost_usd, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            rec.id,
            rec.workspace_id,
            rec.agent_id,
            rec.model,
            rec.task_id,
            rec.input_tokens as i64,
            rec.output_tokens as i64,
            rec.cache_read_tokens as i64,
            rec.cost_usd,
            rec.created_at
        ],
    )
    .map_err(|e| e.to_string())?;
    crate::audit::record_event(
        "usage",
        "turn_recorded",
        &rec.agent_id,
        json!({ "workspaceId": rec.workspace_id, "model": rec.model, "costUsd": rec.cost_usd }),
    );
    Ok(rec)
}

#[tauri::command]
pub fn usage_list(
    state: State<'_, UsageDbState>,
    workspace_id: String,
    limit: Option<i64>,
) -> Result<Vec<UsageRecord>, String> {
    if !valid_id(&workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let lim = limit.unwrap_or(100).clamp(1, 500);
    let conn = state.conn.lock().map_err(|_| "usage db lock poisoned")?;
    let mut stmt = conn
        .prepare(
            "SELECT id, workspace_id, agent_id, model, task_id, input_tokens, output_tokens, cache_read_tokens, cost_usd, created_at
             FROM usage_events WHERE workspace_id = ?1 ORDER BY created_at DESC LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![workspace_id, lim], |r| {
            Ok(UsageRecord {
                id: r.get(0)?,
                workspace_id: r.get(1)?,
                agent_id: r.get(2)?,
                model: r.get(3)?,
                task_id: r.get(4)?,
                input_tokens: r.get::<_, i64>(5)? as u64,
                output_tokens: r.get::<_, i64>(6)? as u64,
                cache_read_tokens: r.get::<_, i64>(7)? as u64,
                cost_usd: r.get(8)?,
                created_at: r.get(9)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn usage_summary(
    state: State<'_, UsageDbState>,
    workspace_id: String,
    since_ms: Option<i64>,
) -> Result<UsageSummary, String> {
    if !valid_id(&workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let since = since_ms.unwrap_or(0);
    let conn = state.conn.lock().map_err(|_| "usage db lock poisoned")?;
    let mut stmt = conn
        .prepare(
            "SELECT id, workspace_id, agent_id, model, task_id, input_tokens, output_tokens, cache_read_tokens, cost_usd, created_at
             FROM usage_events WHERE workspace_id = ?1 AND created_at >= ?2 ORDER BY created_at DESC LIMIT 5000",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![workspace_id, since], |r| {
            Ok(UsageRecord {
                id: r.get(0)?,
                workspace_id: r.get(1)?,
                agent_id: r.get(2)?,
                model: r.get(3)?,
                task_id: r.get(4)?,
                input_tokens: r.get::<_, i64>(5)? as u64,
                output_tokens: r.get::<_, i64>(6)? as u64,
                cache_read_tokens: r.get::<_, i64>(7)? as u64,
                cost_usd: r.get(8)?,
                created_at: r.get(9)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let collected = rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    Ok(aggregate(workspace_id, &collected))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aggregate_computes_cache_hit_and_cost() {
        let rows = vec![
            UsageRecord {
                id: "1".into(),
                workspace_id: "company".into(),
                agent_id: "michael".into(),
                model: "claude".into(),
                task_id: "t1".into(),
                input_tokens: 1000,
                output_tokens: 500,
                cache_read_tokens: 3000,
                cost_usd: 0.05,
                created_at: 1,
            },
            UsageRecord {
                id: "2".into(),
                workspace_id: "company".into(),
                agent_id: "dwight".into(),
                model: "gemini".into(),
                task_id: "t2".into(),
                input_tokens: 500,
                output_tokens: 200,
                cache_read_tokens: 500,
                cost_usd: 0.01,
                created_at: 2,
            },
        ];
        let s = aggregate("company".into(), &rows);
        assert_eq!(s.turns, 2);
        assert_eq!(s.total_tokens, 5700);
        assert!((s.cache_hit_pct - 70.0).abs() < 0.01);
        assert!((s.total_cost_usd - 0.06).abs() < 1e-6);
        assert_eq!(s.by_agent.len(), 2);
        assert_eq!(s.by_model.len(), 2);
    }
}
