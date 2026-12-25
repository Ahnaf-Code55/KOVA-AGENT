# Security Policy — KOVA AGENT

## Supported Versions

Only the latest release on **`main`** receives security fixes.

## Reporting a Vulnerability

Please do **not** open a public issue for security vulnerabilities.  
Report privately to the **OQVIAN** team via GitHub Security Advisories or email **`ifat@oqviangroup.com`**.

## Security Architecture (`src-tauri/`)

- **Fail-closed Webhook Server:** constant-time `x-md-webhook-secret` verification, `Host` header validation, `413 Payload Too Large` cap, vault-first secret lookup (`webhooks.rs`).
- **Write-Only Secret Vault:** `~/.config/kova-agent/secrets.vault.json` created atomically with `0o600` permissions; raw secret values are never returned to the renderer (`secrets.rs`).
- **Path & Symlink Containment:** `ox_read_slice` canonicalizes paths, rejects `..` traversal, absolute escapes, and symlinks pointing outside the repository root (`context.rs`).
- **Trusted-Repo Execution Gate:** `harness_verify` executes checks only inside explicitly allowlisted directories in `trusted-repos.json` with a 60s timeout and 256 KB stream caps (`harness.rs`).
- **Workspace Isolation:** `Company` and `Personal` workspaces use disjoint hive paths and workspace-scoped SQLite queries (`workspaces.rs`, `comms.rs`, `usage.rs`).

## Backend IPC audit — Router, Job Queue & Context (#173)

Audited on 2026-12-25 against `main` (v0.8.14 + the engine branch). Backend scope only; the
`frontend-upgrade/` form review belongs to the security lane.

### Verified

- **Router `secretName` rejects most raw secrets.** `validate_router_config` (`router.rs`) requires
  every `secret_name` to pass `valid_id_token` (non-empty, ≤64 chars, only `A-Za-z0-9._-`) and fails
  with *"must reference a vault key name, not a raw secret"* before `router_config_write` persists
  anything; the write is atomic and audited. Covered by
  `validate_router_config_rejects_raw_secret_and_duplicates`.
- **Job enqueue/list/claim are workspace-scoped and capped.** `enqueue_in_conn` validates
  `valid_ws_id` and truncates to `MAX_TITLE_CHARS` (160) / `MAX_PROMPT_CHARS` (4096), with
  `max_retries` clamped to `0..=5`. `job_list` validates `workspace_id`, every `SELECT` is
  `WHERE workspace_id = ?` with `LIMIT 200`, and `job_claim_next` → `claim_next_in_conn` validates
  and selects only `WHERE workspace_id = ?1`.
- **Context IPC contains paths.** `ox_outline` and `ox_related_files` (`context.rs`) reject empty
  paths, `..` components and NUL via `has_traversal`, and absolute paths with `invalid relative
  path`; they then `fs::canonicalize(root.join(path))` and require `abs.starts_with(&root)`, so a
  symlink pointing outside the repo fails with `escapes repository root`. Rejection messages are
  static strings or Rust `io::Error` text and do not echo host paths.

### Findings

1. **[Medium] Job mutations are not workspace-scoped.** `job_complete(id)`, `job_fail(id, error)`
   and `job_cancel(id)` accept only the numeric id; their statements are
   `WHERE id = ? AND status = …` and they return `fetch_job(id)`, which includes the job `prompt`.
   A caller that knows (or guesses) an id can read, complete, fail or cancel a job belonging to
   another workspace. Enqueue/list/claim are correctly scoped, so this is the odd one out.
   Follow-up: #188.
2. **[Medium] `secretName` validation is a heuristic, not an allowlist.** `valid_id_token` accepts
   any ≤64-char `A-Za-z0-9._-` string, and the Governor form is a free-text input
   (`Governor.tsx`), so a short raw key such as a 56-char `sk-proj-…` is accepted and written in
   plaintext to `router.json` instead of the vault. Long keys and those containing `/`, `+`, `=`
   or whitespace are rejected — which is what the existing test exercises — so the guard catches
   obvious pastes but not all of them. Follow-up: #189.

