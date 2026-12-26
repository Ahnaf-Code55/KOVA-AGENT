pub mod agent_engine;
pub mod agent_exec;
pub mod agent_store;
mod audit;
pub mod browser;
mod bundle;
mod checkpoint;
mod comms;
mod config;
pub mod context;
pub mod daemon;
mod db;
mod desktop;
mod evals;
mod events;
pub mod extensions;
mod features;
mod fs_ops;
pub mod governor;
pub mod harness;
mod hive;
pub mod job_queue;
pub mod lsp_diag;
mod pty;
pub mod pipeline;
pub mod providers;
mod relay;
pub mod router;
mod runner;
pub mod scheduler;
mod secrets;
pub mod skills_auto;
mod usage;
pub mod util;
mod webhooks;
mod workspaces;

use serde::Serialize;
use tauri::Manager;

#[derive(Serialize)]
struct AppInfo {
    name: &'static str,
    version: &'static str,
    runtime: &'static str,
    os: &'static str,
    arch: &'static str,
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        name: "KOVA AGENT",
        version: env!("CARGO_PKG_VERSION"),
        runtime: "rust-tauri-v2",
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let db_state = db::DbState::init().expect("failed to initialize KOVA AGENT SQLite database");
    let comms_state =
        comms::CommsDbState::init().expect("failed to initialize KOVA AGENT comms database");
    let usage_state =
        usage::UsageDbState::init().expect("failed to initialize KOVA AGENT usage database");
    let relay_state =
        relay::RelayState::init().expect("failed to initialize KOVA AGENT relay database");
    let job_queue_state =
        job_queue::JobQueueState::init().expect("failed to initialize KOVA AGENT job queue");
    let agent_store_state =
        agent_store::AgentStoreState::init().expect("failed to initialize KOVA AGENT engine store");

