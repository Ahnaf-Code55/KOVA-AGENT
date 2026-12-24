# KOVA AGENT — Starter Skill Pack

Reusable markdown workflows for coding agents working in **KOVA AGENT** (or any repo that installs the `ox-ctx` MCP server). Each skill follows the [Agent Skills](https://agentskills.io) folder layout: a `SKILL.md` file with YAML frontmatter (`name`, `description`) followed by a deterministic workflow.

Owner: `@hsaif2208-a11y` (Skills/Evals Lab & Automations lane - `skills/`, `evals/`, `automations/`, `docs/DESKTOP-CONTROL.md`). See [Issue #4](https://github.com/Ahnaf-Code55/KOVA-AGENT/issues/4) and the [Team Charter](https://github.com/Ahnaf-Code55/KOVA-AGENT/issues/5).

**Issue #4 closeout:** all checklist deliverables are complete and mapped to merged PRs + evidence in [`ISSUE-4-CLOSEOUT.md`](ISSUE-4-CLOSEOUT.md); remaining follow-ups are tracked in Issues #66 and #67.

## Included skills

| Skill | Folder | Use when |
| --- | --- | --- |
| **Bug fixing** | [`bug-fixing/SKILL.md`](bug-fixing/SKILL.md) | A bug, regression, failing test, or flaky check needs a minimal, verified fix. |
| **Multi-file refactoring** | [`multi-file-refactoring/SKILL.md`](multi-file-refactoring/SKILL.md) | A change spans several files/modules and must preserve behavior while staying reviewable. |
| **PR review** | [`pr-review/SKILL.md`](pr-review/SKILL.md) | Reviewing a pull request or diff for correctness, security, tests, and lane ownership. |
| **Release notes** | [`release-notes/SKILL.md`](release-notes/SKILL.md) | Drafting release notes and bumping versions by `+0.0.1` from merged PRs/commits. |
| **Rust check** | [`rust-check/SKILL.md`](rust-check/SKILL.md) | Verifying `src-tauri/` edits with `cargo test`, clippy (`-D warnings`), and `ox-ctx` build checks. |
| **Frontend a11y audit** | [`frontend-a11y-audit/SKILL.md`](frontend-a11y-audit/SKILL.md) | Auditing `frontend-upgrade/` screens for keyboard flow, labels, live regions, contrast, and motion. |

## Install / use

The skills are plain markdown and live in this repo so they can be reviewed like code. To make them discoverable to a specific agent host:

- **Project-local (Claude Code / compatible hosts):** copy or symlink a folder into `.claude/skills/<name>/SKILL.md`.
- **Any MCP host:** point the agent at `skills/<name>/SKILL.md` in the prompt, or paste the workflow body into a custom command/instruction file.
- **OpenCode / Codex / Cursor / Gemini CLI:** attach the relevant `SKILL.md` as context for the task; install the `ox-ctx` MCP server first with `./src-tauri/target/debug/ox-ctx --install <host>` (or `ox-ctx --print-config` for a manual snippet).

Do not commit secrets, API keys, or machine-specific absolute paths into a skill.

## Shared guardrails (all skills)

1. **Stay in your lane.** Backend & harness: `src-tauri/`, `docs/BACKEND-API.md`, `.github/`, releases (`@Ahnaf-Code55`). Frontend & security: `frontend-upgrade/`, `SECURITY.md` (`@TRahman2414`, `@rahat010122`). Skills/evals/automations: `skills/`, `evals/`, `automations/`, `docs/DESKTOP-CONTROL.md` (`@hsaif2208-a11y`). Ask in the PR/issue before editing another lane's files.
2. **Branch → PR → squash-merge.** Never push directly over someone else's active files. Keep PRs focused.
3. **Use `ox-ctx` before reading whole files.** `ox_repo_map` → `ox_symbol_search` → `ox_read_slice`; compress noisy command output with `ox_trim_output`.
4. **Check leases before multi-file edits.** `ox_lease_check({ patterns })` returns `{ ok, conflicts }`; claim leases through KOVA's harness when another agent may be working in the same tree.
5. **Verify, don't assume.** Rust edits: `cargo test --manifest-path src-tauri/Cargo.toml`, `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings`, `cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx`. Frontend edits: `npm --prefix frontend-upgrade run build` and `npm --prefix frontend-upgrade test`. Never report a check as passing unless you ran it on the final diff.
6. **Leave a trail.** Record durable lessons with `ox_reflect` (or `harness_reflection_add`) and hand off with a compact summary: what changed, what was verified, what is still open.
7. **Never commit secrets.** Secrets belong in the OS keychain / `0o600` vault; redact tokens, keys, and personal data from logs and PR evidence.

## Contributing

Adding or editing a skill? See [`CONTRIBUTING.md`](CONTRIBUTING.md). Eval tasks and benchmark cases are covered in [`../evals/CONTRIBUTING.md`](../evals/CONTRIBUTING.md).
