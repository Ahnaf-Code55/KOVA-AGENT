# Contributing to Evals

How to add a coding-task eval case or a grounded benchmark case, and how to score/report runs honestly. Skills themselves are covered in [`../skills/CONTRIBUTING.md`](../skills/CONTRIBUTING.md).

## 1. Add a coding-task eval case

Layout (the runner validates all of this in `evals/run_evals.py`):

```text
evals/tasks/<task-id>/
├── task.json      ← id, title, language, difficulty, prompt, tokenTarget, checks
├── fixture/       ← starting workspace the model sees (copied by `prepare`)
├── solution/      ← reference solution (never copied by `prepare`)
└── tests/         ← hidden tests (overlaid only by `verify`/`self-check`)
```

Rules:

- Folder name == `id` in `task.json`, lowercase kebab-case with a language prefix (`py-`, `js-`).
- `language` is one of the existing values (`python`, `javascript`); `difficulty` is `easy`/`medium`/`hard`.
- `prompt` is self-contained, names the function/CLI contract and the test command, and does not reveal `tests/` or `solution/`.
- `tokenTarget` has positive integers `maxTotalTokens` and `maxOutputTokens` — estimate from task size; update transparently in PR notes if real runs show it is off.
- `checks` is a non-empty list of shell command strings, each using `{python}` or `{node}` placeholders (resolved to the current interpreter / `node` on PATH), e.g. `"{python} -m unittest discover -s tests -t . -v"`.
- `fixture/` must fail the checks; `solution/` must pass them. Keep fixture and solution disjoint from `tests/`.

Minimal `task.json`:

```json
{
  "id": "py-example",
  "title": "Short imperative title",
  "language": "python",
  "difficulty": "easy",
  "prompt": "Task prompt with exact contract and test command.",
  "tokenTarget": { "maxTotalTokens": 8000, "maxOutputTokens": 2500 },
  "checks": ["{python} -m unittest discover -s tests -t . -v"]
}
```

### Steps: add, run, score

1. Create `evals/tasks/<task-id>/{task.json,fixture,solution,tests}`.
2. Validate structure and token targets:

```bash
python3 evals/run_evals.py list
python3 evals/run_evals.py self-check --task <task-id> --verbose
```

3. Confirm the whole suite still passes the gate:

```bash
python3 evals/run_evals.py self-check
```

4. Add a row to the task table in [`README.md`](README.md) and map `<task-id>` to a category in `evals/scoreboard/task-types.json`.
5. Score an attempt (manual or via `run_scoreboard.py`):

```bash
python3 evals/run_evals.py prepare <task-id> /tmp/kova-eval-<task-id>
# run the model inside /tmp/kova-eval-<task-id> with the prompt from task.json
python3 evals/run_evals.py verify <task-id> /tmp/kova-eval-<task-id>
```

6. Record the result only from a real run: raw JSON under `evals/scoreboard/runs/`, a row in `evals/scoreboard/weekly-scoreboard.csv`, and summary in `SCOREBOARD.md` if the run is part of the weekly sweep. Token/cost numbers come from the harness (`step_finish` events) — never estimated. If a provider is blocked, record `BLOCKED` and exclude it from the pass-rate denominator.

## 2. Add a grounded benchmark case

Dataset: `evals/grounded/benchmark.json` (must stay 15–20 cases; currently 18). Runner: `evals/run_grounded_benchmark.py`.

Case shape:

```json
{
  "id": "G19-short-slug",
  "category": "exact-file-path",
  "prompt": "One verifiable question about KOVA-AGENT.",
  "rubric": [
    { "requirement": "names src-tauri/src/foo.rs", "any": ["src-tauri/src/foo.rs"] },
    { "requirement": "mentions foo_bar IPC command", "any_regex": ["foo_bar"] },
    { "requirement": "does not claim legacy electron path", "none": ["electron/"] }
  ]
}
```

Rubric semantics (case-insensitive substring/regex over the answer):

- `any`: at least one literal substring must appear.
- `any_regex`: at least one regex must match.
- `none`: any matching substring marks the case hallucinated/FAIL.
- A requirement with `any`/`any_regex` must match at least one; a requirement with only `none` passes unless a forbidden pattern appears.
- Every fact must be verifiable against the current `src-tauri/` + `frontend-upgrade/` layout — check the actual file before writing the pattern. No legacy Electron paths.

### Steps: validate, run, score

```bash
python3 evals/run_grounded_benchmark.py validate

python3 evals/run_grounded_benchmark.py run \
  --model opencode/deepseek-v4.1-flash-free \
  --jobs 4 --out evals/grounded/baseline-<YYYY-MM-DD>.json

# or score saved answers: {"G01-relay-port-file": "answer text", ...}
python3 evals/run_grounded_benchmark.py score \
  --answers answers.json --model manual --out evals/grounded/baseline-<YYYY-MM-DD>.json
```

Then update the case row in [`grounded/SCORING.md`](grounded/SCORING.md) (add rows to the table and totals denominator) and the dataset description in [`grounded/README.md`](grounded/README.md) if the case count changes.

## Scoring and reporting rules

- No model score is claimed unless it comes from a real run recorded in `evals/scoreboard/runs/` or `evals/grounded/baseline-*.json` with the exact model, CLI, command, date, and OS.
- Never invent numbers (tokens, cost, pass rate, hallucinations). Do not tune a rubric after seeing model output without noting it in the run notes.
- Blocked providers/auth/quota failures are recorded `BLOCKED` (or `status: "blocked"` in run JSON), never as `0%` / task failures, and are excluded from pass-rate denominators.
- Pass rate = passed ÷ attempted × 100; hallucination rate = cases with any `none` hit ÷ total × 100.
- Grounded pass rate stays out of the coding-task scoreboard; report the two layers separately.
- Windows notes: skipped checks (e.g. symlink creation) must be recorded in `notes`, not silently counted.

## PR checklist

- [ ] New/changed files are only inside `evals/` (lane: `@hsaif2208-a11y`) unless another lane is explicitly asked.
- [ ] `python3 evals/run_evals.py self-check` passes (coding tasks), or `python3 evals/run_grounded_benchmark.py validate` passes (grounded cases).
- [ ] Result JSON/log included or linked with the exact command; numbers copied from it, not estimated.
- [ ] `BLOCKED` recorded for any quota/auth-unavailable provider.
- [ ] Sample command output in the PR body from a real run on the final diff.
- [ ] No secrets, API keys, or machine-specific absolute paths.
- [ ] No legacy Electron references or invented IPC/paths; every grounded rubric fact matches the current repo.
- [ ] README tables updated (`evals/README.md`, plus `evals/grounded/README.md` / `SCORING.md` if a grounded case was added).