    tauri::Builder::default()
        .manage(config::ConfigLock::default())
        .manage(audit::AuditLock::default())
        .manage(pty::PtyManager::default())
        .manage(harness::HarnessLock::default())
        .manage(governor::GovernorLock::default())
        .manage(router::RouterLock::default())
        .manage(providers::ProvidersLock::default())
        .manage(agent_exec::AgentExecState::default())
        .manage(agent_engine::AgentEngineState::default())
        .manage(daemon::DaemonState::default())
        .manage(extensions::ExtensionsLock::default())
        .manage(scheduler::SchedulerLock::default())
        .manage(evals::EvalsLock::default())
        .manage(events::EventStreamState::default())
        .manage(workspaces::WorkspaceLock::default())
        .manage(secrets::SecretVaultLock::default())
        .manage(webhooks::WebhookServerState::default())
        .manage(db_state)
        .manage(comms_state)
        .manage(usage_state)
        .manage(relay_state)
        .manage(relay::EnvelopeGateState::default())
        .manage(job_queue_state)
        .manage(agent_store_state)
        .invoke_handler(tauri::generate_handler![
            app_info,
            hive::hive_health,
            hive::ensure_harness_home,
            hive::hive_list_agents,
            hive::hive_board,
            hive::hive_read_memory,
            hive::hive_read_tasks,
            hive::hive_write_tasks,
            config::config_read,
            config::config_write,
            config::settings_get,
            config::settings_update,
            config::settings_reset,
            config::settings_meta,
            fs_ops::fs_list_dir,
            fs_ops::fs_read_text,
            fs_ops::fs_write_text,
            fs_ops::fs_stat,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::pty_list,
            db::history_add,
            db::history_list,
            db::team_list_members,
            db::team_member_add,
            db::team_member_remove,
            db::team_activity_list,
            db::team_presence_list,
            db::ai_team_list,
            db::ai_team_upsert,
            desktop::desktop_control_status,
            features::git_diff_summary,
            features::routines_read,
            features::routines_write,
            features::replay_read,
            features::replay_append,
            webhooks::webhook_server_start,
            webhooks::webhook_server_stop,
            webhooks::webhook_server_status,
            webhooks::webhook_events_list,
            secrets::secrets_list,
            secrets::secrets_set,
            secrets::secrets_delete,
            secrets::secrets_backend_info,
            checkpoint::checkpoint_save,
            checkpoint::checkpoint_list,
            checkpoint::checkpoint_restore,
            checkpoint::checkpoint_diff,
            runner::runner_start_task,
            runner::runner_finish_task,
            harness::harness_verify,
            harness::harness_current_dir,
            harness::harness_pick_folder,
            harness::shell_open_url,
            browser::browser_embed_open,
            browser::browser_embed_sync,
            browser::browser_embed_close,
            harness::harness_trusted_repos_list,
            harness::harness_trusted_repo_add,
            harness::harness_trusted_repo_remove,
            harness::harness_worktree_list,
            harness::harness_worktree_create,
            harness::harness_worktree_remove,
            harness::harness_check_loop,
            harness::harness_lease_list,
            harness::harness_lease_check,
            harness::harness_lease_claim,
            harness::harness_lease_release,
            harness::harness_budget_read,
            harness::harness_budget_write,
            harness::harness_handoff_write,
            harness::harness_handoff_list,
            governor::harness_breaker_status,
            governor::harness_breaker_record,
            governor::harness_breaker_reset,
            governor::harness_reflection_add,
            governor::harness_reflection_search,
            governor::harness_budget_check,
            governor::harness_contrastive_select,
            governor::harness_cli_status,
            context::ox_repo_map,
            context::ox_trim_output,
            context::ox_read_slice,
            context::ox_symbol_search,
            context::ox_related_files,
            context::ox_outline,
            context::ox_function_edges,
            context::ox_syntax_check,
            context::ox_discover_context,
            context::ox_expand_refs,
            context::ox_cache_stats,
            context::ox_cache_clear,
            skills_auto::skills_suggest_from_reflections,
            skills_auto::skills_write_draft,
            job_queue::job_enqueue,
            job_queue::job_list,
            job_queue::job_claim_next,
            job_queue::job_complete,
            job_queue::job_fail,
            job_queue::job_cancel,
            job_queue::job_enqueue_from_webhook,
            scheduler::scheduler_parse,
            scheduler::scheduler_list,
            scheduler::scheduler_upsert,
            scheduler::scheduler_toggle,
            scheduler::scheduler_delete,
            scheduler::scheduler_due_missions,
            router::router_config_read,
            router::router_config_write,
            router::router_select_model,
            router::router_estimate_cost,
            router::router_record_outcome,
            router::router_health_stats,
            providers::providers_list,
            providers::providers_set_api_key,
            providers::providers_toggle,
            providers::providers_upsert_custom,
            providers::providers_remove_custom,
            providers::providers_test,
            providers::providers_fetch_models,
            agent_exec::agent_run_start,
            agent_exec::agent_run_poll,
            agent_exec::agent_run_cancel,
            agent_engine::engine_run_start,
            agent_engine::engine_run_poll,
            agent_engine::engine_run_cancel,
            agent_engine::engine_run_approve,
            daemon::daemon_status,
            daemon::daemon_start,
            daemon::daemon_stop,
            agent_store::engine_session_list,
            agent_store::engine_session_events,
            agent_store::engine_session_verify,
            agent_store::engine_session_fork,
            agent_store::engine_session_revert,
            agent_store::engine_memory_save,
            agent_store::engine_memory_search,
            agent_store::engine_memory_delete,
            extensions::mcp_server_list,
            extensions::mcp_server_add,
            extensions::mcp_server_set_enabled,
            extensions::mcp_server_remove,
            extensions::mcp_server_tools,
            extensions::mcp_registry_search,
            extensions::plugin_bundle_list,
            extensions::plugin_bundle_inspect,
            extensions::plugin_bundle_add,
            extensions::plugin_bundle_set_enabled,
            extensions::plugin_bundle_remove,
            bundle::workspace_bundle_export,
            bundle::workspace_bundle_import,
            lsp_diag::harness_lsp_diagnostics,
            harness::harness_agent_card_match,
            runner::runner_retry_plan,
            runner::runner_retry_step,
            workspaces::workspace_list,
            workspaces::workspace_switch,
            workspaces::workspace_create,
            comms::people_list,
            comms::people_upsert,
            comms::messages_list,
            comms::messages_send,
            comms::smtp_status,
            comms::meetings_list,
            comms::meetings_create,
            comms::meetings_add_note,
            comms::groups_list,
            comms::groups_create,
            comms::groups_update,
            evals::evals_run,
            evals::evals_history,
            evals::evals_compare,
            evals::evals_benchmark_context,
            events::event_stream_start,
            events::event_stream_stop,
            events::event_stream_status,
            events::event_stream_recent,
            events::swarm_events_replay,
            audit::audit_append,
            audit::audit_list,
            audit::audit_stats,
            audit::audit_export,
            usage::usage_record,
            usage::usage_list,
            usage::usage_summary,
            usage::usage_ingest_jsonl,
            relay::relay_status,
            relay::relay_start,
            relay::relay_stop,
            relay::relay_list_rooms,
            relay::relay_create_room,
            relay::relay_list_messages,
            relay::relay_send_message,
            relay::relay_forward_envelope,
            relay::relay_list_envelopes,
            relay::relay_send_envelope,
            relay::relay_e2e_generate_key,
            relay::relay_e2e_safety_number,
            relay::relay_e2e_encrypt,
            relay::relay_e2e_decrypt,
        ])
        .setup(|app| {
            browser::init_app_handle(app.handle().clone());
            harness::spawn_routine_scheduler(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building KOVA AGENT (Tauri)")
        .run(|app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                if let Some(pty_mgr) = app_handle.try_state::<pty::PtyManager>() {
                    pty_mgr.kill_all();
                }
                if let Some(exec_mgr) = app_handle.try_state::<agent_exec::AgentExecState>() {
                    exec_mgr.kill_all();
                }
                if let Some(eng_mgr) = app_handle.try_state::<agent_engine::AgentEngineState>() {
                    eng_mgr.cancel_all();
                }
                if let Some(dm) = app_handle.try_state::<daemon::DaemonState>() {
                    dm.stop();
                }
                if let Some(wh) = app_handle.try_state::<webhooks::WebhookServerState>() {
                    wh.stop();
                }
                if let Some(rl) = app_handle.try_state::<relay::RelayState>() {
                    rl.stop();
                }
                if let Some(es) = app_handle.try_state::<events::EventStreamState>() {
                    es.stop();
                }
            }
        });
}
