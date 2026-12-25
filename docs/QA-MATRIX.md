# KOVA AGENT — Cross-OS Manual QA Smoke Matrix

Single repeatable QA checklist for verifying packaged KOVA AGENT builds before a release tag. Use it alongside [`automations/E2E-SMOKE-CHECKLIST.md`](../automations/E2E-SMOKE-CHECKLIST.md) (automated/HTTP probes) and [`RELEASE-CHECKLIST.md`](../RELEASE-CHECKLIST.md).

Status values: **PASS**, **FAIL**, **PARTIAL**, **NOT RUN**, **N/A**. Record the OS, version tag, commit, date, and real notes — never mark an item PASS without doing it.

## Release under test

| Field | Value |
| --- | --- |
| Version tag | `v0.8.13` |
| Commit | `d309a6cce` (Linux first pass, 2026-12-25) |
| Tester | `@hsaif2208-a11y` lane (automated/CLI pass on Linux) |
| OS | Linux (CachyOS/Arch, Wayland session) |

## First-pass matrix — Linux (v0.8.13, 2026-12-25)

This first pass covers the automated/CLI verification available on the Linux workstation. Desktop-GUI interactions that need a live app window were **not** exercised in this pass and are marked `NOT RUN` for the manual sweep.

| Area | Check | Linux | Windows | macOS | Notes |
| --- | --- | --- | --- | --- | --- |
| Install / launch | Release version consistent (`npm run check:links`), app builds, packaged installer launches | **PARTIAL** | NOT RUN | NOT RUN | Linux: `npm run check:links` → `✓ release links consistent at v0.8.13`; `npm --prefix frontend-upgrade run build` and `npm --prefix frontend-upgrade test` (100/100) pass; Rust `cargo test` (70 lib tests + 3 opencode-helper tests) + clippy clean. Actual installer/GUI launch not run in this pass. |
| Workspace switching | Switch company/personal workspace, inspector data stays scoped | **PASS** (tests) | NOT RUN | NOT RUN | `workspaces::tests::default_workspaces_are_isolated`, `workspace_id_validation_blocks_traversal`, `comms::tests::workspace_queries_stay_isolated`; frontend `workspace.test.mjs`, `workspaceController.test.mjs`, `peopleRevisions.test.mjs`. GUI click-through pending. |
| Relay chat | Send message, live `relay:message` event, workspace/room isolation | **PASS** (tests) | NOT RUN | NOT RUN | `relay::tests::workspace_boundary_isolates_rooms_and_messages`, `room_isolation_and_message_validation`, `relay_auth_helpers_fail_closed`, persistence/pruning tests; frontend `relayChat.test.mjs`. Live loopback send/stream smoke pending app launch. |
| Governor | Breakers trip/cool down/recover; budget ok/warn/exceeded; CLI status | **PARTIAL** (tests) | NOT RUN | NOT RUN | `governor::tests::circuit_breaker_trips_cools_down_and_recovers`, `budget_check_returns_ok_warn_and_exceeded`, `reflection_filter_matches_domain_and_query`; frontend `governorEvals.test.mjs`. `harness_cli_status` has no unit test and was not exercised in this pass; verify CLI status manually in the app. |
| Evals | `evals_run` fixed suite, history/compare, task-suite self-check | **PASS** (CLI/tests) | NOT RUN | NOT RUN | `python3 evals/run_evals.py self-check` → `6/6 task(s) valid`; Rust `evals::tests::compare_computes_exact_deltas`; frontend `governorEvals.test.mjs`. GUI Run eval pending. |
| Checkpoints | Save/restore round trip; untracked collision guard aborts restore | **PASS** (tests) | NOT RUN | NOT RUN | `checkpoint::tests::checkpoint_restore_aborts_on_untracked_file_collision`, `checkpoint_restore_aborts_on_file_dir_conflicts_both_directions`, `checkpoint_save_list_and_restore_round_trip`, `valid_cp_id_blocks_traversal`. GUI restore confirmation pending. |
| Vault | Secret names validated; round trip with `0600` permissions; no plaintext on disk | **PASS** (tests) | NOT RUN | NOT RUN | `secrets::tests::vault_round_trip_and_unix_mode_0600`, `validates_secret_names`, `keychain_entry_keeps_no_plaintext_on_disk`. |
| Keyboard / theme | Light/dark toggle, keyboard shortcuts, command palette, focus visibility | **PARTIAL** (tests) | NOT RUN | NOT RUN | Frontend `shortcuts.test.mjs`, `palette.test.mjs`, `uiStates.test.mjs`, `storage.test.mjs` (theme persistence) pass; visual light/dark contrast and Tab-order pass in the live app pending. |

