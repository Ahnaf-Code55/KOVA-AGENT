//! Harness Governor: per-agent circuit breaker, persistent Harness²-style
//! experience reflections, budget enforcement, and local CLI readiness checks.

use crate::util::{
    hive_root, now_epoch_ms, read_json_capped, require_json_object, required_json_field,
    write_json_atomic,
};
use std::path::Path;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::State;

const MAX_JSON_BYTES: u64 = 2 * 1024 * 1024;
const DEFAULT_MAX_FAILURES: u32 = 3;
const DEFAULT_COOLDOWN_MS: u64 = 120_000;
const MAX_REFLECTIONS: usize = 200;
static REFLECT_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
pub struct GovernorLock(Mutex<()>);

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

// ---------------------------------------------------------------------------
// 1. Per-Agent Circuit Breaker
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BreakerState {
    Closed,
    Open,
    HalfOpen,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AgentBreaker {
    pub agent_id: String,
    pub state: BreakerState,
    pub consecutive_failures: u32,
    pub max_failures: u32,
    pub opened_at_ms: Option<u64>,
    pub cooldown_ms: u64,
    pub updated_at_ms: u64,
}

fn eval_effective_state(b: &AgentBreaker, now: u64) -> BreakerState {
    match b.state {
        BreakerState::Open => {
            if let Some(opened) = b.opened_at_ms {
                if now.saturating_sub(opened) >= b.cooldown_ms {
                    return BreakerState::HalfOpen;
                }
            }
            BreakerState::Open
        }
        ref other => other.clone(),
    }
}

fn apply_outcome(
    existing: Option<AgentBreaker>,
    agent_id: &str,
    ok: bool,
    max_failures: u32,
    cooldown_ms: u64,
    now: u64,
) -> (AgentBreaker, Option<&'static str>) {
    let mut b = existing.unwrap_or(AgentBreaker {
        agent_id: agent_id.to_string(),
        state: BreakerState::Closed,
        consecutive_failures: 0,
        max_failures,
        opened_at_ms: None,
        cooldown_ms,
        updated_at_ms: now,
    });
    b.max_failures = max_failures.clamp(1, 20);
    b.cooldown_ms = cooldown_ms.clamp(1_000, 3_600_000);
    b.updated_at_ms = now;

    let eff = eval_effective_state(&b, now);
    if ok {
        // A success before the cooldown elapsed must not clear a tripped breaker
        // (otherwise an agent can flip fail->ok during cooldown and bypass it).
        let pre_cooldown_open = matches!(b.state, BreakerState::Open)
            && b.opened_at_ms.is_some_and(|t| now < t.saturating_add(b.cooldown_ms));
        if pre_cooldown_open {
            return (b, None);
        }
        let recovered = matches!(eff, BreakerState::Open | BreakerState::HalfOpen);
        b.state = BreakerState::Closed;
        b.consecutive_failures = 0;
        b.opened_at_ms = None;
        return (b, if recovered { Some("breaker_recovered") } else { None });
    }

    b.consecutive_failures = b.consecutive_failures.saturating_add(1);
    if matches!(eff, BreakerState::HalfOpen) || b.consecutive_failures >= b.max_failures {
        let newly_opened = !matches!(b.state, BreakerState::Open);
        b.state = BreakerState::Open;
        b.opened_at_ms = Some(now);
        (b, if newly_opened { Some("breaker_tripped") } else { None })
    } else {
        b.state = BreakerState::Closed;
        (b, None)
    }
}

fn parse_breakers_value(
    val: &serde_json::Value,
    path: &Path,
) -> Result<BTreeMap<String, AgentBreaker>, String> {
    let map = required_json_field(val, path, "breakers")?;
    serde_json::from_value(map).map_err(|e| format!("corrupt breakers.json: {e}"))
}

fn read_breakers() -> Result<BTreeMap<String, AgentBreaker>, String> {
    let path = hive_root()?.join("breakers.json");
    let val = read_json_capped(&path, MAX_JSON_BYTES, json!({ "breakers": {} }))?;
    parse_breakers_value(&val, &path)
}

fn write_breakers(map: &BTreeMap<String, AgentBreaker>) -> Result<(), String> {
    let path = hive_root()?.join("breakers.json");
    write_json_atomic(&path, &json!({ "breakers": map }), MAX_JSON_BYTES)
}

/// Returns IDs of agents/providers whose circuit breaker is currently `open`.
/// Used by `router.rs` to automatically fail over to healthy providers.
pub fn open_breaker_ids() -> Vec<String> {
    let Ok(map) = read_breakers() else {
        return Vec::new();
    };
    let now = now_epoch_ms();
    map.into_values()
        .filter(|b| eval_effective_state(b, now) == BreakerState::Open)
        .map(|b| b.agent_id)
        .collect()
}

/// Returns remaining cooldown seconds if `agent_id`'s circuit breaker is currently `open`.
pub fn open_breaker_cooldown_secs(agent_id: &str) -> Option<u64> {
    let map = read_breakers().ok()?;
    let b = map.get(agent_id)?;
    let now = now_epoch_ms();
    if eval_effective_state(b, now) != BreakerState::Open {
        return None;
    }
    let opened = b.opened_at_ms?;
    let remain_ms = opened.saturating_add(b.cooldown_ms).saturating_sub(now);
    Some(remain_ms.div_ceil(1000).max(1))
}

#[tauri::command]
pub fn harness_breaker_status(
    lock: State<'_, GovernorLock>,
    agent_id: Option<String>,
) -> Result<Vec<AgentBreaker>, String> {
    let _g = lock.0.lock().map_err(|_| "governor lock poisoned")?;
    let now = now_epoch_ms();
    let map = read_breakers()?;
    let filter = agent_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    Ok(map
        .into_values()
        .filter(|b| filter.as_deref().is_none_or(|id| b.agent_id == id))
        .map(|mut b| {
            b.state = eval_effective_state(&b, now);
            b
        })
        .collect())
}

/// Shared Rust helper so both Tauri IPC and `runner.rs` update the circuit breaker atomically.
pub fn record_breaker_internal(
    agent_id: &str,
    ok: bool,
    max_failures: Option<u32>,
    cooldown_ms: Option<u64>,
) -> Result<AgentBreaker, String> {
    if !valid_id(agent_id) {
        return Err("invalid agent_id".to_string());
    }
    let mut map = read_breakers()?;
    let (updated, event_kind) = apply_outcome(
        map.remove(agent_id),
        agent_id,
        ok,
        max_failures.unwrap_or(DEFAULT_MAX_FAILURES),
        cooldown_ms.unwrap_or(DEFAULT_COOLDOWN_MS),
        now_epoch_ms(),
    );
    map.insert(agent_id.to_string(), updated.clone());
    write_breakers(&map)?;
    if let Some(ev) = event_kind {
        crate::events::publish(
            ev,
            agent_id,
            json!({
                "agentId": agent_id,
                "state": updated.state,
                "consecutiveFailures": updated.consecutive_failures,
            }),
        );
        crate::audit::record_event(
            "governor",
            ev,
            agent_id,
            json!({ "consecutiveFailures": updated.consecutive_failures }),
        );
    }
    Ok(updated)
}

#[tauri::command]
pub fn harness_breaker_record(
    lock: State<'_, GovernorLock>,
    agent_id: String,
    ok: bool,
    max_failures: Option<u32>,
    cooldown_ms: Option<u64>,
) -> Result<AgentBreaker, String> {
    let _g = lock.0.lock().map_err(|_| "governor lock poisoned")?;
    record_breaker_internal(&agent_id, ok, max_failures, cooldown_ms)
}

#[tauri::command]
pub fn harness_breaker_reset(
    lock: State<'_, GovernorLock>,
    agent_id: String,
) -> Result<bool, String> {
    if !valid_id(&agent_id) {
        return Err("invalid agent_id".to_string());
    }
    let _g = lock.0.lock().map_err(|_| "governor lock poisoned")?;
    let mut map = read_breakers()?;
    let removed = map.remove(&agent_id).is_some();
    if removed {
        write_breakers(&map)?;
    }
    Ok(removed)
}

// ---------------------------------------------------------------------------
// 2. Harness² Experience Reflections (compact persistent lessons)
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReflectionEntry {
    pub id: String,
    pub task_id: String,
    pub agent_id: String,
    pub domain: String,
    pub outcome: String,
    pub lesson: String,
    pub created_at: u64,
}

fn parse_reflections_value(
    val: &serde_json::Value,
    path: &Path,
) -> Result<Vec<ReflectionEntry>, String> {
    let arr = required_json_field(val, path, "reflections")?;
    serde_json::from_value(arr).map_err(|e| format!("corrupt reflections.json: {e}"))
}

fn read_reflections() -> Result<Vec<ReflectionEntry>, String> {
    let path = hive_root()?.join("reflections.json");
    let val = read_json_capped(&path, MAX_JSON_BYTES, json!({ "reflections": [] }))?;
    parse_reflections_value(&val, &path)
}

fn write_reflections(list: &[ReflectionEntry]) -> Result<(), String> {
    let path = hive_root()?.join("reflections.json");
    write_json_atomic(&path, &json!({ "reflections": list }), MAX_JSON_BYTES)
}

/// Corpus-aware BM25 scoring (`k1 = 1.5, b = 0.75`) so rare technical terms
/// (like `refname`, `E0425`, `CORS`) decisively outrank generic words (`fix`, `error`).
fn bm25_score_reflection(
    doc_text: &str,
    full_query: &str,
    query_tokens: &[String],
    idf_map: &std::collections::HashMap<String, f64>,
    avg_dl: f64,
) -> f64 {
    if query_tokens.is_empty() {
        return 1.0;
    }
    let words: Vec<&str> = doc_text
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
        .filter(|t| t.len() >= 2)
        .collect();
    let dl = words.len().max(1) as f64;
    let k1 = 1.5_f64;
    let b = 0.75_f64;

    let mut score = if doc_text.contains(full_query) { 2.5 } else { 0.0 };
    for tok in query_tokens {
        let tf = words.iter().filter(|w| **w == tok.as_str()).count() as f64;
        if tf > 0.0 {
            let idf = idf_map.get(tok).copied().unwrap_or(1.0);
            let denom = tf + k1 * (1.0 - b + b * (dl / avg_dl.max(1.0)));
            score += idf * ((tf * (k1 + 1.0)) / denom);
        } else if doc_text.contains(tok.as_str()) {
            // Partial substring fallback for hyphenated identifiers.
            score += idf_map.get(tok).copied().unwrap_or(1.0) * 0.4;
        }
    }
    score
}

fn filter_reflections(
    list: Vec<ReflectionEntry>,
    query: Option<&str>,
    domain: Option<&str>,
    limit: usize,
) -> Vec<ReflectionEntry> {
    let q = query.map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());
    let d = domain.map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());
    let tokens: Vec<String> = q
        .as_deref()
        .map(|s| {
            let mut uniq = Vec::new();
            for t in s
                .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
                .filter(|t| t.len() >= 2)
            {
                let owned = t.to_string();
                if !uniq.contains(&owned) {
                    uniq.push(owned);
                }
            }
            uniq
        })
        .unwrap_or_default();

    let domain_filtered: Vec<(usize, ReflectionEntry)> = list
        .into_iter()
        .enumerate()
        .filter(|(_, r)| {
            d.as_deref()
                .is_none_or(|dom| r.domain.to_ascii_lowercase() == dom)
        })
        .collect();

    let Some(full) = q.as_deref() else {
        return domain_filtered
            .into_iter()
            .rev()
            .take(limit.clamp(1, 50))
            .map(|(_, r)| r)
            .collect();
    };

    let docs: Vec<String> = domain_filtered
        .iter()
        .map(|(_, r)| {
            format!("{} {} {}", r.lesson, r.domain, r.outcome).to_ascii_lowercase()
        })
        .collect();
    let n_docs = docs.len().max(1) as f64;
    let avg_dl = docs
        .iter()
        .map(|doc| {
            doc.split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
                .filter(|t| t.len() >= 2)
                .count() as f64
        })
        .sum::<f64>()
        / n_docs;

    let mut idf_map = std::collections::HashMap::new();
    for tok in &tokens {
        let df = docs.iter().filter(|doc| doc.contains(tok.as_str())).count() as f64;
        let idf = ((n_docs - df + 0.5) / (df + 0.5) + 1.0).ln();
        idf_map.insert(tok.clone(), idf.max(0.1));
    }

    let mut scored: Vec<(f64, usize, ReflectionEntry)> = domain_filtered
        .into_iter()
        .zip(docs.iter())
        .filter_map(|((idx, r), doc)| {
            let s = bm25_score_reflection(doc, full, &tokens, &idf_map, avg_dl);
            if s > 0.0 {
                Some((s, idx, r))
            } else {
                None
            }
        })
        .collect();

    // Highest BM25 score first; break ties by newest entry (higher index).
    scored.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.1.cmp(&a.1))
    });
    scored
        .into_iter()
        .take(limit.clamp(1, 50))
        .map(|(_, _, r)| r)
        .collect()
}

