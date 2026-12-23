# Security Policy — KOVA AGENT

## Supported Versions

Only the latest release on **`main`** receives security fixes (currently **`v0.8.8`**).

## Reporting a Vulnerability

Please do **not** open a public issue for security vulnerabilities.  
Report privately to the **OQVIAN** team via GitHub Security Advisories or email **`ifat@oqviangroup.com`**.

## Security Architecture (`src-tauri/`)

- **Fail-closed Webhook Server:** constant-time `x-md-webhook-secret` verification, `Host` header validation, `413 Payload Too Large` cap, vault-first secret lookup (`webhooks.rs`).
- **Write-Only Secret Vault:** `~/.config/kova-agent/secrets.vault.json` created atomically with `0o600` permissions; raw secret values are never returned to the renderer (`secrets.rs`).
- **Path & Symlink Containment:** `ox_read_slice` canonicalizes paths, rejects `..` traversal, absolute escapes, and symlinks pointing outside the repository root (`context.rs`).
- **Trusted-Repo Execution Gate:** `harness_verify` executes checks only inside explicitly allowlisted directories in `trusted-repos.json` with a 60s timeout and 256 KB stream caps (`harness.rs`).
- **Workspace Isolation:** `Company` and `Personal` workspaces use disjoint hive paths and workspace-scoped SQLite queries (`workspaces.rs`, `comms.rs`, `usage.rs`).
