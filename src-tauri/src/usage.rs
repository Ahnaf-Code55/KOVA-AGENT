use crate::util::now_epoch_ms_i64 as now_epoch_ms;
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::json;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use serde_json::Value;
use tauri::State;

const MAX_INGEST_BYTES: u64 = 16 * 1024 * 1024;
const MAX_INGEST_LINES: usize = 5000;
/// Per-line read bound: prompts can make JSONL lines arbitrarily large, but this
/// ingestion path only needs the small usage metadata near the JSON structure.
const MAX_INGEST_LINE_BYTES: usize = 512 * 1024;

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


/// Redacts secret-like tokens before a label (model/task hint) is persisted or
/// returned over IPC. This is intentionally applied even to allowlisted fields
/// because logs can supply arbitrary model strings.
fn redact_sensitive_text(value: &str) -> String {
    const PREFIXES: &[&str] = &[
        "sk-", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_", "xoxb-", "xoxp-", "xoxa-",
    ];
    const KEY_VALUE_KEYS: &[&str] = &[
        "password=", "passwd=", "token=", "api_key=", "apikey=", "secret=", "authorization=",
    ];
    let bytes = value.as_bytes();
    let mut out = String::with_capacity(value.len());
    let mut i = 0;
    while i < bytes.len() {
        let rest = &value[i..];
        let lower = rest.to_ascii_lowercase();
        let mut redacted_prefix = PREFIXES
            .iter()
            .find(|prefix| lower.starts_with(**prefix))
            .map(|prefix| prefix.len());
        if redacted_prefix.is_none()
            && bytes.len().saturating_sub(i) >= 20
            && bytes[i..i + 4].eq_ignore_ascii_case(b"akia")
            && bytes[i + 4..i + 20]
                .iter()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        {
            redacted_prefix = Some(4);
        }
        if let Some(prefix_len) = redacted_prefix {
            out.push_str("[redacted]");
            i += prefix_len;
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'_' | b'-' | b'.'))
            {
                i += 1;
            }
            continue;
        }
        if lower.starts_with("bearer ") {
            out.push_str("Bearer [redacted]");
            i += 7;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            continue;
        }
        if let Some(key) = KEY_VALUE_KEYS.iter().find(|key| lower.starts_with(**key)) {
            out.push_str(key);
            out.push_str("[redacted]");
            i += key.len();
            while i < bytes.len()
                && !bytes[i].is_ascii_whitespace()
                && !matches!(bytes[i], b',' | b';' | b'&')
            {
                i += 1;
            }
            continue;
        }
        let ch = rest.chars().next().unwrap_or_default();
        if ch.is_control() {
            out.push(' ');
        } else {
            out.push(ch);
        }
        i += ch.len_utf8();
    }
    out
}

/// Bounds, strips control characters and redacts a persisted display label.
fn sanitize_label(raw: &str, max_chars: usize) -> String {
    let bounded: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(max_chars.saturating_mul(2))
        .collect();
    redact_sensitive_text(&bounded)
        .chars()
        .take(max_chars)
        .collect::<String>()
        .trim()
        .to_string()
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
        let _ = conn.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;",
        );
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
    pub estimated_cache_savings_usd: f64,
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
    // Conservative savings estimate: assumes cache reads cost ~20% of full input price
    // (80% discount) at a reference $0.35 / 1M input tokens (flash-tier baseline).
    let raw_savings = (cache_read_tokens as f64 / 1_000_000.0) * 0.35 * 0.80;
    let estimated_cache_savings_usd = ((raw_savings * 1_000_000.0).round()) / 1_000_000.0;

    UsageSummary {
        workspace_id,
        turns,
        input_tokens,
        output_tokens,
        cache_read_tokens,
        total_tokens: input_tokens + output_tokens + cache_read_tokens,
        cache_hit_pct,
        estimated_cache_savings_usd,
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
    let clean_model = sanitize_label(&model, 96);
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
        task_id: sanitize_label(&task_id.unwrap_or_default(), 64),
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
    /// Per-model token and cost rollup using redacted model labels only (#101).
    pub by_model: Vec<UsageBucket>,
    /// Runaway-loop / rate alerts raised while ingesting this batch.
    pub alerts: Vec<UsageAlert>,
}

