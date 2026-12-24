---
name: release-notes
description: Draft accurate release notes and version bumps for KOVA AGENT from merged PRs and commits since the last tag, following the +0.0.1 release rule and required verification checklist. Use when preparing a release, changelog, or bump PR.
---

# Release Notes

Build release notes from what actually merged, with verified commands and honest limitations.

## Inputs

- Last released tag/version and target version (default: last version + `0.0.1`).
- Repository path with full tags/history fetched (`git fetch --tags --prune`).
- Access to merged PRs/issues (`gh`) when available.

## Workflow

### 1. Collect the change set

```bash
# Last tag and commits since it
git describe --tags --abbrev=0
git log --oneline --no-merges <last-tag>..HEAD

# Merged PRs since the last release (requires gh auth)
gh pr list --repo <owner/repo> --state merged --limit 100 \
  --json number,title,author,mergedAt,labels,body
```

- Include only merged changes up to the target commit; exclude unmerged branches and local-only work.
- Cross-check commits against PRs so squash-merges are not double-counted.

### 2. Classify accurately

Use these sections, omitting empty ones:

- **Features** — new user-visible capabilities.
- **Fixes** — bug/security/correctness fixes (link issue numbers).
- **Performance & Reliability** — measured improvements, caching, hardening, races fixed.
- **Docs & Tooling** — documentation, CI, developer tooling, dependency chores.
- **Breaking changes / Migration** — required action for users or contributors; be explicit about renamed paths, IPC changes, data resets, or config migrations.

Rules:

- Describe user-visible outcomes, not a raw commit list. Link PR/issue numbers (`#123`, `abc1234`).
- Attribute authors/contributors when known; do not reassign credit.
- Do **not** invent metrics, dates, or fixes. If a claim was not verified, omit it or label it "unverified".
- Call out items that are documented but not yet tested in the release environment.

### 3. Determine the version bump

KOVA convention: **always `+0.0.1` per release** (`0.8.11` → `0.8.12`). Keep version references consistent across:

- `package.json`
- `src-tauri/Cargo.toml` (and `Cargo.lock` if tracked)
- `src-tauri/tauri.conf.json` if it carries a version
- README badges/version mentions and any release docs that state the current version

Grep for the previous version string to catch stale references:

```bash
git grep -n "<previous-version>"
```

Only edit files in your lane; if the bump touches another owner's files, coordinate in the release PR instead of pushing over them.

### 4. Run the release preflight

Run the checks required for the release (see `CONTRIBUTING.md` and `docs/TEAM-ONBOARDING.md`):

```bash
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings
cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
npm --prefix frontend-upgrade test
npm --prefix frontend-upgrade run build
npm run check:links
```

- Record exact pass/fail counts and the commit/OS the checks ran on.
- Run the smoke checklist in `automations/E2E-SMOKE-CHECKLIST.md` for major releases and link the result.

### 5. Write the release notes

```markdown
# KOVA AGENT v<new-version> — <YYYY-MM-DD>

<One-paragraph summary of the theme of this release.>

## Highlights
- ...

## Features
- **<feature>** — <outcome> (#PR, @author)

## Fixes
- **<fix>** — <root cause and user impact> (#PR, fixes #issue)

## Security
- ...

## Docs & Tooling
- ...

## Breaking changes / Migration
- None. / <exact steps users must take>

## Verification
- `cargo test ...`: <passed>/<total>
- `cargo clippy ...`: <0 warnings>
- `npm --prefix frontend-upgrade test`: <passed>/<total>
- `npm run check:links`: <result>
- Smoke checklist: <link or "not run — reason">

## Contributors
- @...
```

### 6. Publish and verify links

- Open a focused release PR (or update the release draft) containing the version bump + notes.
- After merge/tag, verify the release tag points at the intended commit and every linked PR/issue resolves.
- Keep the notes in the release page and the repo changelog (if present) consistent.

## Anti-patterns

- Copying commit subjects verbatim without user-facing context.
- Claiming "all tests pass" without recording the run.
- Mixing an unmerged PR into "What's changed".
- Skipping migration notes for renamed paths, config keys, or removed APIs.
- Bumping versions in files owned by another lane without coordination.
