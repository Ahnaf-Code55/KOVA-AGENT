<div align="center">
  <img src="docs/logo.png" alt="KOVA AGENT" width="84" />
  <h1>KOVA AGENT</h1>
  <p><strong>Shared AI Virtual Office &amp; Rust Agent Harness</strong> — built by OQVIAN</p>
  <p>
    <img alt="Version" src="https://img.shields.io/badge/version-v0.8.8-f5b727?style=flat-square" />
    <img alt="Backend" src="https://img.shields.io/badge/backend-Rust%20%2F%20Tauri%20v2-000000?style=flat-square&logo=rust" />
    <img alt="Frontend" src="https://img.shields.io/badge/frontend-React%20%2B%20TypeScript-3178c6?style=flat-square&logo=react" />
    <img alt="License" src="https://img.shields.io/badge/license-MIT-16a34a?style=flat-square" />
  </p>
</div>

---

## Architecture

- **Backend (`src-tauri/`):** Native **Rust / Tauri v2** (20 modules, standalone `ox-ctx` MCP binary, SQLite WAL, `portable-pty`, zero-bloat embedded HTTP webhook & relay services, hardened `0o600` atomic writes).
- **Frontend (`frontend-upgrade/`):** Modern **React + TypeScript** workspace UI (*AiTeam, EmployeeOverview, MeetingRoom, People, Tasks*).
- **API Contract:** **[`docs/BACKEND-API.md`](docs/BACKEND-API.md)**

## Highlights (`v0.8.8`)

- **Token-Saving `ox-ctx` MCP Server:** byte-stable Repo Map, ANSI-stripping Log Trimmer, traversal-safe File Slicer, and bounded Symbol Search (`ox-ctx --install claude | codex | cursor | gemini`).
- **Closed-Loop Agent Harness:** git worktree isolation, trusted-repo verification gates (60s timeout), file-ownership leases, loop/thrashing detector, turn/cost budgets, typed handoff packets, checkpoints & instant rollback (`checkpoint.rs`), and auto-runner (`runner.rs`).
- **Isolated Workspaces:** strict `Company` vs `Personal` separation across Hive, People, Messaging, Meetings, and Token/Cost Tracking.
- **Built-in Services:** fail-closed local HTTP webhook server, Vault-backed SMTP email adapter, structured `audit.jsonl` log, Eval/Benchmark runner, and native Rust Shared Office relay.
- **Cross-Platform Desktop Control:** opt-in **DeskDive** & **FreeFall** MCP support on Linux, Windows, and macOS ([`docs/DESKTOP-CONTROL.md`](docs/DESKTOP-CONTROL.md)).

## Quick Start

```bash
# 1. Verify Rust backend + build standalone ox-ctx MCP binary
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings
cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx

# 2. Register ox-ctx in your AI CLI (creates .ox-bak backup)
./src-tauri/target/debug/ox-ctx --install claude   # or: codex | cursor | gemini

# 3. Preview Turjo's upgraded React UI
cd frontend-upgrade && npm ci && npm run dev
```

## Team Lanes

| Area | Path | Owner |
| --- | --- | --- |
| Rust backend & harness | `src-tauri/`, `docs/BACKEND-API.md` | Backend (`Ahnaf-Code55`) |
| Frontend UI | `frontend-upgrade/` | Frontend (`TRahman2414`) |

## License

MIT License — see [`LICENSE`](LICENSE). Based on Munder Difflin (Chaitanya Giri).
