# #199 Wave 3 completion run — closing the four matrix gaps from PR #210

Script: `automations/qa-wave3-completion.mjs` · Evidence: `automations/evidence/issue199-wave3-completion.json` (19/19 PASS) and `automations/evidence/issue199-wave3-pyright.json` (4/4 PASS, pyright-only PATH). Live CDP run against the debug app, 2026-12-25 (Friday).

## Matrix rows closed

| #199 row | Result |
| --- | --- |
| `weekdays at 08:30` from Saturday / Sunday → Monday | **PASS** — Rust unit test `weekdays_from_saturday_and_sunday_land_on_monday` (new in this PR) pins Sat 10:00, Sun 01:00/10:00 → Monday 08:30, plus Fri 07:00 same-day and Monday-exact → Tuesday. Live IPC cannot fabricate the creation instant, so the live run instead proves the observable contract: Friday-created mission schedules Monday 08:30, is **not due** Sat/Sun, is due exactly Monday 08:30, and advances to Tuesday 08:30 |
| `weekly on wednesday 10:00` exact boundary +7d; due runner advance | PASS (already in PR #210; unchanged) |
| `scheduler_due_missions advance:true` returns only unpaused, advances atomically | PASS — paused mission excluded even when past-due; unpaused due mission included |
| `ox_outline` cached false→true, **invalidates after file edit** | PASS — temp repo: 1st call `cached:false`, 2nd `cached:true`; after appending `delta_new_fn`, 3rd call `cached:false` and outline contains the new fn |
| `ox_related_files` creates `graph-*.json` under `<cache_dir>/kova-agent/ox-ctx/` and reuses it | PASS — new graph file appears on 1st call against a fresh temp repo (3→4→5 across runs), second call creates none |
| `evals_benchmark_context` cold vs warm + savings for release notes | PASS in PR #210 (~151ms cold / ~79–97ms warm, trim 90.54%, outline savings 91.9–97.7% per file) |
| Python LSP: ruff concise parsing | PASS live (ruff 0.17.8, installed for this run): `broken.py:1:12 invalid-syntax…` and `undef.py:1:5 F821 Undefined name` |
| Python LSP: pyright `--outputjson` parsing | PASS live (pyright 1.1.414 via pip, pyright-only PATH run): `broken.py:1:11 "(" was not closed`, `undef.py:1:5 "totally_undefined_name_199" is not defined` — both `source:"pyright"` |
| `fileFilter` / `severityFilter` combinations | PASS — `fileFilter=undef.py, severityFilter=error` narrows to exactly that file's error under both tools |
| Retry handoff: `lastError` extracts rustc/tsc/ruff diagnostics, errors before warnings | PASS — tsc excerpt extracted (`Widget.tsx:18:4 TS2322`, source `tsc`); mixed cargo excerpt (warning line first) returns packet order `error,warning`; summary lists `file:line:col [severity] message` |
| Retry handoff: top-5 BM25 reflections attached | PASS — seeded 6 domain reflections matching the query token; packet carries exactly 5, each `[domain] lesson` prefixed |
| Retry handoff: `summary` populated even when breaker/budget halts | PASS — budget halt (`$9999.00/$5.00`): `shouldRetry=false` but summary starts `Retry attempt 1/3: cost budget exceeded…` with diagnostics attached; attempt-cap halt likewise (`max retry attempts (3) reached`). Happy path: `shouldRetry=true` with a recommended model in the packet |

## Bugs found

None in the Wave 3 backend surface. The two initial Sat/Sun live-check failures were
test-design errors (a Friday-created weekday mission is legitimately not due on Saturday);
the calendar math itself is pinned by the new unit test above.

## Gates

- `cargo test --lib scheduler`: 5 passed (incl. the new weekend test)
- Full `cargo test` + clippy: see PR #218-style gate run in this PR (recorded in PR body)
- No `src-tauri` behavior changes — test-only Rust addition

## Environment note

PR #210 recorded Python LSP as skipped (no ruff/pyright on host). For this run:
`python -m pip install --user ruff pyright` (ruff 0.17.8, pyright 1.1.414) and the app was
launched with `%APPDATA%\Python\Python314\Scripts` on PATH. The pyright-only run used a
PATH containing only `pyright.exe` (+ node/cargo), forcing the `run_python_diag`
fallback past ruff. QA machines without these tools will still record python as skipped —
that is the honest signal, unchanged.