### Design note (no change proposed)

`resolve_repo` canonicalizes whatever `repo_cwd` the caller supplies, so a caller passing `/` makes
everything under `/` in scope for `ox_outline` / `ox_related_files`. That is correct for a local
single-user tool where the operator is the user, but it means these commands inherit the trust of
whoever can invoke IPC — consistent with the renderer never being the trust boundary.

## Frontend security review

Audited on 2026-12-23 against `frontend-upgrade/` and `src-tauri/tauri.conf.json`:

- **CSP (`src-tauri/tauri.conf.json`):** `script-src 'self'` with no inline scripts, eval, or remote script hosts. `connect-src` is limited to the app origin and the loopback SSE endpoints (`127.0.0.1:48125`, `localhost:48125`); no wildcard or external API hosts are allowed. `object-src 'none'`, `base-uri 'self'`, `frame-src 'none'`, `frame-ancestors 'none'`, and `form-action 'self'` block embedding and base-tag abuse. `style-src` allows `'unsafe-inline'` for the existing React inline styles and is the only relaxed script-adjacent directive.
- **Tauri capability (`src-tauri/capabilities/default.json`):** only the `main` window exists and only `core:default` is granted. No shell, filesystem, HTTP, or global Tauri permissions are exposed to the renderer.
- **Rendering:** all agent output, audit entries, handoffs, eval details, relay messages, and webhook-derived data render as React text nodes. There are no `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`, or `javascript:` sinks in `frontend-upgrade/src`. Audit `detail` values are stringified with `JSON.stringify` inside a `<pre>` element and remain escaped. The frontend does not render raw Markdown/HTML.
- **Untrusted events and IPC input:** SSE events in `LiveDashboard.tsx` are shape-checked and the stream URL is pinned to the expected loopback endpoint. Relay live events validate message shape and workspace scope again before rendering; room IDs, sender names, and message lengths are validated before invoking relay commands. Workspace IDs have a client pattern/length limit, and other form values are trimmed and validated before IPC (for example positive finite budget values and non-empty required fields); the Rust backend remains the trust boundary and re-validates every command. People and message responses are shape-checked and filtered to the active workspace/person before rendering, and message bodies are byte-limited to the backend cap (`16384` bytes). Meeting responses are shape-checked and filtered to the active workspace before rendering; meeting titles, participant lists and notes are limited to the backend caps (`140` title characters, `32` participants of `64` characters, `8192` note bytes). Overview usage records and summaries are shape-checked, non-negative numeric fields and workspace scope are validated, and records are filtered to the active workspace before rendering. Task records read from `hive/tasks.json` are shape-checked and filtered to the active workspace before rendering; task titles, descriptions, areas, actors, progress items and activity entries are length-limited before writing. Task saves re-read the latest document, replace only the active workspace's valid tasks, and preserve other workspaces and malformed legacy entries. AI Team roster records are stored per workspace in SQLite, responses are shape-checked and filtered to the active workspace before rendering, and agent IDs, names, roles, labels, icons and memory items are length/allowlist-validated on both sides; agent chat and execution are not connected. Usage JSONL ingestion stores only allowlisted token counts, model, cost and timestamp metadata; prompts and credential fields are discarded, secret-like model/task labels are redacted, and file/line/reader bounds prevent oversized logs from exhausting memory. Browser preview keeps its explicitly labelled demo data.
- **Secrets in the renderer:** Vault values are never returned by `secrets_list` and the secret input is `type="password"` with `autocomplete="off"`/`new-password`. The relay token stays in the Rust vault and is never handled by the frontend. Browser storage only holds the non-secret UI theme and relay sender name.
- **Regression guard:** `frontend-upgrade/test/security.test.mjs` fails CI if an HTML/dynamic-code sink is added, if the CSP/capability relaxes, or if Electron returns to the frontend dependencies.

