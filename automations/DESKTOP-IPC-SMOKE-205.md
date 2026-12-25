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
| Scheduler UI (#192) | @rahat010122 | Landed on main via #217 during this PR cycle (Governor panel + `schedulerUi.ts`); this PR originally carried a duplicate panel, removed at merge-conflict resolution in favor of the merged implementation. Smoke-verified live regardless: parse/upsert/due/toggle IPC + panel preview render; QA mission paused then deleted via scheduler_delete (#219, this PR updates the smoke to prove delete/not-found/invalid-id) |
| Retry handoff + outline cache timings (#197) | @rahat010122 | Outline metrics landed via #217 (optional-field tolerant); this PR adds the collapsible retry handoff packet in Governor (summary, reflection lessons, diagnostics, recommended model) alongside #217's copy-summary button. Verified live (benchmark button -> "Outline cold" metrics render) |
| Frontend tests + build | all | Baseline `main` was red: build failed TS1149/TS1192 (case-colliding `activityCenter.ts` vs `ActivityCenter.tsx` breaks case-insensitive filesystems) and 1 stale People test assertion. Both fixed here: **167/167 tests pass, `npm run build` succeeds** |
| Desktop smoke test vs merged backend | @TRahman2414 item, executed here | This script + report. @TRahman2414 please confirm/sign off on #205 |

## Notes

- New shared module `frontend-upgrade/src/desktopIpc.ts` pins the exact IPC payload keys
  (`bundleJson`/`dryRun`, `nowMs`/`advance`) with validators, covered by
  `frontend-upgrade/test/desktopIpc205.test.mjs` — the regression class behind #205/#206.
- #189 backend/frontend remainder and the #185 sign-off stay with their owners
  (@Ahnaf-Code55/@TRahman2414); #201 (vault picker) has merged. Nothing in this PR changes Rust.
- Known follow-ups: scheduler delete command (#219, fixed in this PR); router health stats are
  in-memory per session, so a fresh launch legitimately shows the empty state.
