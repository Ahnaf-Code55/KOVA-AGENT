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

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RetryHandoffPacket {
    pub attempt: u32,
    pub max_attempts: u32,
    pub recommended_model: Option<String>,
    pub reflection_lessons: Vec<String>,
    pub diagnostics: Vec<crate::lsp_diag::LspDiagnostic>,
    pub summary: String,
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
    pub handoff_packet: RetryHandoffPacket,
}

fn build_retry_handoff_packet(
    attempt: u32,
    max_attempts: u32,
    reason: &str,
    recommended_model: Option<String>,
    reflections: &[crate::governor::ReflectionEntry],
    mut diagnostics: Vec<crate::lsp_diag::LspDiagnostic>,
) -> RetryHandoffPacket {
    // Surface errors before warnings and cap packet size to protect context budget.
    diagnostics.sort_by_key(|d| if d.severity == "error" { 0 } else { 1 });
    diagnostics.truncate(10);
    let reflection_lessons: Vec<String> = reflections
        .iter()
        .take(5)
        .map(|r| format!("[{}] {}", r.domain, r.lesson))
        .collect();
    let mut lines = vec![format!(
        "Retry attempt {attempt}/{max_attempts}: {reason}"
    )];
    if let Some(ref model) = recommended_model {
        lines.push(format!("Recommended model: {model}"));
    }
    if !diagnostics.is_empty() {
        lines.push("Compiler diagnostics:".to_string());
        for d in &diagnostics {
            lines.push(format!(
                "- {}:{}:{} [{}] {}",
                d.file, d.line, d.column, d.severity, d.message
            ));
        }
    }
    if !reflection_lessons.is_empty() {
        lines.push("Relevant past reflections (BM25):".to_string());
        for lesson in &reflection_lessons {
            lines.push(format!("- {lesson}"));
        }
    }
    RetryHandoffPacket {
        attempt,
        max_attempts,
        recommended_model,
        reflection_lessons,
        diagnostics,
        summary: lines.join("\n"),
    }
}

fn evaluate_retry_stop(
    agent_id: &str,
    attempt: u32,
    cap: u32,
    budget_allowed: bool,
    budget_reason: &str,
    open_breakers: &[String],
) -> Option<String> {
    if open_breakers.iter().any(|id| id == agent_id) {
        return Some(format!("circuit breaker open for agent '{agent_id}'"));
    }
    if attempt >= cap {
        return Some(format!("max retry attempts ({cap}) reached"));
    }
    if !budget_allowed {
        return Some(budget_reason.to_string());
    }
    None
}

