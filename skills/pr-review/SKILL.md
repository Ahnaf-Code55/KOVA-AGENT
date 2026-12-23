---
name: pr-review
description: Review a KOVA AGENT pull request or diff for correctness, security, tests, and lane ownership, and return severity-tagged findings with file and line references. Use when asked to review a PR, audit a patch, or check a change before merge.
---

# PR Review

A structured, evidence-first review workflow focused on bugs, regressions, and security — not style preferences.

## Inputs

- PR number/URL, branch, or raw diff (`git diff main...HEAD`, `gh pr diff <n>`).
- Linked issue(s), acceptance criteria, and the team lane(s) touched.
- Base/head SHAs and current CI status if available.

## Workflow

### 1. Establish scope and intent

- Read the PR description, linked issue, and commit list (`gh pr view <n> --json title,body,commits,files,statusCheckRollup`).
- Confirm what the change claims to do and which lanes it touches (see `CONTRIBUTING.md` and `docs/TEAM-ONBOARDING.md`).
- Note the base and head commits so findings stay pinned to a revision.

### 2. Inspect the diff in context

1. `gh pr diff <n>` or `git diff --stat <base>...<head>` for the file map.
2. For each changed file, read the surrounding code and callers — not just added lines:
   - `ox_symbol_search({ query: "<changed symbol>", repoCwd })` to find every caller.
   - `ox_read_slice({ path, startLine, endLine, repoCwd })` for the relevant slice.
3. Check deleted or renamed code for remaining references (including docs, configs, tests, generated files).
4. Verify the PR stays inside its lane; flag unrelated edits.

### 3. Review for correctness

- Does the code satisfy the linked issue and acceptance criteria?
- Edge cases: empty input, missing files, malformed JSON, duplicate calls, stale async results, cancellation, large payloads, Unicode/encoding, Windows paths.
- Error handling: failures are surfaced, not swallowed; no false-success paths.
- State and concurrency: race conditions, ordering guarantees, cleanup on failure, resource leaks.
- Backwards compatibility: serialized field names (`camelCase` vs `snake_case`), IPC command names, migration notes.
- Docs mention behavior that no longer matches the code (stale paths, removed files, wrong ports).

### 4. Review for security (KOVA-specific red flags)

- **Secrets:** any key, token, SMTP credential, or webhook secret committed, logged, returned to the renderer, or written to plaintext config. Vault values must stay write-only.
- **CORS / CSP / origins:** wildcard `*` or broadened `Origin` allowlists on the SSE stream, relay, or webhook server; CSP `connect-src` widened beyond loopback.
- **Workspace isolation:** relay, people, messages, meetings, usage, and AI-team queries must be scoped by `workspaceId` / `(workspace_id, room_id)`; check no cross-workspace leaks.
- **Path traversal:** file slice/read APIs must reject `..`, absolute paths, and symlink escapes outside `repoCwd`.
- **Injection / rendering:** untrusted markdown/HTML in the renderer, `dangerouslySetInnerHTML`, unsanitized shell args, command construction from payloads.
- **Network exposure:** servers bind loopback by default; non-loopback relay requires `relay_token`; webhook auth fails closed; DNS-rebinding `Host` checks are present.
- **Destructive operations:** checkpoint restore must not clobber untracked files; audit export must emit complete records; dependency removals must not delete live code.
- **Dependencies:** new packages are justified, lockfiles updated, no known critical advisories.

### 5. Review tests and evidence

- Tests cover the new behavior and the regression that motivated the change.
- Tests would fail without the production change (no tautological assertions).
- CI checks relevant to the touched lanes are present and green; if not runnable here, state that.
- Evidence/screenshots are from the final commit, not an earlier revision.
- Version bump follows the repo rule (`+0.0.1`) when required; release workflow/link checks would still pass.

### 6. Produce findings

Order by severity. Only report issues you can tie to a concrete failure mode or violated requirement.

```markdown
## Review — PR #<n> @ <head SHA>

### Blocking
- **[P1] <title>** — `path/file:line`
  Why it fails: <concrete scenario / input / caller>.
  Suggested fix: <smallest change>.

### Non-blocking
- **[P2] <title>** — `path/file:line`
  Why: <...>. Suggestion: <...>.

### Questions / assumptions
- <anything the author should confirm>

### Verified
- <what you checked: commands, tests, call sites>

**Verdict:** Request changes / Approve with nits / Approve
```

- If there are no findings, say so explicitly and list what you verified.
- Do not invent line numbers or claim you ran commands you did not run.
- Re-check the latest head SHA before approving; previous approvals do not carry over silently.

## Anti-patterns

- Nitpicking formatting while missing a security or isolation bug.
- Commenting on a diff without reading callers.
- Approving because CI is green without checking what the tests cover.
- Suggesting broad rewrites inside a focused PR review.