### First-pass command log (Linux, 2026-12-25)

```text
$ npm run check:links
✓ release links consistent at v0.8.13

$ cargo test --manifest-path src-tauri/Cargo.toml
test result: ok. 70 passed; 0 failed (lib) + 3 passed; 0 failed (opencode helper tests)

$ cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings
Finished

$ npm --prefix frontend-upgrade test
tests 100 / pass 100 / fail 0

$ npm --prefix frontend-upgrade run build
✓ built

$ python3 evals/run_evals.py self-check
self-check: 6/6 task(s) valid

$ node automations/smoke-check.mjs
summary: 1 pass, 0 fail, 5 skip (server checks skipped because the app was not running)
```

## Manual sweep checklist (all OS)

Use a fresh packaged build from the release tag and record each row in the template below.

1. **Install / launch:** install the OS package; launch from the desktop entry; confirm the window opens and shows the release version.
2. **Workspace switching:** switch between Company and Personal; confirm each screen shows workspace-scoped data and no stale state.
3. **Relay chat:** start relay if needed; send a message; confirm it appears and a live event updates; verify a second workspace does not see the room/messages.
4. **Governor:** trip a breaker / check budget status / verify CLI status labels; confirm recovery after cooldown.
5. **Evals:** run the eval suite from the Evals screen; confirm history updates and compare view renders.
6. **Checkpoints:** save a checkpoint, leave an untracked file colliding with a snapshot path, attempt restore, confirm the restore aborts and the untracked file is preserved.
7. **Vault:** add, reveal, and delete a test secret; confirm nothing leaks to logs/plaintext files.
8. **Light/dark + keyboard:** toggle theme; tab through navigation, modals, and forms; confirm focus is visible and shortcuts/palette work.

## Results template

Copy this table per OS/release when running the manual pass:

| Area | Linux | Windows | macOS | Notes / evidence |
| --- | --- | --- | --- | --- |
| Install / launch | | | | |
| Workspace switching | | | | |
| Relay chat (send/live/isolation) | | | | |
| Governor (breakers/budget/CLIs) | | | | |
| Evals | | | | |
| Checkpoints (untracked guard) | | | | |
| Vault | | | | |
| Light/dark keyboard navigation | | | | |

**Sign-off:** all rows PASS (or explicitly accepted with issue links) before tagging the release.

## Wave 2/3 live verification \u2014 Windows (v0.8.14, 2026-12-25, @hsaif2208-a11y)

Ran `automations/qa-wave-verification.mjs` against the debug app via CDP (Issues #194, #199,
#186, #181, plus Saif slices of #112/#115): **52/54 PASS**. Full evidence:
`automations/evidence/issue194-199-186-181-qa-wave.json`, narrative in
`automations/QA-WAVE-VERIFICATION.md`. `cargo test` 142+3 passed, clippy clean.

| Area | Windows result |
| --- | --- |
| Scheduler parse/next-run/due-advance (#194/#199) | PASS (14 checks; weekdays Fri->Mon 08:30 UTC, weekly +7d exact boundary) |
| BM25 reflection ranking + domain filter (#194) | PASS |
| Webhook -> job label filtering/priorities (#194) | PASS (unlabeled null, kova-auto 80, +bug 20, override honored) |
| LSP diagnostics rustc+tsc (#186) | PASS after fix (see QA wave report: verbatim-path + npx shim bugs) |
| Workspace bundle export/tamper (#186/#117 Saif slice) | PASS (6/6 tamper shapes rejected dry-run, no secret-like values in export) |
| Self-writing skills draft/write (#181) | PASS (agentskills frontmatter, overwrite refused) |
| ox_outline cache + benchmarks (#199) | PASS (2nd call cached 5/5; 91.9-97.7% byte savings; evals_benchmark_context ~151ms cold / ~79-97ms warm, trim 90.54%) |
| Offline -> reconnect (#112 Saif slice) | PASS no-stuck-UI + reconnect; FAIL explicit alert/retry UI (Rahat slice) |
| Palette keyboard-only (#115 Saif slice) | PASS Ctrl+K/type/Enter; FAIL quick-actions feature (Turjo/Rahat/Ahnaf slices, not yet built) |
| Linux / macOS | NOT RUN \u2014 no host available (tracked in #103) |