/// Thresholds for runaway-loop detection (#101). `warn` fires first, `tripped`
/// on sustained abuse; tuned so a normal coding session stays silent.
pub const WARN_IDENTICAL_RUN: u32 = 3;
pub const TRIPPED_IDENTICAL_RUN: u32 = 6;
pub const WARN_TOKENS_PER_MIN: u64 = 100_000;
pub const TRIPPED_TOKENS_PER_MIN: u64 = 250_000;
/// A rate is only judged when the batch spans at least this long, so a batch of
/// records stamped in the same millisecond cannot produce an absurd extrapolation.
pub const RATE_MIN_SPAN_MS: i64 = 1_000;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsageAlert {
    pub severity: String,
    pub agent_id: String,
    pub reason: String,
    pub tokens_per_min: u64,
}

/// Detects runaway agent loops from the ingested usage stream (#101).
///
/// Heuristics:
/// - **Repeated identical calls**: a run of identical `(model, tokens)` records
///   is the strongest signal of a stuck loop (`warn` at 3, `tripped` at 6).
/// - **Tokens/min spike**: total tokens over the batch's time span, judged only
///   when the span is >= `RATE_MIN_SPAN_MS`.
///
/// Alerts fire once per threshold crossing so a long loop does not spam the bus.
#[derive(Default)]
struct RunawayDetector {
    last_sig: Option<String>,
    run: u32,
    identical_warned: bool,
    identical_tripped: bool,
    min_ts: Option<i64>,
    max_ts: i64,
    total_tokens: u64,
}

impl RunawayDetector {
    fn observe(&mut self, agent_id: &str, sig: &str, ts: i64, tokens: u64) -> Vec<UsageAlert> {
        let mut alerts = Vec::new();

        // Batch time span + token total (for the rate heuristic).
        self.min_ts = Some(self.min_ts.map_or(ts, |m| m.min(ts)));
        self.max_ts = self.max_ts.max(ts);
        self.total_tokens = self.total_tokens.saturating_add(tokens);

        // Repeated identical calls.
        if self.last_sig.as_deref() == Some(sig) {
            self.run = self.run.saturating_add(1);
        } else {
            self.run = 1;
            self.last_sig = Some(sig.to_string());
            self.identical_warned = false;
            self.identical_tripped = false;
        }
        if self.run == WARN_IDENTICAL_RUN && !self.identical_warned {
            self.identical_warned = true;
            alerts.push(self.alert(agent_id, "warn", "repeated_identical_calls"));
        }
        if self.run == TRIPPED_IDENTICAL_RUN && !self.identical_tripped {
            self.identical_tripped = true;
            alerts.push(self.alert(agent_id, "tripped", "repeated_identical_calls"));
        }

        alerts
    }

    /// Batch-level tokens/min spike, judged once at the end of ingest.
    fn finish(&mut self, agent_id: &str) -> Option<UsageAlert> {
        let min = self.min_ts?;
        let span = (self.max_ts - min).max(1);
        if span < RATE_MIN_SPAN_MS {
            return None;
        }
        let tpm = self.total_tokens.saturating_mul(60_000) / span as u64;
        if tpm >= TRIPPED_TOKENS_PER_MIN {
            let mut a = self.alert(agent_id, "tripped", "tokens_per_min_spike");
            a.tokens_per_min = tpm;
            return Some(a);
        }
        if tpm >= WARN_TOKENS_PER_MIN {
            let mut a = self.alert(agent_id, "warn", "tokens_per_min_spike");
            a.tokens_per_min = tpm;
            return Some(a);
        }
        None
    }

