# KOVA AGENT v0.8.8

Current release: **`v0.8.8`**  
Repository: https://github.com/Ahnaf-Code55/KOVA-AGENT

## Highlights

- Native **Rust / Tauri v2** backend (`src-tauri/`, 20 modules, **16/16** tests passing, **0** clippy warnings).
- Standalone **`ox-ctx`** MCP `stdio` binary (`ox_repo_map`, `ox_trim_output`, `ox_read_slice`, `ox_symbol_search`, `--install claude|codex|cursor|gemini`).
- Closed-loop Agent Harness (git worktrees, trusted-repo verification gates, file-ownership leases, loop guard, budgets, typed handoffs, checkpoints & rollback, auto-runner).
- Isolated `Company` vs `Personal` workspaces across Hive, People, Messaging (Vault-backed SMTP), Meetings, and Usage/Cost tracking.
- Release installers are built via `.github/workflows/release.yml` on `v*` tags.
