# Autonomous Self-Healing Runner Loop — Safety Verification (`#104`)

> Companion safety note for `src-tauri/src/runner.rs`, `src-tauri/src/checkpoint.rs`, `src-tauri/src/harness.rs`, and `frontend-upgrade/src/screens/Governor.tsx`.

## Verified Safety Controls

| Control | Implementation | Evidence / Test |
| --- | --- | --- |
| **Fail-closed untracked rollback** | `checkpoint_restore` (`src-tauri/src/checkpoint.rs:310-341`) checks every untracked path (including ignored files and escaping symlinks) before modifying any file or index entry, aborting without touching the working tree. | `checkpoint_restore_aborts_on_untracked_file_collision`, `checkpoint_restore_aborts_on_file_dir_conflicts_both_directions`, `checkpoint_restore_aborts_untracked_symlink_pointing_outside_repo` |
| **Stdout / stderr truncation caps** | `harness.rs` caps check stream reads at `MAX_CHECK_BYTES = 256 * 1024` (`256 KB`) with `CHECK_TIMEOUT = 60s`. `runner.rs:61` caps attached LSP diagnostics at `10` entries (errors prioritized before warnings). | `parse_compiler_errors`, `retry_handoff_packet_prioritizes_errors_and_attaches_reflections` |
| **Bounded retry & stop conditions** | `runner_retry_plan` / `runner_retry_step` clamp `max_attempts` to `1..=5` (default `3`) and stop immediately when circuit breaker is `open`, `attempt >= max_attempts`, or `budget.allowed == false`. Emits `retry_stopped` SSE event. | `retry_stop_triggers_on_open_breaker_attempt_cap_and_exceeded_budget` |
| **Human-in-the-loop pause / abort / rollback** | `Governor.tsx` exposes explicit **Pause / Resume**, **Abort & clear**, and **Rollback** (`checkpoint_restore`) controls on the live retry timeline. | `frontend-upgrade/test/retryTimeline.test.mjs` |
| **BM25 retrieval parity** | `evals/reflection_cases.json` + `evals/run_reflection_benchmark.py` (`10/10` recall@1 vs `0/10` baseline) matched by Rust parity test in `governor.rs`. | `bm25_hits_10_of_10_committed_reflection_benchmark_cases` |

## Follow-up review

The timeline keeps each checkpoint's original repository for confirmed rollback and displays the reported cumulative cost supplied to the runner. Pause prevents starting another step. Abort clears the timeline and discards late UI results; the current IPC cannot cancel a running backend step.

The runner currently records breaker outcomes and retrieves existing reflections. Recording a win or regression on exit and cancelling an in-flight step remain backend work. The benchmark measures retrieval recall, not end-to-end repair success.
