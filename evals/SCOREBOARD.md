# KOVA AGENT — Weekly Model Scoreboard

Owner: `@hsaif2208-a11y` (Skills/Evals Lab & Automations lane).

This scoreboard compares coding models/CLIs on KOVA's reproducible task suite ([`tasks/`](tasks/)) and context metrics. **It currently contains no real model runs** — the tables below are templates. Fill a row only after running the protocol in [`README.md`](README.md#model-run-protocol-for-the-weekly-scoreboard); never estimate or invent scores.

## What to compare

| Model family | Example CLI / host | Notes |
| --- | --- | --- |
| **Claude** | Claude Code | Record exact model ID/revision. |
| **Codex** | Codex CLI | Record exact model ID/revision. |
| **Gemini** | Gemini CLI | Record exact model ID/revision. |
| **OpenCode** | OpenCode CLI / desktop | Record which provider/model is selected inside OpenCode. |

Also record the repo commit, `ox-ctx`/KOVA version, OS, task suite size, and date for every row so results stay comparable across releases.

## Weekly summary (template)

### Week of: `<YYYY-MM-DD>`

- Repo commit: `<sha>`
- KOVA version / ox-ctx version: `<x.y.z>`
- Task suite: `<n>` tasks (`<list or "all">`)
- Evaluator: `@<github>`

| Model | Model ID / revision | CLI | Tasks passed | Pass rate | Tokens saved | Cache hit % | Cost (USD) | Notes |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| Claude | `<model-id>` | Claude Code | `0/0` | `—` | `—` | `—` | `—` | |
| Codex | `<model-id>` | Codex CLI | `0/0` | `—` | `—` | `—` | `—` | |
| Gemini | `<model-id>` | Gemini CLI | `0/0` | `—` | `—` | `—` | `—` | |
| OpenCode | `<provider/model>` | OpenCode | `0/0` | `—` | `—` | `—` | `—` | |

### Per-task outcomes (template)

| Task | Token target | Claude | Codex | Gemini | OpenCode |
| --- | --- | --- | --- | --- | --- |
| `py-lease-glob` | 9,000 / 2,500 | `—` | `—` | `—` | `—` |
| `js-debounce` | 8,000 / 2,500 | `—` | `—` | `—` | `—` |
| `py-secure-slice` | 10,000 / 3,000 | `—` | `—` | `—` | `—` |
| `js-log-trimmer` | 11,000 / 3,500 | `—` | `—` | `—` | `—` |
| `py-semver-bump` | 8,000 / 2,500 | `—` | `—` | `—` | `—` |
| `js-request-gate` | 7,000 / 2,000 | `—` | `—` | `—` | `—` |

Legend: `PASS` / `FAIL (reason)` / `PASS over budget` / `SKIP (reason)`.

## Context & compression baseline (fixed by release, not per model)

Record the built-in Rust benchmark numbers once per release/commit so model rows can reference them:

| Release / commit | Files scanned | Repo map bytes | Cold `ox_repo_map` (ms) | Cached `ox_repo_map` (ms) | Second call cached | `ox_trim_output` saved % | `evals_run` pass | Recorded by |
| --- | ---: | ---: | ---: | ---: | --- | ---: | --- | --- |
| See [`baselines/context-baseline.md`](baselines/context-baseline.md) | | | | | | | | |

## Rules

1. **One change at a time:** same task set, same prompts, same token accounting method within a week.
2. **Fresh workspaces only:** always use `python evals/run_evals.py prepare <task-id> <empty-dir>`; never let the model see `solution/` or `tests/`. Verify the agent did not read the reference files if the workspace is shared.
3. **Report the checks, not impressions:** a task counts as passed only when `run_evals.py verify` exits 0.
4. **Record tokens from telemetry:** store raw usage in the CSV (`input_tokens`, `output_tokens`, `cache_read_tokens`) so `tokens_saved_pct` and `cache_hit_pct` can be recomputed.
5. **Note skips and anomalies:** crashed runs, timeouts, skipped symlink tests, or retries go in `notes`; retries are separate rows (`attempt` suffix in notes).
6. **No secrets or personal data:** redact any keys, tokens, or private repo paths before committing rows.