/// Shared Rust helper usable from both Tauri IPC and the `ox-ctx` MCP binary.
pub fn add_reflection_internal(
    task_id: &str,
    agent_id: &str,
    domain: &str,
    outcome: &str,
    lesson: &str,
) -> Result<ReflectionEntry, String> {
    if !valid_id(task_id) || !valid_id(agent_id) {
        return Err("invalid task_id or agent_id".to_string());
    }
    let clean_lesson: String = lesson.trim().chars().take(500).collect();
    if clean_lesson.is_empty() {
        return Err("lesson is required".to_string());
    }
    let ts = now_epoch_ms();
    let seq = REFLECT_SEQ.fetch_add(1, Ordering::Relaxed);
    let entry = ReflectionEntry {
        id: format!("ref-{ts}-{seq}"),
        task_id: task_id.to_string(),
        agent_id: agent_id.to_string(),
        domain: domain.trim().chars().take(48).collect(),
        outcome: outcome.trim().chars().take(32).collect(),
        lesson: clean_lesson,
        created_at: ts,
    };
    let mut list = read_reflections()?;
    list.push(entry.clone());
    if list.len() > MAX_REFLECTIONS {
        let drop_n = list.len() - MAX_REFLECTIONS;
        list.drain(0..drop_n);
    }
    write_reflections(&list)?;
    Ok(entry)
}

