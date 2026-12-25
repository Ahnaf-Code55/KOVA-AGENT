# #205 desktop IPC integration smoke — results

Live run against the debug app via CDP (2026-12-25, Windows, `main` @ `993f631` + this PR).
Script: `automations/desktop-ipc-smoke-205.mjs` · Evidence: `automations/evidence/issue205-desktop-ipc-smoke.json`
**Result: 19/19 PASS.**

## Acceptance checklist from #205

| Item | Owner | Status |
| --- | --- | --- |
| Job Queue payload keys camelCase (`job_list`, `job_enqueue`, `job_claim_next`) | @TRahman2414 (#206, merged) | Verified live: enqueue/list/claim/complete lifecycle passes with the exact frontend payloads; snake_case `{workspace_id}` is rejected with `missing required key workspaceId` |
| Workspace-scoped mutations (#188 via #207) | @Ahnaf-Code55 | Verified live: foreign-workspace `job_cancel` returns the same not-found error as a missing id and leaves the job queued |
| Bundle import/export UI (#184) | @rahat010122 | **Implemented in this PR** (`screens/WorkspaceBundle.tsx` in Workspace settings): export downloads allowlisted JSON, import requires dry-run preview of the identical text before confirm. IPC verified live (export 10053 B, no `relay_token`; dry-run preview `{dryRun:true, reflectionsImported:30, routesCount:5}`) |
| Router health stats display (#184) | @rahat010122 | **Implemented in this PR**: Governor panel calling `router_health_stats`, empty-state copy when no outcomes recorded yet (live: `routes=0` this session) |
| Scheduler UI (#192) | @rahat010122 | **Implemented in this PR** (`screens/SchedulerPanel.tsx` in Governor): debounced `scheduler_parse` preview, bounded form, upsert/list/pause-resume, due count via `scheduler_due_missions {nowMs, advance}`. All verified live; QA mission left paused (backend has no delete command — follow-up filed) |
| Retry handoff + outline cache timings (#197) | @rahat010122 | **Implemented in this PR**: Governor retry timeline now renders a collapsible handoff packet (summary, reflection lessons, diagnostics, recommended model); Evals benchmark shows outline cold/cached ms, cache-hit, outline savings, discovered context files. Verified live (benchmark button → "Outline cold" metrics render) |
| Frontend tests + build | all | Baseline `main` was red: build failed TS1149/TS1192 (case-colliding `activityCenter.ts` vs `ActivityCenter.tsx` breaks case-insensitive filesystems) and 1 stale People test assertion. Both fixed here: **168/168 tests pass, `npm run build` succeeds** |
| Desktop smoke test vs merged backend | @TRahman2414 item, executed here | This script + report. @TRahman2414 please confirm/sign off on #205 |

## Notes

- New shared module `frontend-upgrade/src/desktopIpc.ts` pins the exact IPC payload keys
  (`bundleJson`/`dryRun`, `nowMs`/`advance`) with validators, covered by
  `frontend-upgrade/test/desktopIpc205.test.mjs` — the regression class behind #205/#206.
- #189 backend/frontend remainder and the #185 sign-off stay with their owners
  (@Ahnaf-Code55/@TRahman2414); #201 (vault picker) has merged. Nothing in this PR changes Rust.
- Known follow-ups: scheduler delete command (filed separately); router health stats are
  in-memory per session, so a fresh launch legitimately shows the empty state.
