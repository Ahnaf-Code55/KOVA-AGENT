# KOVA AGENT — Team Onboarding & Project Context

Read this once when you join and you'll have the full picture in 2 minutes.

## What KOVA AGENT Is
**KOVA AGENT** (by **OQVIAN**) is a native **Rust / Tauri v2** multi-agent orchestration harness and shared AI virtual office. It coordinates multiple coding CLIs (`claude`, `codex`, `gemini`, `opencode`, `cursor`) safely using isolated git worktrees, file-ownership leases, a token-saving MCP context runtime (`ox-ctx`), circuit breakers, checkpoints, and real-time workspace telemetry.

---

## Tech Stack
| Layer | Path | Stack |
| --- | --- | --- |
| **Desktop & Core Backend** | `src-tauri/` | Rust, Tauri v2, SQLite WAL (`rusqlite`), `portable-pty`, stdlib HTTP/SSE/relay |
| **Standalone MCP Server** | `src-tauri/src/bin/ox-ctx.rs` | Pure Rust JSON-RPC 2.0 over stdio (`ox_repo_map`, `ox_trim_output`, `ox_read_slice`, `ox_symbol_search`, `ox_lease_check`, `ox_budget_status`, `ox_reflect`, `ox_reflections`) |
| **Frontend UI** | `frontend-upgrade/` | React + TypeScript + Vite (configured as `src-tauri/tauri.conf.json` `frontendDist`) |
| **API Contract** | `docs/BACKEND-API.md` | Full typed Tauri IPC & SSE contract |
| **Legacy Electron (retired)** | *(removed)* | Retired in favor of pure Rust (`src-tauri/`) + `frontend-upgrade/` |

---

## Team Lanes (Stay in Your Lane)
| Member | Role | Primary Folders |
| --- | --- | --- |
| **`@Ahnaf-Code55`** | Backend, Agent Harness, Context Engine & Releases Lead | `src-tauri/`, `docs/BACKEND-API.md`, `.github/`, releases |
| **`@TRahman2414`** | Frontend UI & Security Lead | `frontend-upgrade/`, `SECURITY.md` |
| **`@rahat010122`** | Frontend UI | `frontend-upgrade/` (Relay Chat, Governor, Evals, Polish — Issue #18) |
| **`@hsaif2208-a11y`** | Skills/Evals Lab & Automations | `skills/`, `evals/`, `automations/`, `docs/DESKTOP-CONTROL.md` (Issue #4) |

See the pinned **[Team Charter (Issue #5)](https://github.com/Ahnaf-Code55/KOVA-AGENT/issues/5)** for active ownership details.

---

## Day-1 Setup
```bash
git clone https://github.com/Ahnaf-Code55/KOVA-AGENT.git
cd KOVA-AGENT

# 1. Verify Rust backend + build standalone ox-ctx MCP binary
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings
cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
./src-tauri/target/debug/ox-ctx --doctor
./src-tauri/target/debug/ox-ctx --install opencode   # or: claude | codex | cursor | gemini

# 2. Run the upgraded React UI
cd frontend-upgrade && npm ci && npm run dev
```

*(On Linux Wayland/Sway with WebKitGTK, launch the desktop binary with `WEBKIT_DISABLE_DMABUF_RENDERER=1 ./src-tauri/target/debug/kova-agent`.)*

---

## Key Architecture & Ports
- **Live SSE Event Stream:** `http://127.0.0.1:48125/events` (strict `Origin` allowlist + loopback CSP; never wildcard `*`)
- **Shared Office Relay:** `http://127.0.0.1:48120` (default loopback; non-loopback binds fail closed without vault secret `relay_token`; IPC commands strictly scoped by `(workspace_id, room_id)`)
- **Webhooks Server:** `http://127.0.0.1:47821` (fail-closed auth, DNS-rebinding `Host` check)
- **Data Directories:** `~/.config/kova-agent/`, `~/.local/share/kova-agent/`, `~/.kova-agent/`, `~/.cache/kova-agent/ox-ctx/`

---

## Working Rules
1. **Branch → PR → Squash-merge:** never push directly over someone else's active files.
2. **Version bumps:** always **`+0.0.1`** per release (`v0.8.13` → `v0.8.14`).
3. **Never commit secrets:** API keys/SMTP creds stay in the OS keychain / `0o600` vault or local `.env`.
4. **Check before merging:**
   - Rust edits: `cargo test`, `cargo clippy --all-targets --no-deps -- -D warnings`, `cargo build --bin ox-ctx`
   - Frontend edits: `cd frontend-upgrade && npm run build`
5. **Key Docs:** [`docs/BACKEND-API.md`](BACKEND-API.md) · [`docs/DEPENDENCY-ADVISORIES.md`](DEPENDENCY-ADVISORIES.md) · [`SECURITY.md`](../SECURITY.md) · [`CONTRIBUTING.md`](../CONTRIBUTING.md)
