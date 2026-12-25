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

Status · Pending owner verification. This checklist records the requested acceptance criteria and does not certify the endpoints.

| Area | Acceptance criteria | Owner |
| --- | --- | --- |
| Router | `secretName` contains a vault key name only. The UI and configuration do not accept or persist raw API keys in this field. | @Ahnaf-Code55 and @TRahman2414 |
| Job queue | Enqueue and list stay scoped to the requested workspace. Payload sizes are bounded. | @Ahnaf-Code55 |
| Context | Related files and outlines reject parent traversal, absolute paths and paths outside the repository, including symlinks. UI errors do not disclose host paths. | @Ahnaf-Code55 and @TRahman2414 |

Record verification results and the tested commit on #173 before closing it. Report any sensitive findings privately through the channel above and track remediation with the appropriate owner.

## Workspace bundle review (#185)

Status · Pending backend owner security sign-off for `bundle.rs`.
The required review covers the bundle allowlist and secret-value scanning on both import and export, including relay tokens and API keys. Record the reviewed commit and sign-off on #185. Report sensitive findings privately using the channel above.
