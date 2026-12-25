# Architecture, project structure and design system

_This is the contributor's map for **KOVA AGENT** (pure **Rust / Tauri v2** + **React 18 / TypeScript / Vite 7**). Legacy Electron has been retired._

## System Overview (`@Ahnaf-Code55` — Issue #116)

```mermaid
flowchart LR
    UI["frontend-upgrade (React 18 + Vite 7)"]
    IPC["Tauri v2 invoke() IPC"]
    SSE["Event Bus + Loopback SSE (127.0.0.1:48125)"]
    MCP["ox-ctx MCP Server (stdio)"]

    subgraph Core["src-tauri/src (Pure Rust Backend)"]
        HIVE["hive.rs / workspaces.rs / config.rs"]
        ORCH["runner.rs / harness.rs / pipeline.rs"]
        GOV["governor.rs (Breakers, Budgets, BM25 Reflections)"]
        ROUTE["router.rs (Fast/Balanced/Frontier + Health EMA)"]
        CTX["context.rs (RepoMap PageRank, Outline, Graph, Trim)"]
        LSP["lsp_diag.rs (rustc / tsc / ruff / pyright)"]
        SCHED["scheduler.rs (NL UTC Cron + Due Runner)"]
        JOBS["job_queue.rs (jobs.db)"]
        DB["SQLite WAL Stores (app / comms / usage / relay / jobs)"]
        RELAY["relay.rs + webhooks.rs (Loopback HTTP)"]
        BUNDLE["bundle.rs (Strict-Allowlist Export/Import)"]
    end

    UI <--> IPC
    IPC <--> Core
    SSE --> UI
    ORCH --> SSE
    GOV --> SSE
    JOBS --> SSE
    CTX <--> MCP
    ORCH --> GOV
    ORCH --> ROUTE
    ORCH --> LSP
    SCHED --> ORCH
    Core <--> DB
    RELAY <--> DB
```

### Runtime Planes
- **Desktop UI (`frontend-upgrade/`):** React 18 / TypeScript / Vite 7 frontend communicating strictly through Tauri `invoke()` commands and loopback SSE (`127.0.0.1:48125/events`).
- **Orchestration & Self-Healing (`src-tauri/src/`):**
  - `runner.rs` + `checkpoint.rs` + `harness.rs` manage rollback checkpoints (fail-closed on untracked collisions), isolated git worktrees, file leases, typed handoff packets, and bounded retry steps (`RetryHandoffPacket`).
  - `governor.rs` enforces circuit breakers, turn/time/cost budgets, contrastive selection, and **BM25 + IDF** reflection recall.
  - `router.rs` selects `fast` / `balanced` / `frontier` routes with breaker failover, budget auto-throttle, and adaptive EMA latency/error health scoring.
  - `scheduler.rs` parses natural-language schedules with exact UTC weekday/weekly math and atomic due-mission advancement.
- **Context Engine & MCP (`context.rs` + `bin/ox-ctx.rs`):**
  - Persistent size+`mtime_ns`-keyed disk caches under `<cache_dir>/kova-agent/ox-ctx/` for `map`, `sym`, `outline`, and `graph`.
  - Token-saving tools: PageRank `ox_repo_map`, `ox_outline`, `ox_related_files`, `ox_trim_output`, `ox_discover_context`, `ox_expand_refs`, `ox_syntax_check`.
- **Durable Storage (5 SQLite Databases in WAL mode):**
  - `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;` across app history (`db.rs`), comms (`comms.rs`), usage (`usage.rs`), relay (`relay.rs`), and worker jobs (`job_queue.rs`).
- **Local Loopback Services (all bound to `127.0.0.1` with bounded read/write timeouts):**
  - Event SSE bus: port **`48125`** (`/health`, `/events`, monotonic `seq`, bounded **256**-event replay buffer).
  - Shared Office Relay: HTTP + SQLite history with Bearer token read from OS vault (`relay_token`).
  - Webhook server: fail-closed secret verification and bounded request body reads.

## Project Structure

