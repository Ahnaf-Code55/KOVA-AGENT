# KOVA AGENT — Weekly Model Scoreboard

Owner: `@hsaif2208-a11y` (Skills/Evals Lab & Automations lane).

This scoreboard compares coding models/CLIs on KOVA's reproducible task suite ([`tasks/`](tasks/)) and context metrics. Raw telemetry for the recorded week lives in [`scoreboard/runs/2026-12-24-weekly.json`](scoreboard/runs/2026-12-24-weekly.json). Automated sweeps use `python evals/run_scoreboard.py --out evals/scoreboard/runs/<date>-weekly.json`; each task runs in a fresh fixture-only workspace (hidden tests are overlaid only during verification).

## Week of: 2026-12-24

- Repo: `KOVA-AGENT` base commit `c2abd22` (v0.8.12) + this sweep's harness changes
- Task suite: 6 tasks (`js-debounce`, `js-log-trimmer`, `js-request-gate`, `py-lease-glob`, `py-secure-slice`, `py-semver-bump`)
- OS / CLI: Windows 11 Home 10.0.26300 x64 · OpenCode CLI `v2.0.31` (`opencode run --standalone --format json --auto`)
- Evaluator: `@hsaif2208-a11y`
- Reference model for tokens saved: `opencode/deepseek-v4.1-flash-free` (per-task baseline; see metric definitions)

| Model | Model ID / revision | CLI route | Tasks passed | Pass rate | Tokens saved | Cache hit % | Cost (USD) | Notes |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| **Claude** | `tokenharbor/claude-sonnet-5.5` | OpenCode CLI (tokenharbor) | — | — | — | — | — | **BLOCKED** before execution: `provider.quota` HTTP 402 — no active plan and wallet balance cannot cover this model (probe task `js-debounce`; excluded from pass-rate denominators) |
| **Codex** (OpenAI GPT family) | `tokenharbor/gpt-6-luna` | OpenCode CLI (tokenharbor) | — | — | — | — | — | **BLOCKED** before execution: `provider.quota` HTTP 402 — no active plan and wallet balance cannot cover this model (probe task `js-debounce`; excluded from pass-rate denominators) |
| **Gemini** | `tokenharbor/gemini-3.8-flash` | OpenCode CLI (tokenharbor) | — | — | — | — | — | **BLOCKED** before execution: `provider.quota` HTTP 402 — no active plan and wallet balance cannot cover this model (probe task `js-debounce`; excluded from pass-rate denominators) |
| **OpenCode** | `opencode/deepseek-v4.1-flash-free` | OpenCode CLI (opencode free) | **5/6** | **83.3%** | **0.00%** (baseline) | **77.05%** | $0.0000 | 325,072 total tokens · 265.1 s · failed `py-lease-glob` (duplicate requested pattern not deduplicated) · baseline for tokens saved |
| **OpenCode** | `opencode/mimo-v2.6-flash-free` | OpenCode CLI (opencode free) | **4/6** | **66.7%** | **−8.33%** | **89.63%** | $0.0000 | 352,148 total tokens · 828.4 s · failed `js-log-trimmer` (timeout at 240s; incomplete output) and `py-lease-glob` (timeout at 240s) |

### Per-task outcomes — completed OpenCode runs

| Task | Token target (total / output) | `deepseek-v4.1-flash-free` | `mimo-v2.6-flash-free` |
| --- | --- | --- | --- |
| `js-debounce` | 8,000 / 2,500 | **PASS** · 27,318 tok · 70.8% cache · over budget | **PASS** · 76,304 tok · 92.3% cache · over budget |
| `js-log-trimmer` | 11,000 / 3,500 | **PASS** · 30,418 tok · 75.6% cache · over budget | **FAIL (timeout 240s)** · 54,305 tok · 79.5% cache · over budget |
| `js-request-gate` | 7,000 / 2,000 | **PASS** · 27,183 tok · 65.8% cache · over budget | **PASS** · 35,914 tok · 90.7% cache · over budget |
| `py-lease-glob` | 9,000 / 2,500 | **FAIL** · 69,918 tok · 61.3% cache · over budget | **FAIL (timeout 240s)** · 16,475 tok · 85.4% cache · over budget |
| `py-secure-slice` | 10,000 / 3,000 | **PASS** · 62,905 tok · 79.9% cache · over budget | **PASS** · 92,537 tok · 91.1% cache · over budget |
| `py-semver-bump` | 8,000 / 2,500 | **PASS** · 107,330 tok · 88.8% cache · over budget | **PASS** · 76,613 tok · 92.1% cache · over budget |

**Claude / Codex / Gemini:** all three probes were rejected by the provider before any step (`provider.quota`, HTTP 402: "No active plan was found on this account … and the wallet balance can't cover this model"). They produced zero tokens and zero completed tasks; they are recorded as **BLOCKED**, not as 0% task failures. Re-run `evals/run_scoreboard.py` after adding a tokenharbor plan/balance or API keys — the same tasks, workspace isolation, and checks apply.

