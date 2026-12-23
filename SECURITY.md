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

- The Tauri CSP in `src-tauri/tauri.conf.json` restricts scripts to the application origin. Inline styles are allowed for the UI. The default capability is limited to the main window and `core:default`.
- Render agent output, logs and webhook data as React text. Do not pass untrusted content to HTML injection APIs. Validate IPC inputs at the backend boundary and treat event payloads as untrusted.
- Review new dependencies and changed files for committed credentials in each PR. Keep secrets in the vault and rotate any exposed credentials.

## Dependency audit

On 2026-12-23, `npm audit` reported no vulnerabilities in `frontend-upgrade/`. After the root lockfile update on `main`, the root audit reported 14 findings, including 9 high. `npm audit --omit=dev` reported 4 high findings. Root findings require follow-up, including review of major-version changes and dependencies without an available fix.

Run both audits from their respective directories after dependency changes. Audit results change as advisories are updated.
