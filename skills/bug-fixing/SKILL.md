---
name: bug-fixing
description: Reproduce, isolate, fix, and verify a bug with a minimal diff using the ox-ctx context tools, KOVA verification gates, and typed handoff rules. Use when fixing a defect, regression, crash, failing test, or flaky check.
---

# Bug Fixing

A deterministic workflow for turning a bug report into a small, reviewed, verified fix.

## Inputs

- Bug description, error message, stack trace, or failing test (link or exact output).
- Target repository or worktree path (`repoCwd`).
- Acceptance criteria: what must be true when the fix is done.

## Workflow

### 1. Reproduce before editing

- Read the failing path end to end: error text, stack trace, logs, and the command that triggers it.
- If no repro exists, write one: the smallest command, script, or test that fails today.
- Capture the exact command + output in your notes. Do not start editing until you can explain *why* it fails.
- Compress long build/test output with `ox_trim_output({ raw, maxLines })` so the relevant diagnostics survive.

### 2. Map the code with `ox-ctx` (avoid shotgun reads)

1. `ox_repo_map({ repoCwd, maxBytes })` — orient in the repo without dumping files.
2. `ox_symbol_search({ query: "<function/type/error symbol>", repoCwd })` — find the definition and call sites (bounded to 30 hits).
3. `ox_read_slice({ path, startLine, endLine, repoCwd })` — read only the slice you need (max 400 lines / 64 KB per call, path traversal blocked).
4. Repeat symbol search / slice reads for the caller or sibling module only when needed.

### 3. Scope and claim the edit

- List the files you intend to touch. Prefer the smallest set that fixes the root cause.
- Check overlap before multi-file work: `ox_lease_check({ patterns: ["src/**/target_file*", ...] })`.
- If the fix touches another owner's lane (see `CONTRIBUTING.md` / `docs/TEAM-ONBOARDING.md`), stop and coordinate in the issue or PR instead of editing it silently.
- Check remaining budget with `ox_budget_status` when running inside an automated harness.

### 4. Find the root cause, not the symptom

- Form one explicit hypothesis: "X fails because Y does Z at file:line."
- Confirm it with a targeted read or a quick probe (test, debug print, minimal reproduction).
- If the hypothesis is wrong, discard it and return to step 2 — do not stack speculative edits.
- Watch for the classic repeated-failure loop: if two attempts fail the same way, change approach or ask for clarification.

### 5. Make the smallest correct fix

- Fix the cause in one place; remove duplicated logic instead of patching both copies.
- Preserve existing public behavior, error messages, and API shapes unless the bug report requires a change.
- Add or update a **regression test** that fails without the fix and passes with it.
- Keep unrelated cleanup out of the diff. Note follow-ups separately.

### 6. Verify on the final diff

Run the tightest relevant checks first, then the lane-required checks:

```bash
# Rust edits
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings

# Frontend edits
npm --prefix frontend-upgrade test
npm --prefix frontend-upgrade run build
```

- Confirm the original reproduction now passes.
- Confirm the new regression test fails on the old code (or explain why that check was not possible).
- Pipe noisy output through `ox_trim_output` when summarizing for the PR.
- If a check cannot run in this environment, say so explicitly with the reason — never imply it passed.

### 7. Report and hand off

Use a compact format:

```markdown
## Fix
- Root cause: <file:line — why it failed>
- Change: <what changed and why this is the minimal fix>
- Files: <paths>

## Verification
- Repro: <command> — now passes
- Regression test: <test name>
- Checks: <exact commands and results>

## Risks / follow-ups
- <anything not covered, or "none">
```

- Save a reusable lesson with `ox_reflect({ taskId, agentId, domain: "bug-fixing", outcome, lesson })` when the bug revealed a non-obvious trap.
- In KOVA's runner flow, finish with `runner_finish_task` so a typed handoff packet and verify gate are recorded.

## Stop conditions

- The fix would require editing another lane's owned files without agreement.
- Reproduction is impossible and assumptions would materially change the fix.
- Verification cannot pass and the remaining failure is unrelated to the reported bug — report the blocker instead of masking it.

## Anti-patterns

- Editing call sites without understanding the root cause.
- Rewriting a module to fix a one-line bug.
- Disabling, skipping, or loosening a failing test to make the suite green.
- Pasting raw multi-megabyte logs into the PR instead of a trimmed summary.
- Claiming a check passed without running it on the final diff.