### Notes & anomalies for this week

- **Why only OpenCode rows have scores:** this machine has only OpenCode CLI + a Token Harbor key with no active paid plan/balance; Claude, Codex, and Gemini CLIs/credentials are not installed. The Codex-family row maps to an OpenAI GPT model (`tokenharbor/gpt-6-luna`) through OpenCode CLI; no literal Codex CLI / GPT-5-Codex model is available here.
- **Excluded run:** `opencode/big-pickle` was stopped after 2/6 tasks during this sweep (one task took 225 s; the remaining runs were cut to finish the weekly report) and is not included in the table above. It can be included in a later sweep with a longer timeout.
- **Token target recalibration:** all 12 completed attempts exceeded the initial per-task total-token target (7k–11k) because OpenCode's system/tool context and cache-read context dominate; output-token targets were exceeded on 5/12 attempts (deepseek: `py-lease-glob`, `py-semver-bump`; mimo: `js-log-trimmer`, `py-secure-slice`, `py-semver-bump`). These initial budgets should be recalibrated from real baselines in a follow-up so "over budget" stays meaningful.
- **Hidden tests:** `run_evals.py prepare` now copies only `fixture/`; `tests/` are overlaid only by `verify` after the model exits. No test or solution file was present in any model workspace.
- **Scope:** Windows 11 only; free OpenCode models only for completed runs. Scores are one attempt per task (no retries).

## Context & compression baseline (fixed by release, not per model)

| Release / commit | Files scanned | Repo map bytes | Cold `ox_repo_map` (ms) | Cached `ox_repo_map` (ms) | Second call cached | `ox_trim_output` saved % | `evals_run` pass | Recorded by |
| --- | ---: | ---: | ---: | ---: | --- | ---: | --- | --- |
| v0.8.11 / `a80617d` | 136 | 12,213 | 114 | 69 | true | 90.536% | 3/3 (MCP equivalent) | `@hsaif2208-a11y` |

Full baseline details: [`baselines/context-baseline.md`](baselines/context-baseline.md) · raw [`baselines/context-baseline.json`](baselines/context-baseline.json).

## Metric definitions (applied in the JSON/CSV)

- **Pass rate (%)** = verified task passes ÷ tasks attempted × 100. Blocked-before-execution probes are excluded from both numerator and denominator and shown as **BLOCKED**.
- **Total tokens** = `inputTokens + outputTokens + reasoningTokens (folded into output) + cacheReadTokens`, matching the fields in `src-tauri/src/usage.rs`.
- **Cache hit %** = `cacheReadTokens ÷ (inputTokens + cacheReadTokens) × 100` from summed OpenCode `step_finish` telemetry.
- **Tokens saved (%)** = `(1 − totalTokens ÷ referenceTokens) × 100`, where `referenceTokens` is the recorded per-task total of `--reference-model` (this week `opencode/deepseek-v4.1-flash-free`, because Claude was blocked). Negative means more tokens than the baseline; it is a relative efficiency metric only.
- **Cost (USD)** = summed `step_finish.part.cost` reported by OpenCode (all completed runs are free models → $0.0000).

## Reproducibility verification — 2026-12-25 (Linux, v0.8.13)

The recorded 2026-12-24 runs above were produced on Windows with OpenCode CLI. A Linux reproduction check confirmed the suite/runner contract on the current repo layout without inventing new scores:

- `python3 evals/run_evals.py self-check` → `self-check: 6/6 task(s) valid` (all fixtures fail, all reference solutions pass).
- `python3 evals/run_grounded_benchmark.py validate` → 18 grounded benchmark cases valid ([`grounded/`](grounded/README.md)).
- Claude/Codex/Gemini remain **BLOCKED** on this account until provider keys/plan balance are added; rerun `python3 evals/run_scoreboard.py` with real credentials to replace those rows. OpenCode free rows remain the only scored rows in the weekly table.

## Rules

1. **One change at a time:** same task set, same prompts, same token accounting within a week.
2. **Fresh workspaces only:** always use `evals/run_evals.py prepare` (fixture only) or `evals/run_scoreboard.py`; never let the model see `solution/` or `tests/`.
3. **Report the checks, not impressions:** a task counts as passed only when `run_evals.py verify` exits 0 (and the run was not timed out).
4. **Record tokens from telemetry:** keep raw usage in `scoreboard/runs/<date>-weekly.json` and the CSV (`input_tokens`, `output_tokens`, `cache_read_tokens`, `total_tokens`) so metrics can be recomputed.
5. **Name blocked runs honestly:** provider quota/auth failures before execution are `BLOCKED` with the exact error class/status, never 0% task failures and never estimated scores.
6. **Note skips and anomalies:** timeouts, retries, and excluded runs go in `notes`; retries are separate rows.
7. **No secrets or personal data:** redact keys, tokens, and private paths before committing rows or evidence.
