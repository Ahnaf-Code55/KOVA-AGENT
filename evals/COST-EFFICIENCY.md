# KOVA AGENT — Cost-per-Task Efficiency Tracker

Owner: `@hsaif2208-a11y` (Skills/Evals Lab lane, [Issue #82](https://github.com/Ahnaf-Code55/KOVA-AGENT/issues/82)). Pairs with the [Weekly Model Scoreboard](SCOREBOARD.md) / Issue #66 and reuses its raw run telemetry in [`scoreboard/runs/`](scoreboard/runs/).

**Goal:** track real token usage, latency, turns, pass/fail, and cost USD per task type so the team knows which model tier to pick for small edits, bug fixes, multi-file refactors, and reviews.

- **Reusable CSV tracker:** [`scoreboard/cost-efficiency.csv`](scoreboard/cost-efficiency.csv) (header + populating rows; upsert by `(week_of, task_id, model_id)`).
- **Task-type mapping:** [`scoreboard/task-types.json`](scoreboard/task-types.json) (categories + which eval task belongs to which category).
- **Updater:** [`cost_efficiency.py`](cost_efficiency.py) — reads `scoreboard/runs/*.json` from `run_scoreboard.py`, computes cost metrics, upserts rows, and prints the weekly best-value summary.
- **Raw source for the initial sample:** [`scoreboard/runs/2026-12-24-weekly.json`](scoreboard/runs/2026-12-24-weekly.json).

## Task categories

| Category (`task_type`) | Label | Definition | Real samples in initial table |
| --- | --- | --- | --- |
| `small_edit` | Small edits / single-file features | Single-file change or small feature with a clear local check. | Yes — `py-semver-bump`, `js-request-gate`, `js-log-trimmer` |
| `bug_fix` | Bug fixes | Diagnose and fix a failing behavior against a regression check. | Yes — `js-debounce`, `py-lease-glob`, `py-secure-slice` |
| `multi_file_refactor` | Multi-file refactors | Behavior-preserving change spanning several files/modules (e.g. extract helper, migrate callers). | **No real samples yet** — template and script support it; add the first real task run. |
| `review` | Reviews | Review a diff/PR for correctness/security with expected findings. | **No real samples yet** — template and script support it; add the first real task run. |

To add a real task: map its `task_id` in `scoreboard/task-types.json` (or add a row manually in the CSV) and record the telemetry from the harness that actually ran it.

## Reusable template

### CSV columns (`scoreboard/cost-efficiency.csv`)

| Column | Meaning |
| --- | --- |
| `week_of`, `run_date` | ISO dates; week bucket and run day. |
| `task_id`, `task_name` | Stable task identifier and human title. |
| `task_type` | `small_edit` \| `bug_fix` \| `multi_file_refactor` \| `review` (see table above). |
| `model_family`, `model_id` | Scoreboard family (`Claude`, `Codex`, `Gemini`, `OpenCode`) and exact model ID. |
| `tier` | `free` or `paid` (paid rows should carry real provider cost from telemetry). |
| `turns` | Number of assistant turns/steps reported by the harness (OpenCode `step_finish` count). |
| `duration_ms` | Wall-clock duration of the attempt in milliseconds. |
| `result` | `pass` or `fail` — pass requires hidden verification checks to exit 0 and no timeout. |
| `tokens_in`, `tokens_out`, `tokens_cache_read`, `tokens_cache_write`, `tokens_total` | Token usage from the harness telemetry; `tokens_total = in + out (incl. reasoning) + cache_read`. |
| `cost_usd` | Estimated provider cost in USD reported by the harness for this attempt (`step_finish.part.cost`); `$0` for free models. |
| `cost_per_task_usd` | `cost_usd` for the attempt (same value; kept explicit for pivot tables). |
| `cost_per_pass_usd` | `cost_usd` when `result = pass`, blank on fail (so the column sums to cost per passed task). |
| `cost_per_1k_tokens_usd` | `cost_usd ÷ tokens_total × 1000` (blank if no tokens). |
| `notes` | Anomalies: timeout, failed checks, cache hit %, tokens saved vs reference, over initial token target. |

### Markdown row template (copy into a weekly notes/PR table)

```markdown
| Task | Category | Model (tier) | Turns | Duration | Result | Total tokens | Cache hit | Est. cost USD | Cost / pass USD | Notes |
| --- | --- | --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | --- |
| `<task-id>` | `<small_edit|bug_fix|multi_file_refactor|review>` | `<model-id>` (`free|paid`) | `<n>` | `<seconds>s` | PASS/FAIL | `<tokens>` | `<pct>%` | `$<cost>` | `$<cost>` / — | `<notes>` |
```

### Update workflow

```bash
# 1. Produce real telemetry (fresh fixture-only workspaces, hidden tests, turns/duration/cost)
python evals/run_scoreboard.py --out evals/scoreboard/runs/<YYYY-MM-DD>-weekly.json --timeout 240

# 2. Map any new tasks in evals/scoreboard/task-types.json, then upsert the cost tracker + summary
python evals/cost_efficiency.py --run evals/scoreboard/runs/<YYYY-MM-DD>-weekly.json

# 3. For a task run outside run_scoreboard.py, add one CSV row using the template above
#    (or pass a JSON file with the same `results` shape to cost_efficiency.py).
```

Only real runs belong in the tracker. Provider-quota/auth blocks (`status: "blocked"` in scoreboard JSON) are skipped by `cost_efficiency.py` and called out separately in the weekly summary — never turned into $0-pass estimates.

## Initial sample table — 12 real KOVA AGENT task runs (6 tasks × 2 free models)

Source: `evals/scoreboard/runs/2026-12-24-weekly.json` (Windows 11, OpenCode CLI v2.0.31, 2026-12-24). Every row is a real attempt in a fresh fixture-only workspace with hidden tests verified afterwards. "Est. cost USD" is the harness-reported provider cost (`$0.0000` for free OpenCode models).

| Task | Category | Model (tier) | Turns | Duration | Result | Total tokens | Cache hit | Est. cost USD | Cost / pass USD | Notes |
| --- | --- | --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | --- |
| `js-debounce` | `bug_fix` | `deepseek-v4.1-flash-free` (free) | 3 | 18.4s | PASS | 27,318 | 70.8% | $0.0000 | $0.0000 | over initial token target |
| `js-debounce` | `bug_fix` | `mimo-v2.6-flash-free` (free) | 8 | 58.2s | PASS | 76,304 | 92.3% | $0.0000 | $0.0000 | over initial token target |
| `py-lease-glob` | `bug_fix` | `deepseek-v4.1-flash-free` (free) | 5 | 121.1s | FAIL | 69,918 | 61.3% | $0.0000 | — | failed checks; over initial token target |
| `py-lease-glob` | `bug_fix` | `mimo-v2.6-flash-free` (free) | 2 | 240.7s | FAIL | 16,475 | 85.4% | $0.0000 | — | timeout; over initial token target |
| `py-secure-slice` | `bug_fix` | `deepseek-v4.1-flash-free` (free) | 6 | 38.6s | PASS | 62,905 | 79.9% | $0.0000 | $0.0000 | over initial token target |
| `py-secure-slice` | `bug_fix` | `mimo-v2.6-flash-free` (free) | 8 | 130.2s | PASS | 92,537 | 91.1% | $0.0000 | $0.0000 | over initial token target |
| `js-log-trimmer` | `small_edit` | `deepseek-v4.1-flash-free` (free) | 3 | 20.7s | PASS | 30,418 | 75.6% | $0.0000 | $0.0000 | over initial token target |
| `js-log-trimmer` | `small_edit` | `mimo-v2.6-flash-free` (free) | 4 | 240.9s | FAIL | 54,305 | 79.5% | $0.0000 | — | timeout; over initial token target |
| `js-request-gate` | `small_edit` | `deepseek-v4.1-flash-free` (free) | 3 | 16.6s | PASS | 27,183 | 65.8% | $0.0000 | $0.0000 | over initial token target |
| `js-request-gate` | `small_edit` | `mimo-v2.6-flash-free` (free) | 4 | 58.0s | PASS | 35,914 | 90.7% | $0.0000 | $0.0000 | over initial token target |
| `py-semver-bump` | `small_edit` | `deepseek-v4.1-flash-free` (free) | 10 | 49.6s | PASS | 107,330 | 88.8% | $0.0000 | $0.0000 | over initial token target |
| `py-semver-bump` | `small_edit` | `mimo-v2.6-flash-free` (free) | 7 | 100.5s | PASS | 76,613 | 92.1% | $0.0000 | $0.0000 | over initial token target |

**Tier coverage note:** paid tiers — Claude `tokenharbor/claude-sonnet-5.5`, Codex-family `tokenharbor/gpt-6-luna`, Gemini `tokenharbor/gemini-3.8-flash` — were attempted in the same sweep but Token Harbor rejected them before execution with `provider.quota` HTTP 402 (no active plan / wallet balance). They have **no cost/pass rows** here; rerun the sweep after adding a plan/API keys to populate paid-tier rows.

## Weekly summary — week of 2026-12-24

| Task type | Model | Tier | Passed | Pass rate | Turns | Avg duration | Total tokens | Cost USD | Cost / pass USD |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `small_edit` | `opencode/deepseek-v4.1-flash-free` | free | 3/3 | 100.0% | 16 | 29.0s | 164,931 | $0.0000 | $0.000000 |
| `small_edit` | `opencode/mimo-v2.6-flash-free` | free | 2/3 | 66.7% | 15 | 133.1s | 166,832 | $0.0000 | $0.000000 |
| `bug_fix` | `opencode/deepseek-v4.1-flash-free` | free | 2/3 | 66.7% | 14 | 59.4s | 160,141 | $0.0000 | $0.000000 |
| `bug_fix` | `opencode/mimo-v2.6-flash-free` | free | 2/3 | 66.7% | 18 | 143.0s | 185,316 | $0.0000 | $0.000000 |
| `multi_file_refactor` | — | — | — | — | — | — | — | — | — |
| `review` | — | — | — | — | — | — | — | — | — |

### Best-value recommendations (based on real data above)

1. **Small edits:** pick **`opencode/deepseek-v4.1-flash-free`** — 3/3 passed vs MiMo 2/3, with ~4.6× lower average duration (29.0s vs 133.1s) and similar total tokens (164,931 vs 166,832) at $0. MiMo's one small-edit failure was a 240s timeout on `js-log-trimmer`; do not use MiMo for time-boxed edits on this evidence.
2. **Bug fixes:** pick **`opencode/deepseek-v4.1-flash-free`** — tied 2/3 pass rate with MiMo, but lower total tokens (160,141 vs 185,316), lower average duration (59.4s vs 143.0s), and no timeouts; the shared failure is `py-lease-glob` (deepseek returned a wrong dedup result; MiMo timed out at 240s), so neither is a safe default for lease-pattern bugs yet.
3. **Multi-file refactors:** **no real samples yet — no recommendation.** Add at least 3 refactor tasks to `task-types.json`/the suite, run them through `run_scoreboard.py`, then update this section via `cost_efficiency.py`.
4. **Reviews:** **no real samples yet — no recommendation.** Add a review task with expected findings + hidden rubric checks, then rerun.
5. **Paid tiers (Claude / Codex-family / Gemini):** **no cost-per-dollar recommendation possible this week** — provider quota blocked before execution. Once a Token Harbor plan/balance or direct API keys are available, rerun `run_scoreboard.py`; paid `cost_usd` values will populate `$/pass` directly and should be compared against the free baseline on pass rate first, then `cost_per_pass_usd` and duration.
6. **General signal:** free DeepSeek V4.1 Flash is the best-value choice among the models that actually ran ($0, highest pass rate in `small_edit`, tied-highest in `bug_fix`, much faster). Among failing runs, MiMo hit the 240s timeout on 2 tasks while DeepSeek had 1 wrong-answer failure — if using MiMo, raise timeouts and expect slower turns (8 turns vs 4–7 on several tasks).

### Caveats

- Only **two free models** produced completed runs; **six small tasks** are a small sample and all initial per-task total-token targets were exceeded because OpenCode system/tool context + cache reads dominate. Use relative comparisons, not the initial token targets, until recalibrated.
- All completed runs are **free tier** ($0), so `cost_per_pass_usd` is $0 and the "value per dollar" dimension is saturated; paid-tier value ordering is untested until quota/keys allow real paid runs.
- `turns` is the number of OpenCode `step_finish` assistant steps; `duration_ms` is wall-clock including model and tool time; `cost_usd` is the CLI-reported estimated provider cost.
- No estimates are fabricated for blocked models or missing categories.
