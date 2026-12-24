# Cross-Workspace Data Leak Audit (Issue #111)

Owner: `@hsaif2208-a11y` (repro script + pass/fail table slice) · Test: [`cross-workspace-audit-test.mjs`](cross-workspace-audit-test.mjs) · Evidence: [`evidence/issue111-cross-workspace.json`](evidence/issue111-cross-workspace.json) (**36/36 PASS**, 2026-12-24)

Split of record (Issue #111): backend audit `@Ahnaf-Code55`, security review of listeners/caches/errors `@TRahman2414`, rapid-switch frontend pass `@rahat010122`, **repro script + pass/fail table `@hsaif2208-a11y` (this doc)**. Each person posts at least one test case with its result before closing.

## Verdict

**No cross-workspace leaks remain in the workspace-scoped stores after this fix.** One real backend leak was found and fixed:

- **`command_history` and `team_members` had no `workspace_id` at all** (`history_add`/`history_list`/`team_list_members` were global). They are now workspace-scoped with a migration (legacy rows → `company`), validated workspace ids, and unit tests.

All other workspace stores were already scoped and verified live below.

## Audit inventory (every backend command group)

| Area | Commands | Workspace scoping |
| --- | --- | --- |
| People / messages / meetings (`comms.rs`) | `people_list/upsert`, `messages_list/send`, `meetings_list/create/add_note` | **Scoped** — required `workspaceId`, SQL `WHERE workspace_id = ?`; cross-workspace `meetings_add_note` updates 0 rows |
| AI team roster (`db.rs`) | `ai_team_list/upsert` | **Scoped** — PK `(workspace_id, id)`; same agent id in two workspaces stays separate |
| Command history (`db.rs`) | `history_add`, `history_list` | **FIXED** — was global; now required `workspaceId` + filter |
| Team members (`db.rs`) | `team_list_members` | **FIXED** — was global; now required `workspaceId` + filter |
| Usage/cost (`usage.rs`) | `usage_record/list/summary`, `usage_ingest_jsonl` | **Scoped** — required `workspaceId`, SQL filter |
| Relay (`relay.rs`) | `relay_list_rooms/messages`, `relay_send_message`, `relay_create_room`, HTTP room endpoints | **Scoped** — `(workspace_id, room_id)` keys + SQLite persistence |
| Workspaces (`workspaces.rs`) | `workspace_list/switch/create` | Store of workspaces itself; switch validates id exists |
| Tasks document (`hive.rs` + frontend `tasks.ts`) | `hive_read_tasks`, `hive_write_tasks` | **Shared document, frontend-partitioned** — one `tasks.json`; frontend filters/merges strictly by per-task `workspaceId` (`extractWorkspaceTasks`/`mergeWorkspaceTasks`). Backend accepts the whole document; residual risk noted below |
| Global-by-design (not workspace data) | `config_*`, `secrets_*`, `hive_health/board/list_agents/read_memory` (global hive), `governor_*` (budgets/breakers/reflections), `evals_*`, `harness_lease_*`/`handoff_*`, `audit_*`, `event_stream_*`, `routines_*`, `replay_*`, `checkpoint_*` (git refs), `fs_*`/`git_diff_summary` (path-based), `pty_*`, `desktop_control_status`, `smtp_status`, webhook server/events (global listener) | No `workspaceId` parameter; these are app-global surfaces, recorded here so they are not mistaken for leaks |

Invalid workspace ids (`../escape`, `a/b`, empty) are rejected by scoped commands instead of being treated as an empty/default workspace.

## Live repro results (2026-12-24, Windows 11, KOVA AGENT v0.8.13 debug build)

Two throwaway workspaces (`audit-a-111` / `audit-b-111`) were seeded with distinct markers through real IPC, using **the same person/agent/room ids in both** so any missing filter shows up immediately. Full machine-readable evidence: [`evidence/issue111-cross-workspace.json`](evidence/issue111-cross-workspace.json) — **36/36 checks PASS**.

### Backend (23 checks)

| # | Area | Check | Result |
| ---: | --- | --- | --- |
| 1 | people | A list has A marker, not B | PASS |
| 2 | people | B list has B marker, not A | PASS |
| 3 | messages | A messages isolated | PASS |
| 4 | messages | B messages isolated | PASS |
| 5 | meetings | A meetings isolated | PASS |
| 6 | meetings | B meetings isolated | PASS |
| 7 | meetings | Cross-workspace `meetings_add_note` (B id-space on A meeting) returns false, no update | PASS |
| 8 | ai_team | Same agent id isolated (A) | PASS |
| 9 | ai_team | Same agent id isolated (B) | PASS |
| 10 | usage | A usage list isolated | PASS |
| 11 | usage | B usage list isolated | PASS |
| 12 | usage | A summary contains only A models | PASS |
| 13 | usage | B summary contains only B models | PASS |
| 14 | history | A history isolated (new `workspace_id` filter) | PASS |
| 15 | history | B history isolated (new `workspace_id` filter) | PASS |
| 16 | team_members | Scoped listing works for both (0 seeded rows in audit workspaces) | PASS |
| 17 | relay | Same room id isolated (A) | PASS |
| 18 | relay | Same room id isolated (B) | PASS |
| 19–23 | invalid-id | `people_list`, `usage_list`, `ai_team_list`, `history_list`, `team_list_members` reject `../escape` / `a/b` / empty ids | PASS (all `invalid workspace_id`) |

### Frontend screens (13 checks, UI switching via Workspace settings `<select>`)

| # | Area | Check | Result |
| ---: | --- | --- | --- |
| 24 | switch | UI switch to Audit A (`activeId=audit-a-111`) | PASS |
| 25 | switch | UI switch to Audit B (`activeId=audit-b-111`) | PASS |
| 26 | People | In A: A person marker visible, B absent | PASS |
| 27 | Meetings | In A: A meeting marker visible, B absent | PASS |
| 28 | AI Team | In A: A agent marker visible, B absent | PASS |
| 29 | Overview | In A: no other-workspace seed markers | PASS |
| 30 | People | In B: B person marker visible, A absent | PASS |
| 31 | Meetings | In B: B meeting marker visible, A absent | PASS |
| 32 | AI Team | In B: B agent marker visible, A absent | PASS |
| 33 | Overview | In B: no other-workspace seed markers | PASS |
| 34 | rapid-switch | People A→B: no stale A marker in the first 5 samples (~140 ms apart), B marker settles, A absent after settle | PASS |
| 35–36 | switch | Active workspace confirmed by backend `workspace_list` after each UI switch | PASS |

## Code changes

- **`src-tauri/src/db.rs`**
  - `command_history` / `team_members` gain `workspace_id` (fresh schema + idempotent migration `migrate_workspace_columns`; legacy rows default to `company`). `team_members` PK is `(workspace_id, id)` on fresh installs.
  - `history_add({ workspaceId, agentId, text })`, `history_list({ workspaceId, agentId?, limit? })`, `team_list_members({ workspaceId })` now require + validate + filter by workspace. Row structs expose `workspaceId`. No in-repo frontend callers existed for these three commands, so no frontend changes were needed.
  - Unit tests: `history_and_team_members_are_workspace_isolated`, `workspace_migration_defaults_legacy_rows_to_company`.
- **`docs/BACKEND-API.md`** — documents the new required `workspaceId` parameters.
- **`automations/cross-workspace-audit-test.mjs`** — live repro (seed A/B, backend checks, invalid-id checks, UI switching via the Workspace settings select, rapid A→B stale-flash sampling, restore original active workspace).
- **`automations/evidence/issue111-cross-workspace.json`** — raw 36-check PASS report.
- **`automations/README.md`** — links this audit/test/evidence.

## Residual risks / out of scope for this slice

- **Tasks document** (`hive_read_tasks`/`hive_write_tasks`): one shared `tasks.json` partitioned by the frontend per-task `workspaceId`. The backend does not enforce that a write only touches the caller's workspace partition; a buggy/hostile local caller could overwrite other workspaces' tasks in the shared file. Tracked here as a design note for the backend owner; the frontend filter/merge itself was exercised indirectly (Overview/Tasks screens showed no cross markers).
- **Global-by-design surfaces** (governor/evals/leases/handoffs/audit/events/config/secrets/routines/replay/checkpoints/pty/webhooks) have no workspace parameter by design; they are listed above so reviewers don't mistake them for missing filters.
- Frontend rapid-switch sampling ran on one Windows host with the current shell (rail groups + Settings select). `@rahat010122`'s broader stale-flash pass and `@TRahman2414`'s listener/cache/error review are separate slices of #111.

## Reproduce

```bash
cargo test --manifest-path src-tauri/Cargo.toml history_and_team_members_are_workspace_isolated workspace_migration_defaults_legacy_rows_to_company
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings
# Live (Windows debug build + Vite dev server on 5173 + WebView2 CDP on 9222):
node automations/cross-workspace-audit-test.mjs automations/evidence/issue111-cross-workspace.json
# summary: {"result":"PASS","passed":36,"total":36}
```

Cleanup after a live run: stop the app, delete rows with `workspace_id IN ('audit-a-111','audit-b-111')` from `people/messages/meetings` (comms.db), `ai_team_agents/command_history/team_members` (kova-agent.db), `usage_events` (usage.db), `relay_messages/relay_rooms` (relay.db), and remove the two audit entries from `workspaces.json` (restore `activeId`). This run's cleanup deleted: comms people 2 / messages 12 / meetings 12, usage 12, relay messages 12 + rooms 2, history 12, ai_team 2 (duplicated seeds from development runs); vault untouched (`{}`), active workspace restored to `company`.
