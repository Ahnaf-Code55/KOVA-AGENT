---
name: multi-file-refactoring
description: Plan and execute a behavior-preserving refactor across multiple files with ox-ctx symbol mapping, KOVA file-ownership leases, small verifiable steps, and rollback checkpoints. Use for renames, extraction, deduplication, module moves, or API migrations.
---

# Multi-File Refactoring

A safe workflow for changes that touch several files or modules without changing external behavior.

## Inputs

- Refactoring goal and the invariant that must hold before and after (behavior, public API, perf budget).
- `repoCwd` and any existing worktree/task ID (`taskId`, `agentId`).
- Known out-of-scope areas and target verification commands.

## Workflow

### 1. Define done and non-goals

- Write the invariant in one sentence: "For every input X, output Y stays identical; public exports Z keep their signature."
- List explicit non-goals (no feature changes, no dependency bumps, no formatting churn outside touched files).
- Identify the verification that proves the invariant (tests, typecheck, build, benchmark, snapshot).

### 2. Inventory every affected site before editing

1. `ox_repo_map({ repoCwd, maxBytes: 12288 })` — get the lay of the land.
2. `ox_symbol_search({ query: "<old symbol>", repoCwd })` — find all definitions and usages.
3. `ox_read_slice` for each hit's surrounding context; record `file:line` in a change list.
4. Search for secondary references the symbol index may miss: string keys, config values, docs, test fixtures, generated files, serialized names.
5. Group files into a short ordered plan (e.g. extract helper → migrate callers → delete old code → update tests/docs).

### 3. Protect the workspace

- Create a checkpoint before starting (`runner_start_task` in KOVA, or `checkpoint_save({ label, repoCwd })`).
- Claim the full set of patterns up front with `ox_lease_check({ patterns })` / `harness_lease_claim` so two agents cannot edit the same files.
- Prefer a dedicated git worktree (`harness_worktree_create`) for large moves.
- Start from a clean baseline: run the target checks **before** editing and record the result.

### 4. Refactor in small, reversible steps

For each step:

1. Make one mechanical change (extract function, move module, rename with alias, update callers).
2. Update imports/exports and tests in the same step.
3. Run the fastest relevant check immediately (single test file, `tsc --noEmit`, `cargo test` module filter).
4. Keep public shims if callers cannot all migrate at once; remove them in a later step once usages reach zero.

Rules:

- Do not mix behavior fixes into a refactor. If you find a bug, note it and fix it in a separate change.
- Preserve ordering, error messages, types, and default values unless the plan says otherwise.
- Delete dead code only after `ox_symbol_search` confirms no remaining references.
- Keep diffs reviewable; do not reformat untouched files.

### 5. Final verification

Run the full verification needed by the lanes you touched:

```bash
# Rust
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings

# Frontend
npm --prefix frontend-upgrade test
npm --prefix frontend-upgrade run build
```

- Compare before/after outputs of the invariant check.
- Re-run `ox_repo_map` / `ox_symbol_search` to confirm no stale references to the old symbol remain.
- Review `git diff --stat` and the full diff for accidental changes.

### 6. Deliver

```markdown
## Refactor
- Goal / invariant: <one sentence>
- Approach: <ordered steps actually taken>
- Files changed: <grouped paths>
- Public API changes: <none, or exact migration notes>

## Verification
- Baseline (before): <command → result>
- After: <command → result>
- Dead-reference check: <symbol search result>

## Rollback
- Checkpoint: <id or "not created">
- Revert plan: <single revert or ordered steps>
```

- Write a handoff packet (`harness_handoff_write` or `runner_finish_task`) with files changed, verify status, and next step.
- If another agent continues the work, point them at the exact remaining old usages.

## Stop conditions

- The invariant cannot be stated or tested.
- Another lane's files must change and no agreement exists.
- Scope grows beyond the planned file list — stop, re-plan, and update the PR description first.

## Anti-patterns

- Big-bang rewrite in one commit with no intermediate checks.
- Renaming exported APIs without a compatibility shim or migration note.
- Leaving duplicate helpers "for now" without a tracked cleanup task.
- Touching formatting across the repo to hide the real diff.