/// Self-healing retry planner connecting breaker state, budget guard,
/// BM25-ranked Harness² reflections, parsed compiler errors, and smart
/// model-router escalation into a structured retry handoff packet.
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
    last_error: Option<String>,
    repo_cwd: Option<String>,
    include_diagnostics: Option<bool>,
) -> Result<RunnerRetryPlan, String> {
    let cap = max_attempts.unwrap_or(3).clamp(1, 5);
    let search_query = match last_error.as_deref() {
        Some(err) if !err.trim().is_empty() => format!("{prompt}\n{err}"),
        _ => prompt.clone(),
    };
    let reflections =
        crate::governor::search_reflections_internal(Some(&search_query), domain.as_deref(), 5)?;
    let mut diagnostics = last_error
        .as_deref()
        .map(crate::lsp_diag::parse_error_excerpt)
        .unwrap_or_default();
    if include_diagnostics.unwrap_or(false) && diagnostics.is_empty() {
        if let Some(ref cwd) = repo_cwd {
            if let Ok(report) =
                crate::lsp_diag::harness_lsp_diagnostics(Some(cwd.clone()), None, None, None)
            {
                diagnostics = report.diagnostics;
            }
        }
    }

    let budget = crate::governor::harness_budget_check(used_turns, used_minutes, used_cost_usd)?;
    let open = crate::governor::open_breaker_ids();
    if let Some(reason) = evaluate_retry_stop(
        &agent_id,
        attempt,
        cap,
        budget.allowed,
        &budget.reason,
        &open,
    ) {
        let handoff_packet =
            build_retry_handoff_packet(attempt, cap, &reason, None, &reflections, diagnostics);
        return Ok(RunnerRetryPlan {
            should_retry: false,
            attempt,
            max_attempts: cap,
            reason,
            reflections,
            route: None,
            handoff_packet,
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
    let next_attempt = attempt + 1;
    let handoff_packet = build_retry_handoff_packet(
        next_attempt,
        cap,
        &route.reason,
        Some(route.selected.id.clone()),
        &reflections,
        diagnostics,
    );
    Ok(RunnerRetryPlan {
        should_retry: true,
        attempt: next_attempt,
        max_attempts: cap,
        reason: route.reason.clone(),
        reflections,
        route: Some(route),
        handoff_packet,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerRetryStepResult {
    pub task_id: String,
    pub status: String, // passed | retry | stopped
    pub attempt: u32,
    pub max_attempts: u32,
    pub checkpoint: Option<CheckpointInfo>,
    pub verify_report: Option<VerifyReport>,
    pub reflections_used: usize,
    pub reason: String,
    pub handoff_packet: RetryHandoffPacket,
}

/// Bounded self-healing attempt step (#104):
/// 1) Check breaker/budget/attempt cap  2) Save fail-closed checkpoint
/// 3) Verify trusted repo  4) Query BM25 reflections on failure
/// 5) Record breaker outcome and emit SSE progress events.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn runner_retry_step(
    lock: State<'_, HarnessLock>,
    task_id: String,
    agent_id: String,
    prompt: String,
    domain: Option<String>,
    repo_cwd: Option<String>,
    attempt: u32,
    max_attempts: Option<u32>,
    used_turns: i64,
    used_minutes: f64,
    used_cost_usd: f64,
    last_error: Option<String>,
) -> Result<RunnerRetryStepResult, String> {
    let plan = runner_retry_plan(
        prompt.clone(),
        domain.clone(),
        agent_id.clone(),
        attempt,
        max_attempts,
        used_turns,
        used_minutes,
        used_cost_usd,
        last_error.clone(),
        repo_cwd.clone(),
        Some(false),
    )?;
    if !plan.should_retry {
        crate::events::publish(
            "retry_stopped",
            &agent_id,
            json!({
                "source": "runner",
                "severity": "critical",
                "taskId": task_id,
                "attempt": plan.attempt,
                "reason": plan.reason,
            }),
        );
        return Ok(RunnerRetryStepResult {
            task_id,
            status: "stopped".to_string(),
            attempt: plan.attempt,
            max_attempts: plan.max_attempts,
            checkpoint: None,
            verify_report: None,
            reflections_used: plan.reflections.len(),
            reason: plan.reason,
            handoff_packet: plan.handoff_packet,
        });
    }

    let checkpoint = if let Some(ref cwd) = repo_cwd {
        let cp = checkpoint_save(
            Some(format!("retry-{task_id}-a{}", plan.attempt)),
            Some(cwd.clone()),
        )?;
        crate::events::publish(
            "retry_checkpoint",
            &agent_id,
            json!({
                "source": "runner",
                "severity": "info",
                "taskId": task_id,
                "attempt": plan.attempt,
                "checkpointId": cp.id,
            }),
        );
        Some(cp)
    } else {
        None
    };

    let verify_report = if repo_cwd.is_some() {
        let report = harness_verify(lock, repo_cwd)?;
        crate::events::publish(
            "retry_verify",
            &agent_id,
            json!({
                "source": "runner",
                "severity": if report.ok { "info" } else { "warn" },
                "taskId": task_id,
                "attempt": plan.attempt,
                "ok": report.ok,
            }),
        );
        Some(report)
    } else {
        None
    };

    let passed = verify_report.as_ref().is_some_and(|r| r.ok);
    let _ = crate::governor::record_breaker_internal(&agent_id, passed, None, None);

    let (status, severity, reason) = if passed {
        ("passed".to_string(), "info", "verification passed on retry".to_string())
    } else if plan.attempt >= plan.max_attempts {
        (
            "stopped".to_string(),
            "critical",
            format!("verification failed on final attempt ({}/{})", plan.attempt, plan.max_attempts),
        )
    } else {
        (
            "retry".to_string(),
            "warn",
            format!("verification failed; prepared retry packet with {} reflection(s)", plan.reflections.len()),
        )
    };

    if !passed {
        crate::events::publish(
            "retry_reflect",
            &agent_id,
            json!({
                "source": "governor",
                "severity": "warn",
                "taskId": task_id,
                "attempt": plan.attempt,
                "reflectionsUsed": plan.reflections.len(),
            }),
        );
    }
    crate::events::publish(
        "retry_complete",
        &agent_id,
        json!({
            "source": "runner",
            "severity": severity,
            "taskId": task_id,
            "status": status,
            "attempt": plan.attempt,
        }),
    );

    Ok(RunnerRetryStepResult {
        task_id,
        status,
        attempt: plan.attempt,
        max_attempts: plan.max_attempts,
        checkpoint,
        verify_report,
        reflections_used: plan.reflections.len(),
        reason,
        handoff_packet: plan.handoff_packet,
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

    #[test]
    fn retry_handoff_packet_prioritizes_errors_and_attaches_reflections() {
        let diags = crate::lsp_diag::parse_cargo_short(
            "src/a.rs:1:1: warning: unused import\n\
             src/b.rs:12:4: error[E0425]: cannot find value `x`\n",
        );
        let refs = vec![crate::governor::ReflectionEntry {
            id: "r1".to_string(),
            task_id: "t1".to_string(),
            agent_id: "a1".to_string(),
            domain: "rust".to_string(),
            outcome: "fixed".to_string(),
            lesson: "Import symbol x from util module".to_string(),
            created_at: 1,
        }];
        let pkt = build_retry_handoff_packet(
            2,
            3,
            "escalated to frontier",
            Some("claude-sonnet".to_string()),
            &refs,
            diags,
        );
        assert_eq!(pkt.diagnostics[0].severity, "error");
        assert_eq!(pkt.reflection_lessons.len(), 1);
        assert!(pkt.summary.contains("error[E0425]"));
        assert!(pkt.summary.contains("[rust] Import symbol x"));
        assert!(pkt.summary.contains("claude-sonnet"));
    }

    #[test]
    fn retry_step_result_serializes_camel_case() {
        let pkt = build_retry_handoff_packet(1, 3, "retry", None, &[], Vec::new());
        let step = RunnerRetryStepResult {
            task_id: "t-9".to_string(),
            status: "retry".to_string(),
            attempt: 1,
            max_attempts: 3,
            checkpoint: None,
            verify_report: None,
            reflections_used: 2,
            reason: "waiting for retry".to_string(),
            handoff_packet: pkt,
        };
        let v = serde_json::to_value(&step).expect("serialize step");
        assert_eq!(v["taskId"], "t-9");
        assert_eq!(v["reflectionsUsed"], 2);
        assert_eq!(v["maxAttempts"], 3);
    }

    #[test]
    fn retry_stop_triggers_on_open_breaker_attempt_cap_and_exceeded_budget() {
        let open = vec!["stuck-agent".to_string()];
        assert!(evaluate_retry_stop("stuck-agent", 0, 3, true, "ok", &open)
            .unwrap()
            .contains("circuit breaker open"));
        assert!(evaluate_retry_stop("ok-agent", 3, 3, true, "ok", &open)
            .unwrap()
            .contains("max retry attempts (3)"));
        assert_eq!(
            evaluate_retry_stop("ok-agent", 1, 3, false, "cost exceeded", &open).as_deref(),
            Some("cost exceeded")
        );
        assert_eq!(
            evaluate_retry_stop("ok-agent", 1, 3, true, "ok", &open),
            None
        );
    }
}
