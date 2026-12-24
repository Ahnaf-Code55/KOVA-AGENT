# KOVA AGENT — Rust / Tauri v2 Backend (`v0.8.13`)

This directory is the native **Rust** backend for **KOVA AGENT**, built with **Tauri v2**.  
Full command contract for the frontend team (**Turjo / `TRahman2414`**): **[`docs/BACKEND-API.md`](../docs/BACKEND-API.md)**.

## System dependencies

- **CachyOS / Arch Linux:** `sudo pacman -S --needed webkit2gtk-4.1 libsoup3 gtk3 librsvg openssl base-devel`
- **Ubuntu / Debian:** `sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libssl-dev libgtk-3-dev libsoup-3.0-dev`
- **Windows / macOS:** standard Rust toolchain + Tauri v2 prerequisites.

## Verify & test

```bash
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings
cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
```

## Standalone `ox-ctx` MCP binary (Token-Saving Context Engine)

```bash
cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
./src-tauri/target/debug/ox-ctx --print-config
./src-tauri/target/debug/ox-ctx --install claude   # or: codex | cursor | gemini | opencode
```

## Build release installers

```bash
cargo tauri build
```

Release profile uses `opt-level = 3`, `lto = "thin"`, `codegen-units = 1`, and `strip = true`.  
Cross-platform installers (Linux `.AppImage`/`.deb`, Windows `.msi`/`.exe`, macOS `.dmg`) are built automatically via `.github/workflows/release.yml` on `v*` tags.

## Modules (`src-tauri/src/`)

- [x] `config.rs` — atomic JSON config store (`0o600` perms, `sync_all`)
- [x] `fs_ops.rs` — path-validated filesystem IPC
- [x] `pty.rs` — `portable-pty` session manager with live `pty:data` / `pty:exit` events
- [x] `db.rs` — bundled SQLite (`command_history`, `team_members`)
- [x] `hive.rs` — registry, `BOARD.md`, `memory.md`, atomic `tasks.json`
- [x] `features.rs` — read-only `git_diff_summary`, `routines.json`, `replay.json`
- [x] `desktop.rs` — DeskDive / FreeFall cross-platform `PATH` & `doctor` check
- [x] `webhooks.rs` — fail-closed `127.0.0.1:47821` HTTP webhook server (`Host` check, vault-first secrets, `413` cap)
- [x] `secrets.rs` — write-only `0o600` Secret Vault + Rust-only internal reader
- [x] `workspaces.rs` — isolated `Company` vs `Personal` workspaces
- [x] `comms.rs` — workspace-isolated SQLite People, Messaging (with Vault-backed SMTP email adapter), and Meetings
- [x] `context.rs` + `bin/ox-ctx.rs` — byte-stable Repo Map, Log Trimmer, safe File Slicer, Symbol Search
- [x] `harness.rs` — `trusted-repos.json` allowlist, 60s check timeouts, git worktree isolation, file-ownership leases, loop guard, budgets, Typed Handoff Packets, 60s cron ticker
- [x] `evals.rs` — benchmark suite (`evals_run`, `evals_history`, `evals_compare`)
- [x] `audit.rs` — append-only `audit.jsonl` (`0o600`)
- [x] `usage.rs` — workspace-isolated token/cache-hit/cost tracker (`usage.db`)
- [x] `relay.rs` — native Rust local Shared Office room relay (`127.0.0.1:48120`) with SQLite persistence (`relay.db`)
- [x] `util.rs` — shared hardened atomic JSON writes, `0o700` dir helper, `strip_ansi`, timestamps
- [x] OS keychain backend (with file-vault fallback) for encrypted-at-rest secrets
- [x] Retire legacy Electron `src/main/` once `frontend-upgrade/` migrates onto Tauri IPC
