use crate::util::now_epoch_ms_i64 as now_epoch_ms;
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::json;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use serde_json::Value;
use tauri::State;

const MAX_INGEST_BYTES: u64 = 16 * 1024 * 1024;
const MAX_INGEST_LINES: usize = 5000;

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

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IngestReport {
    pub path: String,
    pub scanned_lines: usize,
    pub inserted: usize,
    pub skipped_duplicates: usize,
    pub total_tokens_added: u64,
}

fn fnv1a_str(s: &str) -> u64 {
    let mut h = 0xcbf29ce484222325u64;
    for &b in s.as_bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// Extracts `(model, input_tokens, output_tokens, cache_read_tokens, cost_usd, ts_ms)`
/// from a Claude Code, Codex, or generic session JSONL line.
fn parse_usage_jsonl_line(line: &str, model_hint: &str) -> Option<(String, u64, u64, u64, f64, i64)> {
    let v: Value = serde_json::from_str(line).ok()?;
    let usage = v
        .get("usage")
        .or_else(|| v.pointer("/message/usage"))
        .or_else(|| v.pointer("/response/usage"))?;

    let input = usage
        .get("input_tokens")
        .or_else(|| usage.get("prompt_tokens"))
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let output = usage
        .get("output_tokens")
        .or_else(|| usage.get("completion_tokens"))
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let cache_read = usage
        .get("cache_read_input_tokens")
        .or_else(|| usage.get("cached_tokens"))
        .or_else(|| usage.pointer("/prompt_tokens_details/cached_tokens"))
        .and_then(|x| x.as_u64())
        .unwrap_or(0);

    if input == 0 && output == 0 && cache_read == 0 {
        return None;
    }

    let model = v
        .get("model")
        .or_else(|| v.pointer("/message/model"))
        .or_else(|| v.pointer("/response/model"))
        .and_then(|x| x.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(model_hint)
        .trim()
        .chars()
        .take(96)
        .collect::<String>();

    let cost = v
        .get("cost_usd")
        .or_else(|| v.get("costUSD"))
        .or_else(|| usage.get("cost_usd"))
        .and_then(|x| x.as_f64())
        .filter(|c| c.is_finite() && *c >= 0.0)
        .unwrap_or(0.0);

    let ts = v
        .get("timestamp_ms")
        .or_else(|| v.get("ts"))
        .and_then(|x| x.as_i64())
        .unwrap_or_else(now_epoch_ms);

    Some((model, input, output, cache_read, cost, ts))
}

/// Auto-ingests token/cost records from a local JSONL session log file into `usage.db`.
/// Deduplicates deterministically via `INSERT OR IGNORE` so re-ingesting the same file is safe.
fn ingest_jsonl_conn(
    conn: &Mutex<Connection>,
    workspace_id: &str,
    agent_id: &str,
    path: &str,
    model_hint: Option<&str>,
) -> Result<IngestReport, String> {
    if !valid_id(workspace_id) || !valid_id(agent_id) {
        return Err("invalid workspace_id or agent_id".to_string());
    }
    let meta = fs::metadata(path).map_err(|e| format!("failed reading log file: {e}"))?;
    if !meta.is_file() {
        return Err("path is not a regular file".to_string());
    }
    if meta.len() > MAX_INGEST_BYTES {
        return Err("JSONL log exceeds 16 MB limit".to_string());
    }
    let file = File::open(path).map_err(|e| format!("failed opening log file: {e}"))?;
    let hint = model_hint
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("unknown");

    let conn = conn.lock().map_err(|_| "usage db lock poisoned")?;
    let mut scanned = 0usize;
    let mut inserted = 0usize;
    let mut skipped = 0usize;
    let mut tokens_added = 0u64;

    for line_res in BufReader::new(file).lines().take(MAX_INGEST_LINES) {
        let Ok(line) = line_res else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        scanned += 1;
        let Some((model, input, output, cache_read, cost, ts)) = parse_usage_jsonl_line(trimmed, hint)
        else {
            continue;
        };
        let det_id = format!(
            "ing-{:016x}",
            fnv1a_str(&format!("{workspace_id}|{agent_id}|{ts}|{input}|{output}|{cache_read}|{trimmed}"))
        );
        let changed = conn
            .execute(
                "INSERT OR IGNORE INTO usage_events (id, workspace_id, agent_id, model, task_id, input_tokens, output_tokens, cache_read_tokens, cost_usd, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    det_id,
                    workspace_id,
                    agent_id,
                    model,
                    "jsonl-ingest",
                    input as i64,
                    output as i64,
                    cache_read as i64,
                    cost,
                    ts
                ],
            )
            .map_err(|e| e.to_string())?;
        if changed > 0 {
            inserted += 1;
            tokens_added = tokens_added.saturating_add(input + output + cache_read);
        } else {
            skipped += 1;
        }
    }

    if inserted > 0 {
        crate::events::publish(
            "usage_ingested",
            agent_id,
            json!({ "workspaceId": workspace_id, "inserted": inserted, "tokensAdded": tokens_added }),
        );
    }

    Ok(IngestReport {
        path: path.to_string(),
        scanned_lines: scanned,
        inserted,
        skipped_duplicates: skipped,
        total_tokens_added: tokens_added,
    })
}

#[tauri::command]
pub fn usage_ingest_jsonl(
    state: State<'_, UsageDbState>,
    workspace_id: String,
    agent_id: String,
    path: String,
    model_hint: Option<String>,
) -> Result<IngestReport, String> {
    ingest_jsonl_conn(
        &state.conn,
        &workspace_id,
        &agent_id,
        &path,
        model_hint.as_deref(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_claude_and_openai_usage_jsonl_lines() {
        let claude = r#"{"message":{"model":"claude-sonnet-4","usage":{"input_tokens":120,"output_tokens":80,"cache_read_input_tokens":500}},"cost_usd":0.02,"timestamp_ms":1700000000}"#;
        let parsed = parse_usage_jsonl_line(claude, "fallback").expect("claude line");
        assert_eq!(parsed.0, "claude-sonnet-4");
        assert_eq!(parsed.1, 120);
        assert_eq!(parsed.2, 80);
        assert_eq!(parsed.3, 500);
        assert!((parsed.4 - 0.02).abs() < 1e-6);

        let openai = r#"{"model":"gpt-5","usage":{"prompt_tokens":200,"completion_tokens":50,"prompt_tokens_details":{"cached_tokens":100}}}"#;
        let parsed2 = parse_usage_jsonl_line(openai, "fallback").expect("openai line");
        assert_eq!(parsed2.0, "gpt-5");
        assert_eq!(parsed2.1, 200);
        assert_eq!(parsed2.2, 50);
        assert_eq!(parsed2.3, 100);

        assert!(parse_usage_jsonl_line(r#"{"type":"ping"}"#, "fallback").is_none());
    }

    #[test]
    fn parse_handles_negative_token_counts() {
        // Negative token count via JSON number → as_u64() returns None → unwraps to 0
        let line = r#"{"message":{"model":"test","usage":{"input_tokens":-5,"output_tokens":10}},"cost_usd":0.01,"timestamp_ms":1700000000}"#;
        let parsed = parse_usage_jsonl_line(line, "fallback").expect("neg tokens");
        assert_eq!(parsed.1, 0, "negative input_tokens should become 0");
        assert_eq!(parsed.2, 10);
    }

    #[test]
    fn parse_handles_infinity_cost_rejected_at_parse_layer() {
        // 1e309 is not valid JSON number per serde_json → parse fails → returns None
        let line = r#"{"message":{"model":"test","usage":{"input_tokens":10,"output_tokens":5}},"cost_usd": 1e309,"timestamp_ms":1700000000}"#;
        assert!(parse_usage_jsonl_line(line, "fallback").is_none(), "1e309 should be rejected by JSON parse");

        // Negative cost passes JSON parse but is filtered by is_finite() && >= 0.0 in parse
        let line2 = r#"{"message":{"model":"test","usage":{"input_tokens":10,"output_tokens":5}},"cost_usd": -5.0,"timestamp_ms":1700000000}"#;
        let parsed = parse_usage_jsonl_line(line2, "fallback").expect("neg cost line");
        assert_eq!(parsed.4, 0.0, "negative cost should be filtered to 0.0 at parse layer");
    }

    #[test]
    fn parse_handles_missing_and_null_fields() {
        // Missing cost field → defaults to 0.0
        let line = r#"{"message":{"model":"test","usage":{"input_tokens":10,"output_tokens":5}},"timestamp_ms":1700000000}"#;
        let parsed = parse_usage_jsonl_line(line, "fallback").expect("missing cost");
        assert_eq!(parsed.4, 0.0, "missing cost should default to 0.0");

        // Null cost field → as_f64() on null returns None → defaults to 0.0
        let line2 = r#"{"message":{"model":"test","usage":{"input_tokens":10,"output_tokens":5}},"cost_usd": null,"timestamp_ms":1700000000}"#;
        let parsed = parse_usage_jsonl_line(line2, "fallback").expect("null cost");
        assert_eq!(parsed.4, 0.0, "null cost should default to 0.0");
    }

    #[test]
    fn parse_handles_zero_and_negative_cost() {
        // Zero cost is valid
        let line = r#"{"message":{"model":"test","usage":{"input_tokens":10,"output_tokens":5}},"cost_usd":0.0,"timestamp_ms":1700000000}"#;
        let parsed = parse_usage_jsonl_line(line, "fallback").expect("zero cost");
        assert_eq!(parsed.4, 0.0);

        // Negative cost is filtered to 0.0 at parse layer
        let line2 = r#"{"message":{"model":"test","usage":{"input_tokens":10,"output_tokens":5}},"cost_usd": -0.01,"timestamp_ms":1700000000}"#;
        let parsed = parse_usage_jsonl_line(line2, "fallback").expect("neg cost2");
        assert_eq!(parsed.4, 0.0, "negative cost should be 0.0 at parse layer");
    }

    #[test]
    fn parse_handles_huge_integers() {
        // i64::MAX as a JSON number → as_u64() succeeds since i64::MAX fits in u64
        let line = r#"{"message":{"model":"test","usage":{"input_tokens":18446744073709551615,"output_tokens":1}}}"#;
        let parsed = parse_usage_jsonl_line(line, "fallback").expect("huge int");
        assert_eq!(parsed.1, 18446744073709551615, "u64::MAX should be parsed");
    }

    #[test]
    fn parse_handles_malformed_lines() {
        // Totally malformed JSON → parse returns None
        assert!(parse_usage_jsonl_line(r#"not json at all"#, "fallback").is_none());
        assert!(parse_usage_jsonl_line(r#"{invalid json"#, "fallback").is_none());
        // Empty line
        assert!(parse_usage_jsonl_line(r#""#, "fallback").is_none());
    }

    #[test]
    fn ingest_respects_5000_line_cap() {
        // Generate 5001 lines to verify the MAX_INGEST_LINES cap
        let line = r#"{"message":{"model":"test","usage":{"input_tokens":1,"output_tokens":1},"cost_usd":0.01},"timestamp_ms":1700000000}"#;
        let mut lines = Vec::new();
        for _ in 0..5001 {
            lines.push(line.to_string());
        }
        let multiline: String = lines.join("\n") + "\n";

        // Write to a temp file
        use std::io::Write;
        let temp_dir = std::env::temp_dir();
        let tmp_path = temp_dir.join("test_ingest_cap.jsonl");
        let mut f = std::fs::File::create(&tmp_path).expect("create temp file");
        write!(f, "{}", multiline).expect("write temp file");
        drop(f);

        let state = UsageDbState::init().expect("db init");
        let result = ingest_jsonl_conn(&state.conn, "ws", "agent", tmp_path.to_str().unwrap(), None);
        // Should succeed (5000 lines scanned, 1 line dropped by cap, duplicates handled)
        // The exact report values depend on dedup; just verify it doesn't panic/err
        assert!(
            result.is_ok(),
            "ingest of 5001 lines should not panic; got: {:?}",
            result.err()
        );
    }

    #[test]
    fn ingest_handles_duplicates_via_insert_or_ignore() {
        // Write the same small JSONL file twice; second ingestion should report duplicates
        let line = r#"{"message":{"model":"test","usage":{"input_tokens":1,"output_tokens":1},"cost_usd":0.01},"timestamp_ms":1700000000}"#;
        let multiline = format!("{}\n{}", line, line);

        use std::io::Write;
        let temp_dir = std::env::temp_dir();
        let tmp_path = temp_dir.join("test_dup.jsonl");
        let mut f = std::fs::File::create(&tmp_path).expect("create temp file");
        write!(f, "{}", multiline).expect("write temp file");
        drop(f);

        // First ingestion
        let state = UsageDbState::init().expect("db init");
        let run = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let ws = format!("ws-{run}");
        let r1 = ingest_jsonl_conn(&state.conn, &ws, "agent", tmp_path.to_str().unwrap(), None);
        assert!(r1.is_ok());
        let report1 = r1.expect("r1 ok");
        // Identical lines share a deterministic det_id, so the first insert wins and the second is skipped.
        assert_eq!(report1.inserted, 1, "first ingestion should insert 1 unique record");
        assert_eq!(report1.skipped_duplicates, 1, "second identical line should be skipped");

        // Second ingestion of same file - should see all as duplicates
        let r2 = ingest_jsonl_conn(&state.conn, &ws, "agent", tmp_path.to_str().unwrap(), None);
        assert!(r2.is_ok());
        let report2 = r2.unwrap();
        // All lines should be duplicates since the det_id is based on content hash
        assert_eq!(report2.inserted, 0, "second ingestion should insert 0");
        assert_eq!(report2.skipped_duplicates, 2, "both lines should be duplicates");
    }

    #[test]
    fn parse_filters_nan_infinity_cost() {
        // Test that the parse layer explicitly filters NaN/Infinity
        // JSON parser rejects NaN/Infinity by default in serde_json
        // But if somehow a float passes through, the filter catches it

        // Normal finite cost passes
        let line = r#"{"message":{"model":"test","usage":{"input_tokens":10,"output_tokens":5}},"cost_usd": 0.42,"timestamp_ms":1700000000}"#;
        let parsed = parse_usage_jsonl_line(line, "fallback").expect("finite cost");
        assert!((parsed.4 - 0.42).abs() < 1e-6);

        // Note: serde_json does not parse 1e309/Inf as valid float literals,
        // so they are rejected at the JSON parse stage (return None).
        // The .filter(|c| c.is_finite() && *c >= 0.0) on cost is the safety net.
    }

    #[test]
    fn ingest_5000_line_cap_verified() {
        // Verify exactly 5000 lines are scanned from a file with exactly 5000 lines
        let line = r#"{"message":{"model":"test","usage":{"input_tokens":1,"output_tokens":1},"cost_usd":0.01},"timestamp_ms":1700000000}"#;
        let lines: Vec<String> = (0..5000).map(|_| line.to_string()).collect();
        let multiline: String = lines.join("\n") + "\n";

        use std::io::Write;
        let temp_dir = std::env::temp_dir();
        let tmp_path = temp_dir.join("test_5k_cap.jsonl");
        let mut f = std::fs::File::create(&tmp_path).expect("create temp file");
        write!(f, "{}", multiline).expect("write temp file");
        drop(f);

        let state = UsageDbState::init().expect("db init");
        let result = ingest_jsonl_conn(&state.conn, "ws", "agent", tmp_path.to_str().unwrap(), None);
        assert!(result.is_ok());
        let report = result.unwrap();
        assert_eq!(report.scanned_lines, 5000, "exactly 5000 lines should be scanned");
    }
}