    fn alert(&self, agent_id: &str, severity: &str, reason: &str) -> UsageAlert {
        UsageAlert {
            severity: severity.to_string(),
            agent_id: agent_id.to_string(),
            reason: reason.to_string(),
            tokens_per_min: 0,
        }
    }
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
fn parse_usage_jsonl_line(line: &str, model_hint: &str) -> Option<(String, u64, u64, u64, f64, i64, bool)> {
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

    let raw_model = v
        .get("model")
        .or_else(|| v.pointer("/message/model"))
        .or_else(|| v.pointer("/response/model"))
        .and_then(|x| x.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(model_hint);
    let mut model = sanitize_label(raw_model, 96);
    if model.is_empty() {
        model = sanitize_label(model_hint, 96);
    }
    if model.is_empty() {
        model = "unknown".to_string();
    }

    let cost = v
        .get("cost_usd")
        .or_else(|| v.get("costUSD"))
        .or_else(|| usage.get("cost_usd"))
        .and_then(|x| x.as_f64())
        .filter(|c| c.is_finite() && *c >= 0.0)
        .unwrap_or(0.0);

    let explicit_ts = v
        .get("timestamp_ms")
        .or_else(|| v.get("ts"))
        .and_then(|x| x.as_i64());
    let has_explicit_ts = explicit_ts.is_some();
    let ts = explicit_ts.unwrap_or_else(now_epoch_ms);

    Some((model, input, output, cache_read, cost, ts, has_explicit_ts))
}

/// Ingests allowlisted usage metadata from a JSONL file into `usage.db`.
///
/// Security/privacy boundaries:
/// - only token counts, model label, cost and timestamp are extracted; prompt,
///   message, tool-output and credential fields are never persisted or emitted
/// - model/task labels are bounded and secret-like values are redacted
/// - file size, line count, per-line size and reader bytes are bounded so a
///   hostile/oversized log cannot exhaust renderer or backend memory
/// - deterministic IDs are derived from the extracted metadata only, not from
///   raw prompt text
fn ingest_jsonl_into(
    conn: &Connection,
    workspace_id: &str,
    agent_id: &str,
    path: &str,
    model_hint: &str,
) -> Result<IngestReport, String> {
    let meta = fs::metadata(path).map_err(|e| format!("failed reading log file: {e}"))?;
    if !meta.is_file() {
        return Err("path is not a regular file".to_string());
    }
    if meta.len() > MAX_INGEST_BYTES {
        return Err("JSONL log exceeds 16 MB limit".to_string());
    }
    let file = File::open(path).map_err(|e| format!("failed opening log file: {e}"))?;
    let hint = if model_hint.trim().is_empty() { "unknown" } else { model_hint };
    let mut reader = BufReader::new(file.take(MAX_INGEST_BYTES));
    let mut line_buf: Vec<u8> = Vec::with_capacity(8192);
    let mut scanned = 0usize;
    let mut inserted = 0usize;
    let mut skipped = 0usize;
    let mut tokens_added = 0u64;
    let mut detector = RunawayDetector::default();
    let mut alerts: Vec<UsageAlert> = Vec::new();
    let mut by_model: BTreeMap<String, UsageBucket> = BTreeMap::new();

    loop {
        line_buf.clear();
        let mut read_any = false;
        let mut too_long = false;
        loop {
            let chunk = reader
                .fill_buf()
                .map_err(|e| format!("failed reading log file: {e}"))?;
            if chunk.is_empty() {
                break;
            }
            read_any = true;
            let newline = chunk.iter().position(|&b| b == b'\n');
            let take = newline.map(|i| i + 1).unwrap_or(chunk.len());
            if line_buf.len().saturating_add(take) > MAX_INGEST_LINE_BYTES {
                too_long = true;
            } else if !too_long {
                line_buf.extend_from_slice(&chunk[..take]);
            }
            reader.consume(take);
            if newline.is_some() {
                break;
            }
        }
        if !read_any {
            break;
        }
        if too_long {
            scanned = scanned.saturating_add(1);
            if scanned >= MAX_INGEST_LINES {
                break;
            }
            continue;
        }
        let Ok(line) = std::str::from_utf8(&line_buf) else {
            continue;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if scanned >= MAX_INGEST_LINES {
            break;
        }
        scanned += 1;
        let Some((model, input, output, cache_read, cost, ts, has_explicit_ts)) =
            parse_usage_jsonl_line(trimmed, hint)
        else {
            continue;
        };
        // Deterministic ID uses only redacted metadata, a stable path/line
        // position and an explicit timestamp when available. Prompt text never
        // participates in the persisted identity.
        // Runaway-loop detection over the parsed stream (#101).
        let tokens = input + output + cache_read;
        let sig = format!("{model}|{input}|{output}|{cache_read}");
        for alert in detector.observe(agent_id, &sig, ts, tokens) {
            if let Ok(v) = serde_json::to_value(&alert) {
                crate::events::publish("usage_alert", agent_id, v);
            }
            alerts.push(alert);
        }

        let dedupe_ts = if has_explicit_ts { ts } else { 0 };
        let det_id = format!(
            "ing-{:016x}",
            fnv1a_str(&format!(
                "{workspace_id}|{agent_id}|{path}|{scanned}|{model}|{dedupe_ts}|{input}|{output}|{cache_read}|{cost:.12}"
            ))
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
            let bucket = by_model.entry(model.clone()).or_insert_with(|| UsageBucket {
                key: model,
                ..UsageBucket::default()
            });
            bucket.turns = bucket.turns.saturating_add(1);
            bucket.input_tokens = bucket.input_tokens.saturating_add(input);
            bucket.output_tokens = bucket.output_tokens.saturating_add(output);
            bucket.cache_read_tokens = bucket.cache_read_tokens.saturating_add(cache_read);
            bucket.cost_usd += cost;
        } else {
            skipped += 1;
        }
    }

    // Batch-level tokens/min spike (#101).
    if let Some(alert) = detector.finish(agent_id) {
        if let Ok(v) = serde_json::to_value(&alert) {
            crate::events::publish("usage_alert", agent_id, v);
        }
        alerts.push(alert);
    }

    let mut model_buckets: Vec<UsageBucket> = by_model.into_values().collect();
    model_buckets.sort_by(|a, b| {
        b.cost_usd
            .partial_cmp(&a.cost_usd)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.key.cmp(&b.key))
    });

    Ok(IngestReport {
        path: path.to_string(),
        scanned_lines: scanned,
        inserted,
        skipped_duplicates: skipped,
        total_tokens_added: tokens_added,
        by_model: model_buckets,
        alerts,
    })
}

/// Auto-ingests token/cost records from a local JSONL session log file into `usage.db`.
/// Deduplicates deterministically via `INSERT OR IGNORE` so re-ingesting the same file is safe.
/// Prompts and credential fields are never stored; labels are redacted and memory use is bounded.
#[tauri::command]
pub fn usage_ingest_jsonl(
    state: State<'_, UsageDbState>,
    workspace_id: String,
    agent_id: String,
    path: String,
    model_hint: Option<String>,
) -> Result<IngestReport, String> {
    if !valid_id(&workspace_id) || !valid_id(&agent_id) {
        return Err("invalid workspace_id or agent_id".to_string());
    }
    let hint = model_hint
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("unknown");
    let conn = state.conn.lock().map_err(|_| "usage db lock poisoned")?;
    let report = ingest_jsonl_into(&conn, &workspace_id, &agent_id, &path, hint)?;
    if report.inserted > 0 {
        crate::events::publish(
            "usage_ingested",
            &agent_id,
            json!({
                "workspaceId": workspace_id,
                "inserted": report.inserted,
                "tokensAdded": report.total_tokens_added
            }),
        );
    }
    Ok(report)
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

        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let result = ingest_jsonl_into(&conn, "ws", "agent", tmp_path.to_str().unwrap(), "unknown");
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
        let conn = state.conn.lock().unwrap();
        let r1 = ingest_jsonl_into(&conn, &ws, "agent", tmp_path.to_str().unwrap(), "unknown");
        assert!(r1.is_ok());
        let report1 = r1.expect("r1 ok");
        // Main's deterministic id includes line position, so identical lines at
        // different positions are distinct rows on the first pass.
        assert_eq!(report1.inserted, 2, "first ingestion should insert both lines");
        assert_eq!(report1.skipped_duplicates, 0, "no duplicates on first pass");

        // Second ingestion of same file - should see all as duplicates
        let r2 = ingest_jsonl_into(&conn, &ws, "agent", tmp_path.to_str().unwrap(), "unknown");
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

        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let result = ingest_jsonl_into(&conn, "ws", "agent", tmp_path.to_str().unwrap(), "unknown");
        let report = result.unwrap_or_else(|e| panic!("ingest failed: {e}"));
        assert_eq!(report.scanned_lines, 5000, "exactly 5000 lines should be scanned");
    }

    fn temp_ingest_path(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!(
            "kova-usage-{label}-{}-{nanos}.jsonl",
            std::process::id()
        ))
    }

