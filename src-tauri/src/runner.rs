use crate::checkpoint::{checkpoint_save, CheckpointInfo};
use crate::harness::{
    harness_handoff_write, harness_lease_claim, harness_verify, harness_worktree_create,
    HandoffPacket, HarnessLock, VerifyReport, WorktreeInfo,
};
use serde::Serialize;
use serde_json::json;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerStartResult {
    pub task_id: String,
    pub checkpoint: CheckpointInfo,
    pub worktree: WorktreeInfo,
    pub lease_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerFinishResult {
    pub task_id: String,
    pub verified: bool,
    pub report: VerifyReport,
    pub handoff: HandoffPacket,
}

/// Closed-loop task start:
/// 1) Save rollback checkpoint  2) Create isolated git worktree  3) Claim file lease  4) Audit log.
#[tauri::command]
pub fn runner_start_task(
    lock: State<'_, HarnessLock>,
    task_id: String,
    agent_id: String,
    repo_cwd: String,
    patterns: Vec<String>,
    label: Option<String>,
) -> Result<RunnerStartResult, String> {
    let checkpoint = checkpoint_save(label.or_else(|| Some(format!("pre-{task_id}"))), Some(repo_cwd.clone()))?;
    let worktree = harness_worktree_create(task_id.clone(), Some(repo_cwd))?;
    let leases = harness_lease_claim(lock, task_id.clone(), agent_id.clone(), patterns)?;
    crate::audit::record_event(
        "runner",
        "task_started",
        &agent_id,
        json!({ "taskId": task_id, "branch": worktree.branch, "checkpoint": checkpoint.id }),
    );
    Ok(RunnerStartResult {
        task_id,
        checkpoint,
        worktree,
        lease_count: leases.len(),
    })
}

/// Closed-loop task finish:
/// 1) Run trusted verification gate  2) Write typed handoff packet  3) Audit log.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn runner_finish_task(
    lock: State<'_, HarnessLock>,
    task_id: String,
    agent_id: String,
    to_agent: String,
    goal: String,
    repo_cwd: String,
    files_changed: Vec<String>,
    next_step: String,
) -> Result<RunnerFinishResult, String> {
    let report = harness_verify(lock.clone(), Some(repo_cwd))?;
    let verify_status = if report.ok { "passed" } else { "failed" }.to_string();
    let handoff = harness_handoff_write(
        lock,
        task_id.clone(),
        agent_id.clone(),
        to_agent,
        goal,
        files_changed,
        verify_status,
        None,
        next_step,
    )?;
    crate::audit::record_event(
        "runner",
        "task_finished",
        &agent_id,
        json!({ "taskId": task_id, "verified": report.ok }),
    );
    Ok(RunnerFinishResult {
        task_id,
        verified: report.ok,
        report,
        handoff,
    })
}