/// Shared Rust helper usable from both Tauri IPC and the `ox-ctx` MCP binary.
pub fn search_reflections_internal(
    query: Option<&str>,
    domain: Option<&str>,
    limit: usize,
) -> Result<Vec<ReflectionEntry>, String> {
    let list = read_reflections()?;
    Ok(filter_reflections(list, query, domain, limit))
}

#[tauri::command]
pub fn harness_reflection_add(
    lock: State<'_, GovernorLock>,
    task_id: String,
    agent_id: String,
    domain: String,
    outcome: String,
    lesson: String,
) -> Result<ReflectionEntry, String> {
    let _g = lock.0.lock().map_err(|_| "governor lock poisoned")?;
    add_reflection_internal(&task_id, &agent_id, &domain, &outcome, &lesson)
}

#[tauri::command]
pub fn harness_reflection_search(
    lock: State<'_, GovernorLock>,
    query: Option<String>,
    domain: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<ReflectionEntry>, String> {
    let _g = lock.0.lock().map_err(|_| "governor lock poisoned")?;
    search_reflections_internal(query.as_deref(), domain.as_deref(), limit.unwrap_or(10))
}

// ---------------------------------------------------------------------------
// 3. Budget Enforcement Preflight
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BudgetCheckResult {
    pub allowed: bool,
    pub status: &'static str,
    pub remaining_turns: i64,
    pub remaining_minutes: f64,
    pub remaining_cost_usd: f64,
    pub reason: String,
}

fn evaluate_budget(
    max_turns: i64,
    max_minutes: f64,
    max_cost_usd: f64,
    used_turns: i64,
    used_minutes: f64,
    used_cost_usd: f64,
) -> BudgetCheckResult {
    let rem_turns = max_turns - used_turns;
    let rem_min = max_minutes - used_minutes;
    let rem_cost = max_cost_usd - used_cost_usd;

    if rem_turns <= 0 {
        return BudgetCheckResult {
            allowed: false,
            status: "exceeded",
            remaining_turns: rem_turns,
            remaining_minutes: rem_min,
            remaining_cost_usd: rem_cost,
            reason: format!("turn budget exceeded ({used_turns}/{max_turns})"),
        };
    }
    if rem_min <= 0.0 {
        return BudgetCheckResult {
            allowed: false,
            status: "exceeded",
            remaining_turns: rem_turns,
            remaining_minutes: rem_min,
            remaining_cost_usd: rem_cost,
            reason: format!("time budget exceeded ({used_minutes:.1}/{max_minutes:.1}m)"),
        };
    }
    if rem_cost <= 0.0 {
        return BudgetCheckResult {
            allowed: false,
            status: "exceeded",
            remaining_turns: rem_turns,
            remaining_minutes: rem_min,
            remaining_cost_usd: rem_cost,
            reason: format!("cost budget exceeded (${used_cost_usd:.2}/${max_cost_usd:.2})"),
        };
    }

    let warn = (rem_turns as f64 / max_turns.max(1) as f64) <= 0.2
        || (rem_min / max_minutes.max(0.1)) <= 0.2
        || (rem_cost / max_cost_usd.max(0.01)) <= 0.2;

    BudgetCheckResult {
        allowed: true,
        status: if warn { "warn" } else { "ok" },
        remaining_turns: rem_turns,
        remaining_minutes: rem_min,
        remaining_cost_usd: rem_cost,
        reason: if warn {
            "approaching budget limit (>=80% used)".to_string()
        } else {
            "within budget".to_string()
        },
    }
}

fn parse_budget_values(
    val: &serde_json::Value,
    path: &Path,
) -> Result<(i64, f64, f64), String> {
    let object = require_json_object(val, path)?;
    let max_turns = match object.get("maxTurns") {
        None => 40,
        Some(v) => v.as_i64().ok_or_else(|| {
            format!(
                "corrupt budgets.json: \"maxTurns\" must be a number (in {})",
                path.display()
            )
        })?,
    };
    let max_minutes = match object.get("maxMinutes") {
        None => 30.0,
        Some(v) => v.as_f64().ok_or_else(|| {
            format!(
                "corrupt budgets.json: \"maxMinutes\" must be a number (in {})",
                path.display()
            )
        })?,
    };
    let max_cost_usd = match object.get("maxCostUsd") {
        None => 5.0,
        Some(v) => v.as_f64().ok_or_else(|| {
            format!(
                "corrupt budgets.json: \"maxCostUsd\" must be a number (in {})",
                path.display()
            )
        })?,
    };
    Ok((max_turns, max_minutes, max_cost_usd))
}

#[tauri::command]
pub fn harness_budget_check(
    used_turns: i64,
    used_minutes: f64,
    used_cost_usd: f64,
) -> Result<BudgetCheckResult, String> {
    let path = hive_root()?.join("budgets.json");
    let val = read_json_capped(
        &path,
        MAX_JSON_BYTES,
        json!({ "maxTurns": 40, "maxMinutes": 30.0, "maxCostUsd": 5.0 }),
    )?;
    let (max_turns, max_minutes, max_cost_usd) = parse_budget_values(&val, &path)?;
    Ok(evaluate_budget(
        max_turns,
        max_minutes,
        max_cost_usd,
        used_turns.max(0),
        used_minutes.max(0.0),
        used_cost_usd.max(0.0),
    ))
}

// ---------------------------------------------------------------------------
// 4. Local Agent CLI Readiness Probe
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    pub name: &'static str,
    pub available: bool,
}