    #[test]
    fn sanitizes_and_redacts_secret_like_labels() {
        assert_eq!(sanitize_label("sk-abcdef1234567890", 96), "[redacted]");
        assert_eq!(sanitize_label("ghp_abcdef1234567890", 96), "[redacted]");
        assert_eq!(sanitize_label("Bearer abc.def-123", 96), "Bearer [redacted]");
        assert_eq!(sanitize_label("token=abc123 next", 96), "token=[redacted] next");
        assert_eq!(sanitize_label("gpt-5\u{0000}\u{0007}", 96), "gpt-5");
        assert_eq!(sanitize_label("  gpt-5  ", 96), "gpt-5");
        assert_eq!(sanitize_label("AKIAABCDEFGHIJKLMNOP", 96), "[redacted]");
        assert!(sanitize_label(&"x".repeat(500), 96).chars().count() <= 96);
    }

    #[test]
    fn ingest_discards_prompts_and_redacts_secrets_while_deduping() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");
        let path = temp_ingest_path("redaction");
        let huge_prompt = "x".repeat(MAX_INGEST_LINE_BYTES + 64);
        let huge_line = format!(
            r#"{{"model":"gpt-5","usage":{{"prompt_tokens":99,"completion_tokens":1}},"prompt":"{}"}}"#,
            huge_prompt
        );
        let log = format!(
            "{}\n{}\n{}",
            r#"{"model":"sk-supersecret1234567890","message":{"usage":{"prompt_tokens":10,"completion_tokens":5}},"prompt":"TOP_SECRET_PROMPT","api_key":"ghp_abcdefghijklmnopqrstuvwxyz"}"#,
            huge_line,
            r#"{"model":"gpt-5","usage":{"prompt_tokens":20,"completion_tokens":10},"prompt":"another private prompt"}"#
        );
        fs::write(&path, log).expect("write fixture");

