# KOVA AGENT — Evals & Benchmarks Lab

Owner: `@hsaif2208-a11y` (`evals/` lane, [Issue #4](https://github.com/Ahnaf-Code55/KOVA-AGENT/issues/4)).

This folder contains two complementary evaluation layers:

1. **Built-in context benchmarks (Rust backend):** `evals_run`, `evals_benchmark_context`, `evals_history`, and `evals_compare` in `src-tauri/src/evals.rs`, surfaced in the **Evals** screen. `evals_run` executes a fixed 3-case suite (`repo_map`, `trim_output`, `symbol_search`) and persists runs to `<hive>/eval-history.json`; `evals_benchmark_context` measures cold vs cached `ox_repo_map` latency and `ox_trim_output` byte savings. The latest recorded baseline for this repository lives in [`baselines/context-baseline.md`](baselines/context-baseline.md).
2. **Reproducible coding-task suite (this folder):** a self-contained benchmark of small coding tasks for comparing coding agents/models (Claude, Codex, Gemini, OpenCode, …). It is intentionally **not** wired into the backend IPC yet — the suite is plain JSON/Python/JS with no external dependencies, so it can run anywhere Python 3 and Node are available.

> No model scores are claimed in this repo until a real run is recorded in [`SCOREBOARD.md`](SCOREBOARD.md) with tokens and commands. Templates stay visibly empty rather than containing invented numbers.

## Coding-task suite layout

```text
evals/
├── README.md                  ← this file
├── run_evals.py               ← runner: list / self-check / prepare / verify
├── SCOREBOARD.md              ← weekly model scoreboard (template + rules)
├── scoreboard/
│   └── weekly-scoreboard.csv  ← append-only CSV for weekly runs
├── baselines/
│   ├── context-baseline.json  ← raw evals_run / evals_benchmark_context data
│   └── context-baseline.md    ← human-readable baseline summary
└── tasks/
    └── <task-id>/
        ├── task.json          ← prompt, tokenTarget, checks
        ├── fixture/           ← starting workspace given to the model
        ├── solution/          ← reference solution (never copied by `prepare`)
        └── tests/             ← checks copied into the workspace by `prepare`
```

### Task suite (6 tasks)

| ID | Language | Level | Token target (total / output) | What it tests |
| --- | --- | --- | --- | --- |
| `py-lease-glob` | Python | medium | 9,000 / 2,500 | Lease pattern normalization (`..`, `\`, trailing `/`, case-sensitivity) and deduplicated conflict results. |
| `js-debounce` | JavaScript | easy | 8,000 / 2,500 | Trailing-edge debounce: latest args, `this` binding, `cancel()`, `flush()`, `pending()`. |
| `py-secure-slice` | Python | medium | 10,000 / 3,000 | Reject path traversal/absolute paths/symlink escapes; clamp line range and 400-line cap. |
| `js-log-trimmer` | JavaScript | medium | 11,000 / 3,500 | Strip ANSI codes, collapse duplicate lines, prioritize diagnostics under `maxLines`, report omitted count. |
| `py-semver-bump` | Python | easy | 8,000 / 2,500 | Strict `+0.0.1` patch bump, atomic `package.json` update, CLI exit codes, no write on error. |
| `js-request-gate` | JavaScript | easy | 7,000 / 2,000 | Latest-request token gate for out-of-order async responses (`next`, `isCurrent`, `invalidate`). |

### Token targets

`tokenTarget.maxTotalTokens` is the per-attempt budget for **input + output tokens reported by the agent harness**; `tokenTarget.maxOutputTokens` is the output-token budget. Correctness is decided only by `checks`; token targets are a scoring budget used to compare efficiency (a task can pass but exceed its token target). Targets are initial estimates from task size — update them transparently in the PR/notes if real baselines show they are unrealistic.

## Runner commands

```bash
# List tasks and token targets
python evals/run_evals.py list
python evals/run_evals.py list --json

# Validate the whole suite: every fixture must FAIL its checks and every
# reference solution must PASS them (no model/API needed)
python evals/run_evals.py self-check

# Materialize a clean workspace for one model attempt (fixture + tests only)
python evals/run_evals.py prepare js-log-trimmer /tmp/kova-eval-trimmer

# Run the task's checks against a workspace after the agent finishes
python evals/run_evals.py verify js-log-trimmer /tmp/kova-eval-trimmer
```

Notes:

- On Windows use `py` or `python`; `<placeholder>` commands are resolved by the runner (`{python}` → current interpreter, `{node}` → `node` on `PATH`).
- `prepare` refuses to write into a non-empty directory so attempts never contaminate each other or the reference solution.
- `self-check` is the reproducibility gate for this suite; run it before changing any task.

## Model run protocol (for the weekly scoreboard)

1. Pick a task and prepare a fresh workspace with `run_evals.py prepare <task> <dest>`.
2. Start the model/CLI inside `<dest>` with the printed prompt as the task. Do not give it `solution/` or `tests/`.
3. Capture token usage from the harness:
   - KOVA: ingest the agent's JSONL log with `usage_ingest_jsonl({ workspaceId, agentId, path, modelHint })` and read `usage_summary({ workspaceId })` for `totalTokens`, `cacheReadTokens`, `cacheHitPct`, `totalCostUsd`.
   - Other CLIs: use their reported usage totals (or JSONL telemetry) for `input_tokens`, `output_tokens`, `cache_read_tokens`.
4. Run `run_evals.py verify <task> <dest>` and record pass/fail. If a test was skipped (for example symlink creation is unavailable on Windows without privileges), record the skip in `notes` rather than counting it silently.
5. Append one row per model/run to [`scoreboard/weekly-scoreboard.csv`](scoreboard/weekly-scoreboard.csv) and summarize the week in [`SCOREBOARD.md`](SCOREBOARD.md).

### Metric definitions

- **Pass rate (%)** = verified task passes ÷ tasks attempted × 100.
- **Cache hit %** = `cacheReadTokens ÷ (inputTokens + cacheReadTokens) × 100` from the harness usage summary (state the source if a CLI reports it differently).
- **Tokens saved (%)** = `(1 − totalTokens ÷ referenceTokens) × 100`, where `referenceTokens` is the recorded token total of a baseline run for the same task set (record which baseline was used). For context-only measurements, `ox_trim_output` savings are reported separately as `trim_saved_pct` from `evals_run` / ox-ctx output.

## Baseline

See [`baselines/context-baseline.md`](baselines/context-baseline.md) for the recorded cold/cached `ox_repo_map` timings, files scanned, repo-map bytes, and `ox_trim_output` byte savings, plus the raw JSON in [`baselines/context-baseline.json`](baselines/context-baseline.json).
