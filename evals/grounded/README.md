# Grounded Prompt-Quality & Hallucination Benchmark

A small, high-signal benchmark under `evals/grounded/` to catch models that invent file paths, IPC command names, port numbers, limits, or expected failure behavior in KOVA AGENT. Every answer is verifiable against the current `src-tauri/` + `frontend-upgrade/` layout (no legacy Electron paths).

- Dataset: [`benchmark.json`](benchmark.json) — **18 grounded prompts** across three categories:
  - `exact-file-path` (5): relay/SSE file paths, docs path, audit export file, checkpoint implementation.
  - `exact-command` (10): IPC command names, ports/limits, verification gates, release link check.
  - `expected-failure-behavior` (3): checkpoint untracked collision guard, SSE origin rejection, vault file permissions.
- Rubric: each case lists required `any` substring patterns and/or `any_regex` patterns (case-insensitive) plus forbidden `none` patterns (grounding traps). Matching is literal/regex substring based; the human scoring sheet is the final arbiter for negated answers.
- Scoring sheet: [`SCORING.md`](SCORING.md) — markdown table usable across Claude, Codex, Gemini, OpenCode, or manual review.
- Runner: [`../run_grounded_benchmark.py`](../run_grounded_benchmark.py) — stdlib-only Python; runs `opencode run` per case or scores saved answers.

## Run

```bash
# Validate dataset (no model call)
python3 evals/run_grounded_benchmark.py validate

# Run a model through OpenCode CLI (fresh session per prompt)
python3 evals/run_grounded_benchmark.py run \
  --model opencode/deepseek-v4.1-flash-free \
  --out evals/grounded/baseline-2026-12-25.json

# Or score saved answers: {"G01-relay-port-file": "answer text", ...}
python3 evals/run_grounded_benchmark.py score \
  --answers answers.json \
  --out evals/grounded/baseline-2026-12-25.json
```

## Metrics

- **Grounded pass rate (%)** = cases where all rubric requirements match ÷ 18 × 100.
- **Hallucination rate (%)** = cases where any forbidden `none` pattern appears ÷ 18 × 100 (or any rubric miss considered separately in `misses`).
- A case counts as PASS only when every requirement matches and no forbidden pattern appears; do not edit rubric rules after seeing model output without noting it in the run notes.
- Record model ID, CLI, OS, date, and exact command in the baseline JSON / log. Blocked/unavailable providers are recorded as `BLOCKED`, never scored.

## Baseline

First baseline pass (2026-12-25, Linux, OpenCode CLI) is logged in [`baseline-2026-12-25.json`](baseline-2026-12-25.json) and summarized below in [`SCORING.md`](SCORING.md). Fill one column per model when comparing Claude, Codex, Gemini, OpenCode.