## Dependency audit

After retiring legacy Electron (`src/main/` and root Electron packages) on 2026-12-23, `npm audit` (including `npm audit --omit=dev`) reports **0 vulnerabilities** in the repository root, `frontend-upgrade/`, and `relay/`. The relay lockfile also pins `ws` 8.23.4 to clear GHSA-37g9-w4hg-h9qr. The previous advisory history is retained in [the dependency advisory report](docs/DEPENDENCY-ADVISORIES.md).

Run `npm audit` and `npm audit --omit=dev` in the root, `frontend-upgrade/`, and `relay/` after dependency changes. Audit results change as advisories are updated.

## Router, job queue and context review (#173)

Reviewed against `74e5d4a2` and the follow-up frontend changes. The existing Rust guards cover strict vault-name validation, workspace-scoped jobs and repository path confinement. The frontend now redacts host paths even in malformed context responses.

| Area | Acceptance criteria | Owner |
| --- | --- | --- |
| Router | `secretName` contains a vault key name only. The UI and configuration do not accept or persist raw API keys in this field. | @Ahnaf-Code55 and @TRahman2414 |
| Job queue | Enqueue and list stay scoped to the requested workspace. Payload sizes are bounded. | @Ahnaf-Code55 |
| Context | Related files and outlines reject parent traversal, absolute paths and paths outside the repository, including symlinks. UI errors do not disclose host paths. | @Ahnaf-Code55 and @TRahman2414 |

The base commit passed CI and Rust Check. Frontend tests and build are recorded on the follow-up PR. Packaged cross-platform behavior remains a separate verification. Report sensitive findings privately through the channel above.

## Workspace bundle review (#185)

Verified against `main` (`d50fca997`):
- **Allowlist & caps:** `ALLOWED_TOP_KEYS` (`schemaVersion`, `exportedAt`, `budgets`, `reflections`, `routerConfig`), `#[serde(deny_unknown_fields)]`, `MAX_BUNDLE_BYTES = 2 MB` (`bundle.rs`).
- **Secret scanning (import & export):** `workspace_bundle_export` self-verifies via `validate_bundle_json(&json_text)?`. `contains_secret_like_value` rejects forbidden keys (`relay_token`, `apikey`, `api_key`, `access_key`, `secret_key`, `private_key`, `client_secret`, `authorization`, `token`, `password`, `secret`) and case-insensitive credential prefixes (`sk-`, `ghp_`, `gho_`, `ghs_`, `github_pat_`, `glpat-`, `akia`, `aiza`, `xox`, `nvapi-`, `eyj`, `bearer `, `kova_canary_`, `-----begin`, `npm_`, `pypi-`) across keys and values (#209).
- **High-entropy & strict write boundary:** `budgets` values are scanned with Shannon entropy `>= 4.6` (#215); `workspace_bundle_import` enforces `validate_router_config_strict` (#189) so raw keys cannot reach `router.json`.
- **Covered tests:** `validate_bundle_accepts_clean_and_rejects_secrets_and_unknown_keys`, `validate_bundle_rejects_missed_credential_shapes_case_insensitively`, `budgets_high_entropy_heuristic_blocks_bare_secrets_without_false_positives`, `import_enforces_strict_secret_name_on_the_write_boundary`.

## LSP subprocess trust review (#198)

Finding fixed on this branch (`src-tauri/src/lsp_diag.rs` + `harness.rs`):
- `harness_lsp_diagnostics` previously spawned `cargo check`, `node tsc`, `ruff`, and `pyright` inside arbitrary caller-supplied `repo_cwd` paths without consulting `trusted-repos.json`.
- Hardened to call `harness::resolve_trusted_repo_with_list` + `strip_windows_verbatim`, matching `harness_verify` and worktree operations (#230). Untrusted repositories fail closed before any subprocess runs (`lsp_diagnostics_rejects_untrusted_repo_before_spawning_toolchains`).
