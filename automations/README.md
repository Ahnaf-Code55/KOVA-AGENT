# KOVA AGENT — Automations Pack

Owner: `@hsaif2208-a11y` (Desktop Control & Automations lane, [Issue #4](https://github.com/Ahnaf-Code55/KOVA-AGENT/issues/4)).

> Issue #4 closeout index (deliverables, merged PRs, evidence, follow-ups): [`../skills/ISSUE-4-CLOSEOUT.md`](../skills/ISSUE-4-CLOSEOUT.md).

This folder holds ready-to-use templates for KOVA's local automation surfaces:

| Pack | Path | What it is |
| --- | --- | --- |
| **Read-only Triage / PR / Branch Templates** | [`templates/README.md`](templates/README.md) | Daily issue triage summary, PR review digest grouped by lane/CI, and stale/merged branch report. All read-only; safe to schedule locally. |
| **Webhook Trigger Pack** | [`webhooks/`](webhooks/README.md) | Trigger metadata, sample payloads, and cross-platform send scripts for the local Rust webhook server (`127.0.0.1:47821`). |
| **Scheduled Routines Pack** | [`routines.example.json`](routines.example.json) · [`ROUTINES.md`](ROUTINES.md) | Declarative recurring routines (daily repo health, cache stats, eval run, weekly scoreboard) for `<hive>/routines.json`. |
| **End-to-End Smoke Checklist** | [`E2E-SMOKE-CHECKLIST.md`](E2E-SMOKE-CHECKLIST.md) · [`smoke-check.mjs`](smoke-check.mjs) · [`e2e-cdp-driver.mjs`](e2e-cdp-driver.mjs) · [`e2e-relay-auth-restart.mjs`](e2e-relay-auth-restart.mjs) · [`evidence/e2e-smoke-2026-12-24-issue68.json`](evidence/e2e-smoke-2026-12-24-issue68.json) | Release verification for `ox-ctx`, SSE stream, relay (health/isolation + `relay_token` auth + SQLite restart persistence), webhooks, checkpoint save/restore, and evals; includes live CDP drivers and the recorded **PASS** run (6/6 smoke checks, live IPC; Issue #68 auth/persistence verified). |
| **DeskDive / FreeFall recipes** | [`../docs/DESKTOP-CONTROL.md`](../docs/DESKTOP-CONTROL.md) · [`desktop/`](desktop/README.md) · [`evidence/issue67-live-verification.json`](desktop/evidence/issue67-live-verification.json) | Opt-in desktop-control setup, safety rules, workflow recipes, Windows test kit, and Issue #67 live verification (DeskDive v0.4.2 fixture PASS + KOVA window PARTIAL 7/15 screens before physical-input pause; FreeFall MCP offline dry-run PASS; untested items separated). |
| **Corrupt JSON Recovery Test** | [`CORRUPT-JSON-RECOVERY.md`](CORRUPT-JSON-RECOVERY.md) · [`corrupt-json-test.py`](corrupt-json-test.py) · [`evidence/issue141-corrupt-json.json`](evidence/issue141-corrupt-json.json) | Issue #141: throwaway-hive corruption matrix (empty, half-written, wrong-type, 20 MB) for `budgets.json`/`reflections.json`/`breakers.json`; corrupt state now fails loudly with actionable errors and files are preserved (**24/24 PASS**). |
| **Relay Auth Fuzz Test** | [`RELAY-AUTH-FUZZ.md`](RELAY-AUTH-FUZZ.md) · [`relay-auth-fuzz-test.mjs`](relay-auth-fuzz-test.mjs) · [`evidence/issue145-relay-auth-fuzz.json`](evidence/issue145-relay-auth-fuzz.json) | Issue #145: non-loopback bind without `relay_token` fails closed; 22-case Authorization fuzz (empty/wrong scheme/unicode/64 KB/prefix/duplicate headers) with **zero bypasses**, prompt timing, server stays alive (**22/22 PASS**). |
| **Cross-Workspace Audit** | [`CROSS-WORKSPACE-AUDIT.md`](CROSS-WORKSPACE-AUDIT.md) · [`cross-workspace-audit-test.mjs`](cross-workspace-audit-test.mjs) · [`evidence/issue111-cross-workspace.json`](evidence/issue111-cross-workspace.json) | Issue #111 (Saif slice): throwaway A/B workspace repro across backend IPC + frontend screens (**36/36 PASS**); found and fixed unscoped `command_history`/`team_members`. |

## Current backend reality (read before using)

- **Webhook server:** Rust HTTP server on `127.0.0.1:47821`, started via Tauri IPC `webhook_server_start` (fail-closed auth, `Host` check, 1 MB body cap). There is no dedicated webhook screen in `frontend-upgrade` at the time of writing — invoke the IPC from the app/devtools or an automation shell.
- **Routines:** the backend reads `<hive>/routines.json` via `routines_read` / `routines_write`, and the background scheduler emits a `routine:tick` event (`{ activeCount, checkedAt }`) **every 60 seconds when at least one routine is enabled**. The backend does **not** execute routine steps itself; a host/agent listening for `routine:tick` is responsible for running due routines. Templates are declarative so a scheduler/host can adopt them without schema churn.
- **Smoke script:** checks the HTTP health endpoints while the app is running; it reports `SKIP` for servers that are not started and never starts/stops KOVA services itself.

## Safety

- Never commit real webhook secrets, tokens, or SMTP/API credentials. Vault secret names are documented; values stay in the OS keychain / `0o600` vault.
- All servers are loopback-only by design. Do not expose them through tunnels or bind non-loopback addresses without `relay_token` and a deliberate review.
- Desktop-control recipes are opt-in and require physical takeover/emergency-stop awareness; see [`docs/DESKTOP-CONTROL.md`](../docs/DESKTOP-CONTROL.md).
