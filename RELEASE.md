# KOVA AGENT v0.8.13

Current release: **`v0.8.13`**
Repository: https://github.com/Ahnaf-Code55/KOVA-AGENT

## New in v0.8.13

### Release installers & packaging
- Fixed the **Release Installers** workflow by setting `default-run = "kova-agent"` for the Tauri desktop binary.
- Added the full Tauri bundle icon set (`ico`, `icns`, PNG sizes) and configured `bundle.icon`.
- Added a `publish-release` job that uploads the built Linux/Windows/macOS installers to the tag's GitHub Release.
- Verified `cargo tauri build` bundles `.deb`, `.rpm`, `.AppImage`, and pacman artifacts.

### Frontend v1 polish
- Merged the v1 polish slices for **Overview & Relay chat**, **Tasks / AI Team / Meetings / People**, and **Live dashboard / Governor / Evals** (#49, #51, #52).
- Fixed **Retry messages** in People so it retries the selected conversation without resetting the contact selection (#75).
- Added the dedicated **Webhook server** screen (#76).

### Skills, evals & automations
- Added the starter skill pack, eval task suite, automation helpers, and weekly model scoreboard runner with recorded runs (#50, #85).
- Added the tested DeskDive / FreeFall desktop-control workflow kit and Windows results (#74).

## Highlights since v0.8.8

### Shared Office & relay
- Added the **Shared Office relay chat screen** and secure Tauri IPC for relay history/send.
- Enforced strict `(workspace_id, room_id)` isolation for relay rooms and messages.
- Persisted relay rooms and messages in **SQLite (`relay.db`)** across restarts, with deterministic ordering, a global 64-room cap (`room limit` → HTTP 429), and a 200-message per-room cap.
- Hardened packaged-origin handling: narrowed the SSE Origin allowlist to packaged Tauri and loopback CSP, and made the relay fail closed.

### Backend & harness
- Added the **OS keychain vault** (including macOS keychain) with file-vault fallback, plus `secrets_backend_info`.
- Added the **Harness Governor**, **`ox_reflect` MCP**, **`ox-ctx` symbol cache/cache management**, and `ox-ctx doctor`.
- Completed the **JSONL audit tail** and safe checkpoint restore; checkpoints now fail loudly when `git stash create` exits non-zero.
- Added JSONL usage ingest and accurate small-cost display; fixed dashboard stream and lease state.

### Frontend & security
- Finished workspace-scoped Tauri IPC wiring for all remaining screens.
- Added Governor and Evals screens with UI/a11y polish; stopped Governor/Evals keystroke reloads and stale async results.
- Hardened async state across the relay chat, Vault, Checkpoints, workspace switcher, and People & Messages:
  - Workspace snapshot validation, request ordering, retry handling, and stale-response guards.
  - Per-conversation send state, contact-add race handling, and a contacts Retry action.
- Tightened Tauri CSP, audited the renderer, and retired the legacy Electron preview.
- Removed legacy Electron `src/main/` (144 files), retired legacy Electron dependencies/configs (0 npm advisories).

### Docs & brand
- Refreshed KOVA AGENT branding, README/onboarding docs, architecture/API docs, and dependency advisory summary.

## Verification

- Rust backend: `cargo test --manifest-path src-tauri/Cargo.toml` → **61 passed**; strict clippy (`--all-targets --no-deps -- -D warnings`) clean; `ox-ctx` binary builds.
- Frontend: `npm --prefix frontend-upgrade test` → **67 passed**; `tsc --noEmit` and `vite build` pass.
- Release links: `npm run check:links` consistent at **v0.8.13**.
- Release installers are built and published via `.github/workflows/release.yml` on `v*` tags.