        let report = ingest_jsonl_into(&conn, "company", "atlas", path.to_str().unwrap(), "fallback")
            .expect("ingest");
        assert_eq!(report.inserted, 2);
        assert_eq!(report.scanned_lines, 3);
        assert_eq!(report.total_tokens_added, 45);

        let models: Vec<String> = conn
            .prepare("SELECT model FROM usage_events ORDER BY model")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(models, vec!["[redacted]".to_string(), "gpt-5".to_string()]);

        let stored: String = conn
            .query_row(
                "SELECT COALESCE(group_concat(id || '|' || model || '|' || task_id, ';'), '') FROM usage_events",
                [],
                |row| row.get(0),
            )
            .unwrap();
        for secret in [
            "supersecret",
            "TOP_SECRET_PROMPT",
            "ghp_",
            "another private prompt",
            &"x".repeat(128),
        ] {
            assert!(!stored.contains(secret), "stored payload leaked {secret}");
        }

        let again = ingest_jsonl_into(&conn, "company", "atlas", path.to_str().unwrap(), "fallback")
            .expect("repeat ingest");
        assert_eq!(again.inserted, 0);
        assert_eq!(again.skipped_duplicates, 2);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn runaway_detector_silent_on_normal_trace() {
        let mut d = RunawayDetector::default();
        let mut alerts = Vec::new();
        // Normal coding session: varied signatures, spread over ~10 minutes.
        for i in 0..60u64 {
            let ts = 1_000_000 + (i * 10_000) as i64; // every 10s
            let sig = format!("model-a|{}|{}|0", 100 + i, 50 + i);
            alerts.extend(d.observe("agent", &sig, ts, 150));
        }
        assert!(alerts.is_empty(), "normal trace raised alerts: {alerts:?}");
        assert!(d.finish("agent").is_none(), "normal trace raised a rate alert");
    }

