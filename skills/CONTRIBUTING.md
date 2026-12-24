# Contributing a Skill

Skills are plain markdown workflows under `skills/<name>/SKILL.md`. They follow the [Agent Skills](https://agentskills.io) layout and the guardrails in [`README.md`](README.md). For eval tasks and the grounded benchmark, see [`../evals/CONTRIBUTING.md`](../evals/CONTRIBUTING.md).

## Folder and naming rules

- One folder per skill: `skills/<name>/SKILL.md`. `<name>` is lowercase kebab-case (`py-...`/`rust-...` style is fine) and must equal the `name` field in frontmatter.
- Required files: `SKILL.md` only. Extra reference files (e.g. `checklist.md`) are allowed in the same folder and linked relatively; keep them small.
- Do not reuse an existing skill's topic; extend that skill instead.
- Do not put prompts, secrets, API keys, or machine-specific absolute paths in a skill.

## Minimal `SKILL.md` template

```markdown
---
name: my-skill
description: One or two sentences on what the skill does and when to use it. Use when <trigger>.
---

# My Skill

One-line purpose.

## Steps

1. Concrete action with exact command/path.
2. Concrete verification command.

## Guardrails

- What not to touch, what to verify before reporting.
```

Rules enforced by review:

- `name` matches the folder name, lowercase kebab-case.
- `description` is a single line that names the trigger ("Use when ...").
- Body is deterministic: exact commands and paths, no placeholders like `<INSERT_HERE>`.
- Verification commands must be real ones from this repo (e.g. `cargo test --manifest-path src-tauri/Cargo.toml`, `npm --prefix frontend-upgrade test`, `python3 evals/run_evals.py self-check`).
- No legacy Electron paths (`src/`, `electron/`, `electron-builder`); this repo's app lives in `src-tauri/` and `frontend-upgrade/`.
- Respect lane ownership from [`README.md`](README.md) (skills/evals/automations lane: `@hsaif2208-a11y`).

## Adding a skill — steps

1. Create `skills/<name>/SKILL.md` using the template.
2. Add a row to the **Included skills** table in [`README.md`](README.md) with the skill name linked to `<name>/SKILL.md`.
3. Check links and frontmatter locally:

```bash
python3 - <<'PY'
from pathlib import Path
import re
for f in sorted(Path("skills").glob("*/SKILL.md")):
    text = f.read_text()
    m = re.match(r"^---\n(.*?)\n---\n", text, re.S)
    assert m, f"{f}: missing frontmatter"
    assert f"name: {f.parent.name}\n" in m.group(1), f"{f}: name != folder"
    assert re.search(r"^description: .+", m.group(1), re.M), f"{f}: missing description"
    print("ok", f)
PY
npm run check:links
```

4. Prove the workflow on a real change in the repo (or a dry run) and include the output in the PR description.

## Scoring and reporting rules (shared with evals)

- Never put invented measurements, timings, or pass rates in a skill or PR. Cite only commands you ran and their output.
- If a model/provider is unavailable, quota-blocked, or unreachable, record it as `BLOCKED` — never as a failure rate or 0%.
- Token targets and percentages must match the logged JSON in `evals/scoreboard/runs/` or `evals/grounded/`.

## PR checklist

- [ ] One skill (or one focused skill change) per PR; files stay inside your lane.
- [ ] `SKILL.md` frontmatter valid; folder name == `name`.
- [ ] Sample output/command transcript in the PR body from a real run.
- [ ] No secrets, tokens, or machine-specific absolute paths.
- [ ] No legacy Electron references (`electron/`, `src/main`, old Electron IPC names).
- [ ] Verification run on the final diff: frontmatter/link check above plus `npm run check:links` (and any repo check the change touches, e.g. `python3 evals/run_evals.py self-check` if you touched evals).
- [ ] Lane ownership respected: `skills/` lane is `@hsaif2208-a11y`; don't edit `src-tauri/`, `frontend-upgrade/`, or other lanes without asking.