fn cli_available(bin: &str) -> bool {
    Command::new(bin)
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok()
}

// ---------------------------------------------------------------------------
// Contrastive Propose -> Probe -> Compose (inspired by google-research/harness2)
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CandidateProbe {
    pub id: String,
    pub pass_rate_pct: f32,
    pub duration_ms: u64,
    pub cost_usd: f64,
    #[serde(default)]
    pub note: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContrastiveDecision {
    pub winner_id: Option<String>,
    pub improved: bool,
    pub pass_rate_delta_pct: f32,
    pub cost_delta_usd: f64,
    pub reason: String,
}

/// Keeps a candidate ONLY when it strictly beats baseline pass rate (or ties
/// pass rate at meaningfully lower cost/duration). Regressions are always rejected.
#[tauri::command]
pub fn harness_contrastive_select(
    baseline: CandidateProbe,
    candidates: Vec<CandidateProbe>,
) -> ContrastiveDecision {
    let mut best: Option<&CandidateProbe> = None;
    for c in &candidates {
        if !c.pass_rate_pct.is_finite() || !c.cost_usd.is_finite() {
            continue;
        }
        let strictly_higher_pass = c.pass_rate_pct > baseline.pass_rate_pct + 0.01;
        let same_pass_cheaper = (c.pass_rate_pct - baseline.pass_rate_pct).abs() <= 0.01
            && (c.cost_usd + 1e-6 < baseline.cost_usd
                || ((c.cost_usd - baseline.cost_usd).abs() <= 1e-6
                    && c.duration_ms < baseline.duration_ms));
        if !strictly_higher_pass && !same_pass_cheaper {
            continue;
        }
        let replace = match best {
            None => true,
            Some(cur) => {
                c.pass_rate_pct > cur.pass_rate_pct + 0.01
                    || ((c.pass_rate_pct - cur.pass_rate_pct).abs() <= 0.01
                        && (c.cost_usd + 1e-6 < cur.cost_usd
                            || ((c.cost_usd - cur.cost_usd).abs() <= 1e-6
                                && c.duration_ms < cur.duration_ms)))
            }
        };
        if replace {
            best = Some(c);
        }
    }

    match best {
        Some(w) => ContrastiveDecision {
            winner_id: Some(w.id.clone()),
            improved: true,
            pass_rate_delta_pct: w.pass_rate_pct - baseline.pass_rate_pct,
            cost_delta_usd: w.cost_usd - baseline.cost_usd,
            reason: format!(
                "selected '{}' (pass delta {:+.1}%, cost delta {:+.4} USD)",
                w.id,
                w.pass_rate_pct - baseline.pass_rate_pct,
                w.cost_usd - baseline.cost_usd
            ),
        },
        None => ContrastiveDecision {
            winner_id: None,
            improved: false,
            pass_rate_delta_pct: 0.0,
            cost_delta_usd: 0.0,
            reason: "no candidate beat baseline; keeping baseline".to_string(),
        },
    }
}

#[tauri::command]
pub fn harness_cli_status() -> Vec<CliStatus> {
    ["claude", "codex", "gemini", "opencode", "git", "cargo", "node", "python3"]
        .into_iter()
        .map(|name| CliStatus {
            name,
            available: cli_available(name),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn circuit_breaker_trips_cools_down_and_recovers() {
        let (b1, ev1) = apply_outcome(None, "a1", false, 2, 10_000, 1_000);
        assert_eq!(b1.state, BreakerState::Closed);
        assert_eq!(b1.consecutive_failures, 1);
        assert_eq!(ev1, None);

        let (b2, ev2) = apply_outcome(Some(b1), "a1", false, 2, 10_000, 2_000);
        assert_eq!(b2.state, BreakerState::Open);
        assert_eq!(ev2, Some("breaker_tripped"));
        assert_eq!(eval_effective_state(&b2, 5_000), BreakerState::Open);
        assert_eq!(eval_effective_state(&b2, 12_001), BreakerState::HalfOpen);

        let (b3, ev3) = apply_outcome(Some(b2), "a1", true, 2, 10_000, 12_500);
        assert_eq!(b3.state, BreakerState::Closed);
        assert_eq!(b3.consecutive_failures, 0);
        assert_eq!(ev3, Some("breaker_recovered"));
    }

    #[test]
    fn reflection_filter_matches_domain_and_query() {
        let entries = vec![
            ReflectionEntry {
                id: "1".into(),
                task_id: "t1".into(),
                agent_id: "a".into(),
                domain: "rust".into(),
                outcome: "win".into(),
                lesson: "Check git stash create exit status before falling back".into(),
                created_at: 1,
            },
            ReflectionEntry {
                id: "2".into(),
                task_id: "t2".into(),
                agent_id: "a".into(),
                domain: "rust".into(),
                outcome: "win".into(),
                lesson: "Unrelated note about css padding".into(),
                created_at: 2,
            },
        ];
        let mut entries = entries;
        entries.push(ReflectionEntry {
            id: "3".into(),
            task_id: "t3".into(),
            agent_id: "a".into(),
            domain: "git".into(),
            outcome: "win".into(),
            lesson: "Check git stash create exit status before falling back".into(),
            created_at: 3,
        });
        let hits = filter_reflections(entries, Some("stash exit"), Some("rust"), 5);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "1");
    }

    #[test]
    fn contrastive_select_rejects_regressions_and_picks_best_improvement() {
        let base = CandidateProbe {
            id: "base".into(),
            pass_rate_pct: 80.0,
            duration_ms: 1000,
            cost_usd: 0.20,
            note: String::new(),
        };
        let regress = CandidateProbe {
            id: "regress".into(),
            pass_rate_pct: 70.0,
            duration_ms: 200,
            cost_usd: 0.05,
            note: String::new(),
        };
        let better = CandidateProbe {
            id: "better".into(),
            pass_rate_pct: 90.0,
            duration_ms: 1200,
            cost_usd: 0.25,
            note: String::new(),
        };
        let dec = harness_contrastive_select(base.clone(), vec![regress.clone(), better]);
        assert!(dec.improved);
        assert_eq!(dec.winner_id.as_deref(), Some("better"));

        let no_win = harness_contrastive_select(base, vec![regress]);
        assert!(!no_win.improved);
        assert_eq!(no_win.winner_id, None);
    }

    #[test]
    fn reflection_filter_ranks_multi_token_matches_by_relevance() {
        let list = vec![
            ReflectionEntry {
                id: "1".into(),
                task_id: "t1".into(),
                agent_id: "a".into(),
                domain: "git".into(),
                outcome: "fixed".into(),
                lesson: "Use %(refname) instead of %(refname:short) for custom refs".into(),
                created_at: 1,
            },
            ReflectionEntry {
                id: "2".into(),
                task_id: "t2".into(),
                agent_id: "a".into(),
                domain: "rust".into(),
                outcome: "fixed".into(),
                lesson: "Pass secret-tool password via stdin".into(),
                created_at: 2,
            },
        ];
        let hits = filter_reflections(list, Some("refname"), Some("git"), 5);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "1");
    }

    #[test]
    fn corrupt_json_shapes_fail_loudly_instead_of_resetting() {
        let path = Path::new("state.json");

        // Valid JSON, wrong root type: must error, never become empty defaults.
        for wrong in [json!([]), json!("oops"), json!(42), json!(null)] {
            assert!(parse_breakers_value(&wrong, path).is_err(), "breakers accepted {wrong}");
            assert!(parse_reflections_value(&wrong, path).is_err(), "reflections accepted {wrong}");
            assert!(parse_budget_values(&wrong, path).is_err(), "budgets accepted {wrong}");
        }

        // Present file with the wrapper key missing must error too.
        assert!(parse_breakers_value(&json!({}), path).is_err());
        assert!(parse_reflections_value(&json!({}), path).is_err());

        // Wrong field/container types inside a valid object must error.
        assert!(parse_breakers_value(&json!({ "breakers": [] }), path).is_err());
        assert!(parse_reflections_value(&json!({ "reflections": {} }), path).is_err());
        assert!(parse_budget_values(&json!({ "maxTurns": "many" }), path).is_err());
        assert!(parse_budget_values(&json!({ "maxMinutes": [] }), path).is_err());
        assert!(parse_budget_values(&json!({ "maxCostUsd": {} }), path).is_err());

        // Well-formed state still parses; missing budget fields keep defaults.
        assert!(parse_breakers_value(&json!({ "breakers": {} }), path).is_ok());
        assert!(parse_reflections_value(&json!({ "reflections": [] }), path).is_ok());
        assert_eq!(
            parse_budget_values(&json!({}), path).unwrap(),
            (40, 30.0, 5.0)
        );
        assert_eq!(
            parse_budget_values(
                &json!({ "maxTurns": 9, "maxMinutes": 12, "maxCostUsd": 2.5 }),
                path
            )
            .unwrap(),
            (9, 12.0, 2.5)
        );
    }

    #[test]
    fn budget_check_returns_ok_warn_and_exceeded() {
        let ok = evaluate_budget(40, 30.0, 5.0, 10, 5.0, 1.0);
        assert!(ok.allowed);
        assert_eq!(ok.status, "ok");

        let warn = evaluate_budget(40, 30.0, 5.0, 35, 5.0, 1.0);
        assert!(warn.allowed);
        assert_eq!(warn.status, "warn");

        let over = evaluate_budget(40, 30.0, 5.0, 40, 5.0, 1.0);
        assert!(!over.allowed);
        assert_eq!(over.status, "exceeded");
    }
}

#[cfg(test)]
mod spam_tests {
    use super::*;

    #[test]
    fn breaker_spam_cannot_skip_cooldown_or_get_stuck() {
        // Trip the breaker with 3 consecutive failures.
        let (b0, _) = apply_outcome(None, "spam", false, 3, 5_000, 1_000);
        let (b1, _) = apply_outcome(Some(b0), "spam", false, 3, 5_000, 2_000);
        let (b2, ev2) = apply_outcome(Some(b1), "spam", false, 3, 5_000, 3_000);
        assert_eq!(b2.state, BreakerState::Open);
        assert_eq!(ev2, Some("breaker_tripped"));
        let opened = b2.opened_at_ms.unwrap();

        // Spam alternating successes/failures during the cooldown window:
        // a pre-cooldown success must NOT recover the breaker.
        let mut b = b2;
        for i in 0..1_000u64 {
            let now = 4_000 + i; // still < opened + cooldown (8_000)
            let (next, ev) = apply_outcome(Some(b), "spam", i % 2 == 0, 3, 5_000, now);
            assert!(matches!(
                next.state,
                BreakerState::Closed | BreakerState::Open | BreakerState::HalfOpen
            ));
            assert_eq!(
                next.opened_at_ms.is_some(),
                matches!(next.state, BreakerState::Open),
                "opened_at_ms must be Some iff Open"
            );
            if i % 2 == 0 {
                assert_eq!(next.state, BreakerState::Open, "pre-cooldown success closed breaker");
                assert_eq!(ev, None, "pre-cooldown success emitted recovery");
            }
            b = next;
        }

        // Failures during cooldown re-stamp opened_at (cooldown restarts on each
        // failure), so recover against the *latest* stamp.
        let last_opened = b.opened_at_ms.expect("still open before recovery");
        assert!(last_opened >= opened, "opened_at moved backwards");
        let (b3, ev3) = apply_outcome(Some(b), "spam", true, 3, 5_000, last_opened + 5_000);
        assert_eq!(b3.state, BreakerState::Closed);
        assert_eq!(b3.consecutive_failures, 0);
        assert_eq!(ev3, Some("breaker_recovered"));
        assert_eq!(b3.opened_at_ms, None);

        // Long alternating spam: invariants hold every step, never stuck Open.
        let mut b = b3;
        for i in 0..10_000u64 {
            let now = 100_000 + i * 2;
            let (next, _) = apply_outcome(Some(b), "spam", i % 2 == 0, 3, 5_000, now);
            assert!(matches!(
                next.state,
                BreakerState::Closed | BreakerState::Open | BreakerState::HalfOpen
            ));
            assert!(next.consecutive_failures <= 3, "failures leaked: {}", next.consecutive_failures);
            assert_eq!(
                next.opened_at_ms.is_some(),
                matches!(next.state, BreakerState::Open)
            );
            b = next;
        }
        assert_ne!(b.state, BreakerState::Open, "stuck open after cooldown + success");
    }

    #[test]
    fn bm25_hits_10_of_10_committed_reflection_benchmark_cases() {
        // Issue #104: end-to-end Rust parity against evals/reflection_cases.json.
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../evals/reflection_cases.json");
        let raw = std::fs::read_to_string(&path).expect("read reflection_cases.json");
        let doc: serde_json::Value = serde_json::from_str(&raw).expect("parse reflection_cases.json");
        let cases = doc
            .get("cases")
            .and_then(|v| v.as_array())
            .expect("cases array");
        assert_eq!(cases.len(), 10, "expected 10 benchmark cases");

        let mut hits = 0usize;
        for case in cases {
            let cid = case["id"].as_str().unwrap_or("?");
            let domain = case["domain"].as_str().unwrap();
            let query = case["query"].as_str().unwrap();
            let expected = case["expectedLessonId"].as_str().unwrap();
            let corpus: Vec<ReflectionEntry> =
                serde_json::from_value(case["reflections"].clone()).expect("parse reflections");
            let ranked = filter_reflections(corpus, Some(query), Some(domain), 5);
            let top_id = ranked.first().map(|r| r.id.as_str());
            assert_eq!(top_id, Some(expected), "case {cid} top-1 mismatch");
            hits += 1;
        }
        assert_eq!(hits, 10);
    }
}
