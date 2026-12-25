use crate::context::{ox_repo_map, ox_symbol_search, ox_trim_output};
use crate::util::{hive_root, now_epoch_ms, read_json_capped, required_json_field, write_json_atomic};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Instant;
use tauri::State;

const MAX_HISTORY: usize = 50;
const MAX_HISTORY_BYTES: u64 = 2 * 1024 * 1024;
static EVAL_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
pub struct EvalsLock(Mutex<()>);

fn history_path() -> Result<PathBuf, String> {
    Ok(hive_root()?.join("eval-history.json"))
}

fn read_history() -> Result<Vec<EvalRun>, String> {
    let path = history_path()?;
    let val = read_json_capped(&path, MAX_HISTORY_BYTES, json!({ "runs": [] }))?;
    let arr = required_json_field(&val, &path, "runs")?;
    serde_json::from_value(arr).map_err(|e| format!("invalid eval runs: {e}"))
}

fn write_history(runs: &[EvalRun]) -> Result<(), String> {
    write_json_atomic(&history_path()?, &json!({ "runs": runs }), MAX_HISTORY_BYTES)
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EvalCaseResult {
    pub name: String,
    pub ok: bool,
    pub duration_ms: u64,
    pub detail: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EvalRun {
    pub id: String,
    pub label: String,
    pub repo_cwd: String,
    pub ran_at: u64,
    pub passed: usize,
    pub total: usize,
    pub pass_rate_pct: f32,
    pub duration_ms: u64,
    pub repo_map_bytes: usize,
    pub trim_saved_pct: f32,
    pub cases: Vec<EvalCaseResult>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EvalComparison {
    pub base_id: String,
    pub candidate_id: String,
    pub pass_rate_delta_pct: f32,
    pub duration_delta_ms: i64,
    pub repo_map_bytes_delta: i64,
    pub trim_saved_delta_pct: f32,
}

fn compute_comparison(base: &EvalRun, cand: &EvalRun) -> EvalComparison {
    EvalComparison {
        base_id: base.id.clone(),
        candidate_id: cand.id.clone(),
        pass_rate_delta_pct: cand.pass_rate_pct - base.pass_rate_pct,
        duration_delta_ms: cand.duration_ms as i64 - base.duration_ms as i64,
        repo_map_bytes_delta: cand.repo_map_bytes as i64 - base.repo_map_bytes as i64,
        trim_saved_delta_pct: cand.trim_saved_pct - base.trim_saved_pct,
    }
}

/// Runs the built-in KOVA AGENT harness benchmark suite on a repo directory
/// and persists the run to `<hive>/eval-history.json` (last 50 runs).
#[tauri::command]
pub fn evals_run(
    lock: State<'_, EvalsLock>,
    repo_cwd: Option<String>,
    label: Option<String>,
) -> Result<EvalRun, String> {
    let run_start = Instant::now();
    let dir = if let Some(ref raw) = repo_cwd {
        fs::canonicalize(raw.trim()).map_err(|e| format!("invalid repo_cwd: {e}"))?
    } else {
        std::env::current_dir().map_err(|e| format!("cwd error: {e}"))?
    };
    let dir_str = dir.to_string_lossy().to_string();

    let mut cases = Vec::new();

    // Case 1: Deterministic Repo Map generation
    let t0 = Instant::now();
    let map_res = ox_repo_map(Some(dir_str.clone()), Some(12 * 1024));
    let (map_bytes, map_ok, map_detail) = match map_res {
        Ok(m) => (
            m.bytes,
            m.files_scanned > 0,
            format!("{} files, {} bytes{}", m.files_scanned, m.bytes, if m.truncated { " (capped)" } else { "" }),
        ),
        Err(e) => (0, false, e),
    };
    cases.push(EvalCaseResult {
        name: "repo_map".to_string(),
        ok: map_ok,
        duration_ms: t0.elapsed().as_millis() as u64,
        detail: map_detail,
    });

    // Case 2: Log Trimmer token-savings benchmark
    let t1 = Instant::now();
    let noisy = format!(
        "{}\n\x1b[31merror[E0425]: cannot find value `x`\x1b[0m\n{}",
        "Compiling dep v1.0.0\n".repeat(40),
        "warning: unused variable\n".repeat(25)
    );
    let trim = ox_trim_output(noisy, Some(25));
    cases.push(EvalCaseResult {
        name: "trim_output".to_string(),
        ok: trim.saved_pct >= 50.0 && !trim.output.contains("\x1b["),
        duration_ms: t1.elapsed().as_millis() as u64,
        detail: format!("saved {:.1}% ({} -> {} bytes)", trim.saved_pct, trim.original_bytes, trim.trimmed_bytes),
    });

    // Case 3: Bounded symbol search speed
    let t2 = Instant::now();
    let sym_res = ox_symbol_search("fn".to_string(), Some(dir_str.clone()));
    let (sym_ok, sym_detail) = match sym_res {
        Ok(hits) => (true, format!("{} hit(s)", hits.len())),
        Err(e) => (false, e),
    };
    cases.push(EvalCaseResult {
        name: "symbol_search".to_string(),
        ok: sym_ok,
        duration_ms: t2.elapsed().as_millis() as u64,
        detail: sym_detail,
    });

    let passed = cases.iter().filter(|c| c.ok).count();
    let total = cases.len();
    let pass_rate_pct = if total == 0 {
        0.0
    } else {
        (passed as f32 / total as f32) * 100.0
    };

    let seq = EVAL_SEQ.fetch_add(1, Ordering::Relaxed);
    let run = EvalRun {
        id: format!("eval-{}-{seq}", now_epoch_ms()),
        label: label
            .map(|s| s.trim().chars().take(64).collect())
            .filter(|s: &String| !s.is_empty())
            .unwrap_or_else(|| "default".to_string()),
        repo_cwd: dir_str,
        ran_at: now_epoch_ms(),
        passed,
        total,
        pass_rate_pct,
        duration_ms: run_start.elapsed().as_millis() as u64,
        repo_map_bytes: map_bytes,
        trim_saved_pct: trim.saved_pct,
        cases,
    };

    let _g = lock.0.lock().map_err(|_| "evals lock poisoned")?;
    let mut history = read_history()?;
    history.push(run.clone());
    if history.len() > MAX_HISTORY {
        let drop_n = history.len() - MAX_HISTORY;
        history.drain(0..drop_n);
    }
    write_history(&history)?;

    Ok(run)
}

#[tauri::command]
pub fn evals_history(lock: State<'_, EvalsLock>) -> Result<Vec<EvalRun>, String> {
    let _g = lock.0.lock().map_err(|_| "evals lock poisoned")?;
    let mut runs = read_history()?;
    runs.reverse();
    Ok(runs)
}

#[tauri::command]
pub fn evals_compare(
    lock: State<'_, EvalsLock>,
    base_id: String,
    candidate_id: String,
) -> Result<EvalComparison, String> {
    let _g = lock.0.lock().map_err(|_| "evals lock poisoned")?;
    let runs = read_history()?;
    let base = runs
        .iter()
        .find(|r| r.id == base_id)
        .ok_or_else(|| format!("base eval run not found: {base_id}"))?;
    let cand = runs
        .iter()
        .find(|r| r.id == candidate_id)
        .ok_or_else(|| format!("candidate eval run not found: {candidate_id}"))?;
    Ok(compute_comparison(base, cand))
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ContextBenchmark {
    pub repo_cwd: String,
    pub files_scanned: usize,
    pub repo_map_bytes: usize,
    pub first_call_ms: u64,
    pub cached_call_ms: u64,
    pub second_call_was_cached: bool,
    pub trim_saved_pct: f32,
    pub outline_bytes: usize,
    pub outline_saved_pct: f32,
    pub outline_first_call_ms: u64,
    pub outline_cached_call_ms: u64,
    pub outline_second_call_was_cached: bool,
    pub discovered_context_files: usize,
}

/// Measures real `ox_repo_map` cold vs cached latency, `ox_trim_output` token savings,
/// `ox_outline` compression on a representative file, and auto-discovered instruction files.
#[tauri::command]
pub fn evals_benchmark_context(repo_cwd: Option<String>) -> Result<ContextBenchmark, String> {
    let dir = if let Some(ref raw) = repo_cwd {
        fs::canonicalize(raw.trim()).map_err(|e| format!("invalid repo_cwd: {e}"))?
    } else {
        std::env::current_dir().map_err(|e| format!("cwd error: {e}"))?
    };
    let dir_str = dir.to_string_lossy().to_string();

    let t0 = Instant::now();
    let first = ox_repo_map(Some(dir_str.clone()), Some(12 * 1024))?;
    let first_call_ms = t0.elapsed().as_millis() as u64;

    let t1 = Instant::now();
    let second = ox_repo_map(Some(dir_str.clone()), Some(12 * 1024))?;
    let cached_call_ms = t1.elapsed().as_millis() as u64;

    let noisy = format!(
        "{}\n\x1b[31merror[E0425]: cannot find value `x`\x1b[0m\n{}",
        "Compiling dep v1.0.0\n".repeat(40),
        "warning: unused variable\n".repeat(25)
    );
    let trim = ox_trim_output(noisy, Some(25));

    // Measure cold vs cached outline latency and savings on the top PageRank file.
    let top_file = first
        .map
        .lines()
        .find(|line| !line.starts_with(' ') && !line.trim().is_empty())
        .map(|rel| rel.trim().to_string());
    let (
        outline_bytes,
        outline_saved_pct,
        outline_first_call_ms,
        outline_cached_call_ms,
        outline_second_call_was_cached,
    ) = if let Some(rel) = top_file {
        let to0 = Instant::now();
        let o1 = crate::context::ox_outline(rel.clone(), Some(dir_str.clone())).ok();
        let o_cold = to0.elapsed().as_millis() as u64;
        let to1 = Instant::now();
        let o2 = crate::context::ox_outline(rel, Some(dir_str.clone())).ok();
        let o_warm = to1.elapsed().as_millis() as u64;
        (
            o1.as_ref().map(|o| o.outline_bytes).unwrap_or(0),
            o1.as_ref().map(|o| o.saved_pct).unwrap_or(0.0),
            o_cold,
            o_warm,
            o2.map(|o| o.cached).unwrap_or(false),
        )
    } else {
        (0, 0.0, 0, 0, false)
    };

    let discovered_context_files = crate::context::ox_discover_context(Some(dir_str.clone()))
        .map(|d| d.files.len())
        .unwrap_or(0);

    Ok(ContextBenchmark {
        repo_cwd: dir_str,
        files_scanned: first.files_scanned,
        repo_map_bytes: first.bytes,
        first_call_ms,
        cached_call_ms,
        second_call_was_cached: second.cached,
        trim_saved_pct: trim.saved_pct,
        outline_bytes,
        outline_saved_pct,
        outline_first_call_ms,
        outline_cached_call_ms,
        outline_second_call_was_cached,
        discovered_context_files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(id: &str, pass: f32, ms: u64, bytes: usize, saved: f32) -> EvalRun {
        EvalRun {
            id: id.to_string(),
            label: "test".to_string(),
            repo_cwd: ".".to_string(),
            ran_at: 1,
            passed: 3,
            total: 3,
            pass_rate_pct: pass,
            duration_ms: ms,
            repo_map_bytes: bytes,
            trim_saved_pct: saved,
            cases: Vec::new(),
        }
    }

    #[test]
    fn compare_computes_exact_deltas() {
        let a = sample("a", 66.0, 200, 10_000, 50.0);
        let b = sample("b", 100.0, 150, 8_000, 72.5);
        let cmp = compute_comparison(&a, &b);
        assert_eq!(cmp.pass_rate_delta_pct, 34.0);
        assert_eq!(cmp.duration_delta_ms, -50);
        assert_eq!(cmp.repo_map_bytes_delta, -2_000);
        assert_eq!(cmp.trim_saved_delta_pct, 22.5);
    }
}
