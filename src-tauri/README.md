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

25 Rust source files: 22 modules, 2 entry points, and 1 standalone MCP binary. Full IPC contract: [`docs/BACKEND-API.md`](../docs/BACKEND-API.md).

- [x] `lib.rs` — Tauri v2 bootstrap: managed state, IPC command registration, `run()`
- [x] `main.rs` — desktop entry point; applies the Linux WebKit DMABUF workaround and calls `kova_agent_lib::run()`
- [x] `config.rs` — atomic JSON config store (`0o600` perms, `sync_all`)
- [x] `fs_ops.rs` — path-validated filesystem IPC with size caps
- [x] `pty.rs` — `portable-pty` session manager with live `pty:data:<id>` / `pty:exit:<id>` events
- [x] `db.rs` — bundled SQLite (`command_history`, `team_members`, workspace-scoped AI team roster)
- [x] `hive.rs` — hive registry, `BOARD.md`, `memory.md`, atomic `tasks.json`, harness-home setup
- [x] `features.rs` — read-only `git_diff_summary`, `routines.json`, `replay.json`
- [x] `desktop.rs` — DeskDive / FreeFall cross-platform `PATH` & `doctor` status check
- [x] `webhooks.rs` — fail-closed `127.0.0.1:47821` HTTP webhook server (`Host` check, vault-first secrets, `413` cap)
- [x] `secrets.rs` — write-only `0o600` Secret Vault with OS keychain backend (`secret-tool` on Linux) and file-vault fallback
- [x] `workspaces.rs` — isolated `Company` vs `Personal` workspace list/switch/create
- [x] `comms.rs` — workspace-scoped SQLite People, Messaging (Vault-backed SMTP email adapter), and Meetings
- [x] `context.rs` — byte-stable repo map, ANSI log trimmer, symlink-safe file slicer, cached symbol search
- [x] `bin/ox-ctx.rs` — standalone MCP stdio server exposing the context/harness tools; `--install`/`--doctor` for Claude Code, Codex, Cursor, Gemini CLI, and OpenCode
- [x] `harness.rs` — trusted-repo allowlist, 60s verification gates, git worktrees, file leases, loop guard, budgets, typed handoffs, 60s routine ticker
- [x] `runner.rs` — closed-loop auto-runner (`checkpoint → worktree → lease → verify → handoff`)
- [x] `checkpoint.rs` — git-backed checkpoint/rollback under `refs/kova-checkpoints/<id>` (tracked changes, untracked-conflict safety)
- [x] `events.rs` — loopback SSE stream (`127.0.0.1:48125`, 64-event replay buffer, 15s keepalive, Host/Origin checks)
- [x] `governor.rs` — per-agent circuit breaker, persistent Harness² reflections, budget enforcement, CLI readiness probe
- [x] `evals.rs` — context/token-savings benchmark suite (`evals_run`, `evals_history`, `evals_compare`, `evals_benchmark_context`)
- [x] `audit.rs` — append-only `audit.jsonl` (`0o600`) with list/stats/export
- [x] `usage.rs` — workspace-isolated token/cache-hit/cost tracker (`usage.db`) with JSONL ingest
- [x] `relay.rs` — local Shared Office room relay (`127.0.0.1:48120`) with SQLite persistence (`relay.db`) and workspace-scoped rooms
- [x] `util.rs` — hardened atomic JSON writes, `0o700` dir helper, `strip_ansi`, timestamps
- [x] Legacy Electron `src/main/` retired; `frontend-upgrade/` uses Tauri IPC