    #[test]
    fn runaway_detector_warns_then_trips_on_identical_run() {
        let mut d = RunawayDetector::default();
        let mut alerts = Vec::new();
        for i in 0..8u64 {
            let ts = 2_000_000 + (i * 500) as i64;
            alerts.extend(d.observe("agent", "model-a|10|10|0", ts, 20));
        }
        let severities: Vec<&str> = alerts.iter().map(|a| a.severity.as_str()).collect();
        assert_eq!(severities, vec!["warn", "tripped"], "alerts: {alerts:?}");
        assert!(alerts.iter().all(|a| a.reason == "repeated_identical_calls"));
        assert!(alerts.iter().all(|a| a.agent_id == "agent"));
        assert!(d.finish("agent").is_none(), "identical run should not also trip rate");
    }

    #[test]
    fn runaway_detector_flags_tokens_per_min_spike() {
        let mut d = RunawayDetector::default();
        // 300k tokens over ~9s => ~2M tokens/min => tripped.
        for i in 0..10u64 {
            let ts = 3_000_000 + (i * 1_000) as i64;
            let sig = format!("m|{}|0|0", i); // varied: identical-run must not fire
            d.observe("agent", &sig, ts, 30_000);
        }
        let alert = d.finish("agent").expect("rate alert");
        assert_eq!(alert.severity, "tripped");
        assert_eq!(alert.reason, "tokens_per_min_spike");
        assert!(alert.tokens_per_min >= TRIPPED_TOKENS_PER_MIN);
    }

    #[test]
    fn ingest_emits_runaway_alerts_for_loop_trace() {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let line = r#"{"model":"loop-model","usage":{"input_tokens":10,"output_tokens":10},"timestamp_ms":1000000}"#;
        let body: String = (0..6).map(|_| format!("{line}\n")).collect();
        let path = temp_ingest_path("runaway");
        fs::write(&path, &body).unwrap();
        let report =
            ingest_jsonl_into(&conn, "ws", "agent", path.to_str().unwrap(), "fallback").unwrap();
        let severities: Vec<&str> = report.alerts.iter().map(|a| a.severity.as_str()).collect();
        assert_eq!(severities, vec!["warn", "tripped"], "alerts: {:?}", report.alerts);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn committed_eval_traces_match_rust_runaway_detector() {
        // Issue #101: end-to-end Rust parity against evals/traces/*.jsonl.
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let manifest = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let normal = manifest.join("../evals/traces/normal_session.jsonl");
        let runaway = manifest.join("../evals/traces/runaway_loop.jsonl");

        let normal_rep =
            ingest_jsonl_into(&conn, "eval-ws", "agent-a", normal.to_str().unwrap(), "fallback")
                .expect("ingest normal trace");
        assert!(
            normal_rep.alerts.is_empty(),
            "normal trace must emit 0 alerts: {:?}",
            normal_rep.alerts
        );

        let runaway_rep =
            ingest_jsonl_into(&conn, "eval-ws", "agent-b", runaway.to_str().unwrap(), "fallback")
                .expect("ingest runaway trace");
        let sevs: Vec<&str> = runaway_rep
            .alerts
            .iter()
            .map(|a| a.severity.as_str())
            .collect();
        assert_eq!(sevs, vec!["warn", "tripped"], "alerts: {:?}", runaway_rep.alerts);
        assert!(!runaway_rep.by_model.is_empty(), "byModel rollup must populate");
    }
}
