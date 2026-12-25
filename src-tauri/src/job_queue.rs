//! Async Router / Worker Job Queue (inspired by DeepSeek `dsh-superagent-prototype`).
//!
//! SQLite-persisted (`jobs.db`) priority queue decoupling issue/task dispatch
//! from isolated worker execution. Supports atomic `claim_next`, bounded
//! retries, explicit cancellation, and automatic model-tier recommendation via
//! `router.rs`.

use crate::util::now_epoch_ms_i64;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

const MAX_JOBS_LIST: usize = 200;
const MAX_TITLE_CHARS: usize = 160;
const MAX_PROMPT_CHARS: usize = 4096;
const MAX_WEBHOOK_LABELS: usize = 32;
const MAX_LABEL_CHARS: usize = 64;

fn bound_labels(labels: Vec<String>) -> Vec<String> {
    labels
        .into_iter()
        .take(MAX_WEBHOOK_LABELS)
        .map(|s| {
            s.trim()
                .chars()
                .take(MAX_LABEL_CHARS)
                .collect::<String>()
                .to_ascii_lowercase()
        })
        .filter(|s| !s.is_empty())
        .collect()
}

fn prepare_webhook_job(
    workspace_id: &str,
    issue_number: u64,
    title: &str,
    body: &str,
    labels: Vec<String>,
    allowed_labels: Option<Vec<String>>,
) -> Result<Option<(String, String, i32)>, String> {
    if !valid_ws_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let allow = bound_labels(allowed_labels.unwrap_or_else(|| vec!["kova-auto".to_string()]));
    let clean_labels = bound_labels(labels);
    if !clean_labels.iter().any(|l| allow.contains(l)) {
        return Ok(None);
    }
    let priority = if clean_labels
        .iter()
        .any(|l| l == "bug" || l == "critical")
    {
        20
    } else {
        80
    };
    let bounded_title: String = title.trim().chars().take(MAX_TITLE_CHARS).collect();
    let job_title: String = format!("#{issue_number}: {bounded_title}")
        .chars()
        .take(MAX_TITLE_CHARS)
        .collect();
    let bounded_body: String = body.trim().chars().take(MAX_PROMPT_CHARS).collect();
    Ok(Some((job_title, bounded_body, priority)))
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkerJob {
    pub id: i64,
    pub workspace_id: String,
    pub title: String,
    pub prompt: String,
    pub status: String, // queued | running | completed | failed | cancelled
    pub priority: i32,
    pub attempts: i32,
    pub max_retries: i32,
    pub assigned_agent: Option<String>,
    pub routed_model: Option<String>,
    pub last_error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

pub struct JobQueueState(Mutex<Connection>);

fn jobs_db_path() -> Result<PathBuf, String> {
    let base = dirs::data_local_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| "Unable to locate data directory".to_string())?;
    let dir = base.join("kova-agent");
    fs::create_dir_all(&dir).map_err(|e| format!("jobs mkdir failed: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    Ok(dir.join("jobs.db"))
}

fn open_jobs_db(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| format!("jobs db open failed: {e}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         CREATE TABLE IF NOT EXISTS jobs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            workspace_id TEXT NOT NULL,
            title TEXT NOT NULL,
            prompt TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued',
            priority INTEGER NOT NULL DEFAULT 100,
            attempts INTEGER NOT NULL DEFAULT 0,
            max_retries INTEGER NOT NULL DEFAULT 2,
            assigned_agent TEXT,
            routed_model TEXT,
            last_error TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_jobs_ws_status ON jobs(workspace_id, status, priority, id);",
    )
    .map_err(|e| format!("jobs schema init failed: {e}"))?;
    Ok(conn)
}

fn valid_ws_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn row_to_job(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkerJob> {
    Ok(WorkerJob {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        title: row.get(2)?,
        prompt: row.get(3)?,
        status: row.get(4)?,
        priority: row.get(5)?,
        attempts: row.get(6)?,
        max_retries: row.get(7)?,
        assigned_agent: row.get(8)?,
        routed_model: row.get(9)?,
        last_error: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

/// Reads one job **only from the caller's workspace**. A row that belongs to
/// another workspace is reported exactly like a missing id, so job ids cannot be
/// probed across workspaces (Issue #188).
fn fetch_job(conn: &Connection, workspace_id: &str, id: i64) -> Result<WorkerJob, String> {
    conn.query_row(
        "SELECT id, workspace_id, title, prompt, status, priority, attempts, max_retries,
                assigned_agent, routed_model, last_error, created_at, updated_at
         FROM jobs WHERE id = ?1 AND workspace_id = ?2",
        params![id, workspace_id],
        row_to_job,
    )
    .map_err(|e| format!("job {id} not found: {e}"))
}

fn enqueue_in_conn(
    conn: &Connection,
    workspace_id: &str,
    title: &str,
    prompt: &str,
    priority: i32,
    max_retries: i32,
    routed_model: Option<&str>,
) -> Result<WorkerJob, String> {
    if !valid_ws_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let clean_title: String = title.trim().chars().take(MAX_TITLE_CHARS).collect();
    let clean_prompt: String = prompt.trim().chars().take(MAX_PROMPT_CHARS).collect();
    if clean_title.is_empty() || clean_prompt.is_empty() {
        return Err("title and prompt are required".to_string());
    }
    let now = now_epoch_ms_i64();
    let retries = max_retries.clamp(0, 5);
    conn.execute(
        "INSERT INTO jobs (workspace_id, title, prompt, status, priority, attempts, max_retries, routed_model, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'queued', ?4, 0, ?5, ?6, ?7, ?7)",
        params![workspace_id, clean_title, clean_prompt, priority, retries, routed_model, now],
    )
    .map_err(|e| format!("job enqueue failed: {e}"))?;
    fetch_job(conn, workspace_id, conn.last_insert_rowid())
}

fn claim_next_in_conn(
    conn: &Connection,
    workspace_id: &str,
    agent_id: &str,
) -> Result<Option<WorkerJob>, String> {
    if !valid_ws_id(workspace_id) || agent_id.trim().is_empty() {
        return Err("invalid workspace_id or agent_id".to_string());
    }
    let next_id: Option<i64> = conn
        .query_row(
            "SELECT id FROM jobs
             WHERE workspace_id = ?1 AND status = 'queued'
             ORDER BY priority ASC, id ASC
             LIMIT 1",
            params![workspace_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("job query failed: {e}"))?;

    let Some(id) = next_id else {
        return Ok(None);
    };
    let now = now_epoch_ms_i64();
    let updated = conn
        .execute(
            "UPDATE jobs
             SET status = 'running', assigned_agent = ?1, attempts = attempts + 1, updated_at = ?2
             WHERE id = ?3 AND status = 'queued'",
            params![agent_id.trim(), now, id],
        )
        .map_err(|e| format!("job claim failed: {e}"))?;
    if updated == 0 {
        return Ok(None);
    }
    fetch_job(conn, workspace_id, id).map(Some)
}

fn fail_in_conn(
    conn: &Connection,
    workspace_id: &str,
    id: i64,
    error: &str,
) -> Result<WorkerJob, String> {
    let job = fetch_job(conn, workspace_id, id)?;
    if job.status != "running" {
        return Err(format!("job {id} is not running (status: {})", job.status));
    }
    let next_status = if job.attempts <= job.max_retries {
        "queued"
    } else {
        "failed"
    };
    let now = now_epoch_ms_i64();
    let err_clean: String = error.trim().chars().take(500).collect();
    conn.execute(
        "UPDATE jobs SET status = ?1, last_error = ?2, updated_at = ?3
         WHERE id = ?4 AND workspace_id = ?5",
        params![next_status, err_clean, now, id, workspace_id],
    )
    .map_err(|e| format!("job fail update failed: {e}"))?;
    fetch_job(conn, workspace_id, id)
}

/// Marks a job completed, but only if it is this workspace's running job.
fn complete_in_conn(conn: &Connection, workspace_id: &str, id: i64) -> Result<WorkerJob, String> {
    if !valid_ws_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let now = now_epoch_ms_i64();
    let updated = conn
        .execute(
            "UPDATE jobs SET status = 'completed', updated_at = ?1
             WHERE id = ?2 AND workspace_id = ?3 AND status = 'running'",
            params![now, id, workspace_id],
        )
        .map_err(|e| format!("job complete failed: {e}"))?;
    if updated == 0 {
        // Distinguish "missing/other workspace" from "wrong status" without
        // leaking whether the id exists elsewhere.
        fetch_job(conn, workspace_id, id)?;
        return Err(format!("job {id} is not running"));
    }
    fetch_job(conn, workspace_id, id)
}

/// Cancels a job, but only if it is this workspace's queued/running job.
fn cancel_in_conn(conn: &Connection, workspace_id: &str, id: i64) -> Result<WorkerJob, String> {
    if !valid_ws_id(workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let now = now_epoch_ms_i64();
    let updated = conn
        .execute(
            "UPDATE jobs SET status = 'cancelled', updated_at = ?1
             WHERE id = ?2 AND workspace_id = ?3 AND status IN ('queued', 'running')",
            params![now, id, workspace_id],
        )
        .map_err(|e| format!("job cancel failed: {e}"))?;
    if updated == 0 {
        fetch_job(conn, workspace_id, id)?;
        return Err(format!("job {id} cannot be cancelled"));
    }
    fetch_job(conn, workspace_id, id)
}

impl JobQueueState {
    pub fn init() -> Result<Self, String> {
        let path = jobs_db_path()?;
        let conn = open_jobs_db(&path)?;
        Ok(Self(Mutex::new(conn)))
    }
}

#[tauri::command]
pub fn job_enqueue(
    state: State<'_, JobQueueState>,
    workspace_id: String,
    title: String,
    prompt: String,
    priority: Option<i32>,
    max_retries: Option<i32>,
) -> Result<WorkerJob, String> {
    let routed = crate::router::route_task_internal(crate::router::RouteRequest {
        prompt: prompt.clone(),
        file_count: 2,
        estimated_tokens: 6_000,
        previous_failures: 0,
        preferred_tier: None,
        exclude_providers: vec![],
    })
    .ok()
    .map(|d| d.selected.id);

    let conn = state.0.lock().map_err(|_| "jobs lock poisoned")?;
    let job = enqueue_in_conn(
        &conn,
        &workspace_id,
        &title,
        &prompt,
        priority.unwrap_or(100),
        max_retries.unwrap_or(2),
        routed.as_deref(),
    )?;
    crate::events::publish(
        "job_enqueued",
        "router",
        json!({ "jobId": job.id, "workspaceId": job.workspace_id, "routedModel": job.routed_model }),
    );
    Ok(job)
}

#[tauri::command]
pub fn job_list(
    state: State<'_, JobQueueState>,
    workspace_id: String,
    status: Option<String>,
) -> Result<Vec<WorkerJob>, String> {
    if !valid_ws_id(&workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let conn = state.0.lock().map_err(|_| "jobs lock poisoned")?;
    let mut jobs = Vec::new();
    if let Some(st) = status.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        let mut stmt = conn
            .prepare(
                "SELECT id, workspace_id, title, prompt, status, priority, attempts, max_retries,
                        assigned_agent, routed_model, last_error, created_at, updated_at
                 FROM jobs WHERE workspace_id = ?1 AND status = ?2
                 ORDER BY priority ASC, id ASC LIMIT ?3",
            )
            .map_err(|e| format!("jobs prepare failed: {e}"))?;
        let rows = stmt
            .query_map(params![workspace_id, st, MAX_JOBS_LIST as i64], row_to_job)
            .map_err(|e| format!("jobs query failed: {e}"))?;
        for r in rows {
            jobs.push(r.map_err(|e| e.to_string())?);
        }
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, workspace_id, title, prompt, status, priority, attempts, max_retries,
                        assigned_agent, routed_model, last_error, created_at, updated_at
                 FROM jobs WHERE workspace_id = ?1
                 ORDER BY priority ASC, id ASC LIMIT ?2",
            )
            .map_err(|e| format!("jobs prepare failed: {e}"))?;
        let rows = stmt
            .query_map(params![workspace_id, MAX_JOBS_LIST as i64], row_to_job)
            .map_err(|e| format!("jobs query failed: {e}"))?;
        for r in rows {
            jobs.push(r.map_err(|e| e.to_string())?);
        }
    }
    Ok(jobs)
}

#[tauri::command]
pub fn job_claim_next(
    state: State<'_, JobQueueState>,
    workspace_id: String,
    agent_id: String,
) -> Result<Option<WorkerJob>, String> {
    let conn = state.0.lock().map_err(|_| "jobs lock poisoned")?;
    claim_next_in_conn(&conn, &workspace_id, &agent_id)
}

#[tauri::command]
pub fn job_complete(
    state: State<'_, JobQueueState>,
    workspace_id: String,
    id: i64,
) -> Result<WorkerJob, String> {
    let conn = state.0.lock().map_err(|_| "jobs lock poisoned")?;
    complete_in_conn(&conn, &workspace_id, id)
}

#[tauri::command]
pub fn job_fail(
    state: State<'_, JobQueueState>,
    workspace_id: String,
    id: i64,
    error: String,
) -> Result<WorkerJob, String> {
    if !valid_ws_id(&workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let conn = state.0.lock().map_err(|_| "jobs lock poisoned")?;
    fail_in_conn(&conn, &workspace_id, id, &error)
}

/// Maps a GitHub issue webhook payload into a prioritized worker job inside
/// `jobs.db`. Only enqueues when at least one label matches `allowed_labels`
/// (defaults to `["kova-auto"]`) so random issues never flood workers.
#[tauri::command]
pub fn job_enqueue_from_webhook(
    state: State<'_, JobQueueState>,
    workspace_id: String,
    issue_number: u64,
    title: String,
    body: String,
    labels: Vec<String>,
    allowed_labels: Option<Vec<String>>,
) -> Result<Option<WorkerJob>, String> {
    let Some((job_title, bounded_body, priority)) = prepare_webhook_job(
        &workspace_id,
        issue_number,
        &title,
        &body,
        labels,
        allowed_labels,
    )?
    else {
        return Ok(None);
    };
    let routed = crate::router::route_task_internal(crate::router::RouteRequest {
        prompt: format!("{job_title}\n{bounded_body}"),
        file_count: 2,
        estimated_tokens: 6_000,
        previous_failures: 0,
        preferred_tier: None,
        exclude_providers: vec![],
    })
    .ok()
    .map(|d| d.selected.id);
    let conn = state.0.lock().map_err(|_| "jobs lock poisoned")?;
    let job = enqueue_in_conn(
        &conn,
        &workspace_id,
        &job_title,
        &bounded_body,
        priority,
        2,
        routed.as_deref(),
    )?;
    Ok(Some(job))
}

#[tauri::command]
pub fn job_cancel(
    state: State<'_, JobQueueState>,
    workspace_id: String,
    id: i64,
) -> Result<WorkerJob, String> {
    let conn = state.0.lock().map_err(|_| "jobs lock poisoned")?;
    cancel_in_conn(&conn, &workspace_id, id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queue_orders_by_priority_isolates_workspaces_and_requeues_until_max() {
        let conn = open_jobs_db(Path::new(":memory:")).expect("mem db");
        let low = enqueue_in_conn(&conn, "company", "low", "do low", 50, 1, None).expect("low");
        let high =
            enqueue_in_conn(&conn, "company", "high", "do high", 10, 1, Some("chutes-fast"))
                .expect("high");
        enqueue_in_conn(&conn, "personal", "other", "private", 1, 1, None).expect("other");

        let claimed = claim_next_in_conn(&conn, "company", "kova-worker")
            .expect("claim")
            .expect("some job");
        assert_eq!(claimed.id, high.id);
        assert_eq!(claimed.attempts, 1);

        // First failure (attempts=1 <= max_retries=1) requeues cleanly.
        let requeued = fail_in_conn(&conn, "company", high.id, "transient timeout").expect("fail 1");
        assert_eq!(requeued.status, "queued");

        let reclaimed = claim_next_in_conn(&conn, "company", "kova-worker")
            .expect("reclaim")
            .expect("high again");
        assert_eq!(reclaimed.id, high.id);
        assert_eq!(reclaimed.attempts, 2);

        // Second failure (attempts=2 > max_retries=1) marks failed.
        let dead = fail_in_conn(&conn, "company", high.id, "still broken").expect("fail 2");
        assert_eq!(dead.status, "failed");

        // Next claim picks `low`, never `personal`.
        let next = claim_next_in_conn(&conn, "company", "kova-worker")
            .expect("claim next")
            .expect("low");
        assert_eq!(next.id, low.id);
    }

    #[test]
    fn mutations_reject_cross_workspace_ids() {
        let conn = open_jobs_db(Path::new(":memory:")).expect("mem db");
        let job =
            enqueue_in_conn(&conn, "company", "secret", "prompt with a secret", 100, 2, None)
                .expect("enqueue");

        // Another workspace must not be able to read, complete, fail or cancel it.
        let err = complete_in_conn(&conn, "personal", job.id).expect_err("cross complete");
        assert!(err.contains("not found"), "{err}");
        let err = cancel_in_conn(&conn, "personal", job.id).expect_err("cross cancel");
        assert!(err.contains("not found"), "{err}");
        let err = fail_in_conn(&conn, "personal", job.id, "boom").expect_err("cross fail");
        assert!(err.contains("not found"), "{err}");
        assert!(
            fetch_job(&conn, "personal", job.id).is_err(),
            "cross-workspace fetch must not return the row"
        );

        // Row untouched by the failed attempts.
        let row = fetch_job(&conn, "company", job.id).expect("own fetch");
        assert_eq!(row.status, "queued");
        assert_eq!(row.prompt, "prompt with a secret");

        // Same-workspace mutations still work.
        let claimed = claim_next_in_conn(&conn, "company", "agent-1")
            .expect("claim")
            .expect("a queued job");
        assert_eq!(claimed.id, job.id);
        let done = complete_in_conn(&conn, "company", job.id).expect("complete");
        assert_eq!(done.status, "completed");
        let err = cancel_in_conn(&conn, "company", job.id).expect_err("cancel completed");
        assert!(err.contains("cannot be cancelled"), "{err}");

        // Invalid workspace ids are rejected outright.
        assert!(complete_in_conn(&conn, "", job.id).is_err());
        assert!(cancel_in_conn(&conn, "../evil", job.id).is_err());
    }

    #[test]
    fn webhook_job_prep_bounds_payloads_and_honors_allowlist() {
        // Invalid workspace rejected before routing/enqueue.
        assert!(prepare_webhook_job("../bad", 1, "t", "b", vec!["kova-auto".into()], None).is_err());

        // Blank override drops everything cleanly.
        assert!(
            prepare_webhook_job("company", 2, "t", "b", vec!["kova-auto".into()], Some(vec!["".into()]))
                .unwrap()
                .is_none()
        );

        // Oversized title, body, and >32 labels are bounded deterministically.
        let mut many_labels: Vec<String> = (0..40).map(|i| format!("lbl-{i}")).collect();
        many_labels.push("kova-auto".into()); // index 40 -> past MAX_WEBHOOK_LABELS (32)
        assert!(prepare_webhook_job("company", 3, "t", "b", many_labels, None).unwrap().is_none());

        let huge_title = "T".repeat(1_000);
        let huge_body = "B".repeat(20_000);
        let (job_title, job_body, prio) = prepare_webhook_job(
            "company",
            42,
            &huge_title,
            &huge_body,
            vec!["  KOVA-AUTO  ".into(), "Bug".into()],
            None,
        )
        .unwrap()
        .expect("should match");
        assert_eq!(prio, 20);
        assert_eq!(job_title.chars().count(), MAX_TITLE_CHARS);
        assert_eq!(job_body.chars().count(), MAX_PROMPT_CHARS);
    }
}
