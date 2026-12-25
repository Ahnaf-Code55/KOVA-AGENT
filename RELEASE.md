# KOVA AGENT v0.8.14

Current release: **`v0.8.14`**
Repository: https://github.com/Ahnaf-Code55/KOVA-AGENT

## What Improved from v0.8.13 → v0.8.14

```text
╔══════════════════════════════════════════════════════════════════════════════╗
║  KOVA AGENT v0.8.14 — Engine Upgrade Release                                 ║
╠══════════════════════════════════════════════════════════════════════════════╣
║  • CONTEXT & REPO MAP (context.rs, bin/ox-ctx.rs)                            ║
║    PageRank import-graph centrality ranks most-imported hub files first in   ║
║    ox_repo_map (Aider-style). New `ox_related_files` returns direct imports, ║
║    reverse callers, and transitive deps for Rust, TS/JS & Python.            ║
║                                                                              ║
║  • ORCHESTRATION & PARALLELISM (harness.rs)                                  ║
║    Google A2A-inspired `AgentCard` registry + `harness_agent_card_match`     ║
║    selects the cheapest healthy agent matching a required skill.             ║
║                                                                              ║
║  • SELF-HEALING & MEMORY (governor.rs, runner.rs)                            ║
║    Multi-token relevance scoring ranks Harness² reflections by match quality ║
║    instead of plain substring match. New `runner_retry_plan` combines        ║
║    breaker state, budget guard, top reflections, and router escalation.      ║
║                                                                              ║
║  • COST & BUDGET CONTROL (router.rs, governor.rs, usage.rs)                  ║
║    New Layer 2 Smart Model Router (`fast`/`balanced`/`frontier`) with        ║
║    auto-escalation after failures, open-breaker failover, fallback chains,   ║
║    cost estimates, budget-warn throttling, and budget-exceeded hard halt.    ║
║    Exposed over MCP via `ox_route_task` (vault key names only, no secrets).  ║
║                                                                              ║
║  • PTY & LIVE EXECUTION (events.rs)                                          ║
║    Explicit `droppedEvents` backpressure telemetry exposed in                ║
║    `EventStreamStatus` and `GET /health` without blocking live producers.    ║
║                                                                              ║
║  • SHARED OFFICE SYNC (relay.rs, db.rs)                                      ║
║    SQLite-backed relay persistence (#72) with strict workspace/room          ║
║    isolation already live on main and ready for #102 E2E federation.         ║
╚══════════════════════════════════════════════════════════════════════════════╝
```

### New IPC & MCP APIs
- Tauri IPC: `router_config_read`, `router_config_write`, `router_select_model`, `router_estimate_cost`, `ox_related_files`, `runner_retry_plan`, `harness_agent_card_match`.
- MCP (`ox-ctx`): `ox_related_files`, `ox_route_task`.
- Telemetry: `droppedEvents` added to `EventStreamStatus` and `GET /health`.

## Verification
- Rust backend: `cargo test --manifest-path src-tauri/Cargo.toml` → **120 passed; 0 failed** + **3/3 `ox-ctx` binary tests** (**123/123**).
- Clippy: `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings` → **0 warnings**.
- `ox-ctx` binary rebuilt cleanly.
- Release links: `npm run check:links` consistent at **v0.8.14**.
- Native installers are built and published automatically via `.github/workflows/release.yml` on tag `v0.8.14`.
