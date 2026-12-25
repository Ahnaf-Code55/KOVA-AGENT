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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerRetryPlan {
    pub should_retry: bool,
    pub attempt: u32,
    pub max_attempts: u32,
    pub reason: String,
    pub reflections: Vec<crate::governor::ReflectionEntry>,
    pub route: Option<crate::router::RouteDecision>,
}

/// Self-healing retry planner connecting breaker state, budget guard,
/// ranked Harness² reflections, and smart model-router escalation.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn runner_retry_plan(
    prompt: String,
    domain: Option<String>,
    agent_id: String,
    attempt: u32,
    max_attempts: Option<u32>,
    used_turns: i64,
    used_minutes: f64,
    used_cost_usd: f64,
) -> Result<RunnerRetryPlan, String> {
    let cap = max_attempts.unwrap_or(3).clamp(1, 5);
    let reflections =
        crate::governor::search_reflections_internal(Some(&prompt), domain.as_deref(), 5)?;
    let budget = crate::governor::harness_budget_check(used_turns, used_minutes, used_cost_usd)?;
    let open = crate::governor::open_breaker_ids();
    if open.iter().any(|id| id == &agent_id) {
        return Ok(RunnerRetryPlan {
            should_retry: false,
            attempt,
            max_attempts: cap,
            reason: format!("circuit breaker open for agent '{agent_id}'"),
            reflections,
            route: None,
        });
    }
    if attempt >= cap {
        return Ok(RunnerRetryPlan {
            should_retry: false,
            attempt,
            max_attempts: cap,
            reason: format!("max retry attempts ({cap}) reached"),
            reflections,
            route: None,
        });
    }
    if !budget.allowed {
        return Ok(RunnerRetryPlan {
            should_retry: false,
            attempt,
            max_attempts: cap,
            reason: budget.reason,
            reflections,
            route: None,
        });
    }
    let cfg = crate::router::load_router_config_internal()?;
    let route = crate::router::route_with_budget_guard(
        &cfg,
        crate::router::RouteRequest {
            prompt,
            file_count: 2,
            estimated_tokens: 8_000,
            previous_failures: attempt,
            preferred_tier: None,
            exclude_providers: vec![],
        },
        budget.status,
        &open,
    )?;
    Ok(RunnerRetryPlan {
        should_retry: true,
        attempt: attempt + 1,
        max_attempts: cap,
        reason: route.reason.clone(),
        reflections,
        route: Some(route),
    })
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
    crate::events::publish(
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
    let _ = crate::governor::record_breaker_internal(&agent_id, report.ok, None, None);
    crate::audit::record_event(
        "runner",
        "task_finished",
        &agent_id,
        json!({ "taskId": task_id, "verified": report.ok }),
    );
    crate::events::publish(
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runner_result_structs_serialize_camel_case() {
        let start = RunnerStartResult {
            task_id: "t-1".to_string(),
            checkpoint: CheckpointInfo {
                id: "cp-1".to_string(),
                label: "pre-t-1".to_string(),
                commit: "abc123".to_string(),
                created_at: 100,
            },
            worktree: WorktreeInfo {
                task_id: "t-1".to_string(),
                path: "/tmp/wt".to_string(),
                branch: "ox/t-1".to_string(),
            },
            lease_count: 1,
        };
        let v = serde_json::to_value(&start).expect("serialize start");
        assert_eq!(v["taskId"], "t-1");
        assert_eq!(v["leaseCount"], 1);
        assert_eq!(v["worktree"]["branch"], "ox/t-1");

        let finish = RunnerFinishResult {
            task_id: "t-1".to_string(),
            verified: true,
            report: VerifyReport {
                ok: true,
                cwd: "/tmp/repo".to_string(),
                checks: Vec::new(),
            },
            handoff: HandoffPacket {
                task_id: "t-1".to_string(),
                from_agent: "a".to_string(),
                to_agent: "b".to_string(),
                goal: "done".to_string(),
                files_changed: vec!["src/lib.rs".to_string()],
                verify_status: "passed".to_string(),
                open_risks: Vec::new(),
                next_step: "merge".to_string(),
                created_at: 200,
            },
        };
        let fv = serde_json::to_value(&finish).expect("serialize finish");
        assert_eq!(fv["verified"], true);
        assert_eq!(fv["handoff"]["verifyStatus"], "passed");
    }
}