```text
frontend-upgrade/          React 18 + TypeScript + Vite 7 desktop UI
src-tauri/
  src/
    lib.rs                 Tauri v2 command registration & startup hooks
    events.rs              Monotonic seq event bus, 256-event replay buffer & SSE server
    runner.rs              Closed-loop task start/finish, retry plans & self-healing step
    harness.rs             Worktrees, file leases, verify gate, handoffs & AgentCard match
    checkpoint.rs          Fail-closed git snapshot checkpoints
    governor.rs            Circuit breakers, budgets, BM25 reflections & CLI status
    router.rs              Smart model router + adaptive EMA health stats
    context.rs             Repo map, outline, import graph, trimming & disk caches
    bin/ox-ctx.rs          Standalone MCP stdio server exposing context tools
    lsp_diag.rs            Normalized rustc / tsc / ruff / pyright diagnostics
    scheduler.rs           Natural-language UTC scheduler & due-mission runner
    job_queue.rs           SQLite-backed async worker job queue
    usage.rs               Bounded JSONL ingest, runaway-loop detection & cost summary
    bundle.rs              Zero-secret strict-allowlist workspace bundle export/import
    relay.rs / webhooks.rs Loopback Shared Office relay & webhook listener
    db.rs / comms.rs       SQLite stores (WAL mode)
    secrets.rs / audit.rs  OS keychain/vault bridge & capped JSONL audit log
    evals.rs / skills_auto.rs  Context benchmarks & self-writing skill drafts
docs/                      Architecture, API contracts, roadmap, playbook, QA matrix
evals/                     Offline evaluation fixtures & scoreboard
skills/                    Reusable agent skills
automations/               Playwright/CDP verification & stress seed scripts
```

## @TRahman2414 — Security boundary diagram (pending owner section)

Covers OS keychain/vault, CSP, exact `Origin` allowlist, and `relay_token` isolation.

## @rahat010122 — Frontend architecture diagram (pending owner section)

Covers `frontend-upgrade/`, `relayChatReducer`, and async request gates.

## Continuous quality loop (Saif \u2014 Issue #116 slice)

`skills/`, `evals/`, and `automations/` form the repo's self-verification loop: every backend
wave lands with a live, rerunnable QA script instead of hand-waved claims, and every failure
either becomes a regression check or a linked issue for the owning lane.

```mermaid
flowchart LR
    subgraph DEV["Develop (backend waves)"]
        B["src-tauri waves<br/>scheduler / bundle / LSP / skills_auto"]
    end
    subgraph QA["Verify (automations/)"]
        S["qa-wave-verification.mjs<br/>live CDP IPC matrix"]
        C["corrupt-json-test.py / relay-auth-fuzz /<br/>cross-workspace-audit-test.mjs"]
        D["DeskDive + FreeFall<br/>desktop recipes"]
    end
    subgraph EVAL["Measure (evals/)"]
        T["run_evals.py tasks<br/>run_scoreboard.py (weekly)"]
        CE["cost_efficiency.py<br/>cost per task"]
        Q["docs/QA-MATRIX.md<br/>per-OS sign-off"]
    end
    subgraph SK["Codify (skills/)"]
        RD["reflection -> skill draft<br/>(skills_suggest_from_reflections)"]
        PK["starter packs (bug-fixing,<br/>pr-review, release-notes, ...)"]
    end
    B --> S --> C
    C -->|failures| B
    S --> T
    T --> CE --> Q
    Q -->|regression| S
    B -->|reflections| RD --> PK --> B
```

- **Rerun any time:** start Vite + the debug app with WebView2 debugging on `9222`, then
  `node automations/qa-wave-verification.mjs automations/evidence/issue194-199-186-181-qa-wave.json`.
  Exit code is non-zero while any check fails; other owners' feature gaps are recorded as
  labelled FAIL rows, never silently skipped (see `automations/QA-WAVE-VERIFICATION.md`).
- **Evidence convention:** raw JSON under `automations/evidence/`, human-readable matrix in the
  matching `automations/*.md`, scores only from real runs (blocked paid tiers stay `BLOCKED`).
