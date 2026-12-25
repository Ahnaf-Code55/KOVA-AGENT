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

## @TRahman2414 — Security boundary diagram

```mermaid
flowchart TB
    subgraph Renderer["Untrusted Renderer (Tauri main window, core:default only)"]
        UI["frontend-upgrade (React text nodes, zero HTML/eval sinks)"]
        CSP["CSP (tauri.conf.json): default-src 'self'; script-src 'self'; connect-src 'self' http://127.0.0.1:48125 http://localhost:48125; object-src 'none'; frame-src 'none'; frame-ancestors 'none'"]
    end

    subgraph IPC["Tauri v2 IPC Trust Boundary (src-tauri/src/)"]
        SEC["secrets.rs (write-only IPC: secrets_list returns metadata only)"]
        RTR["router.rs (validate_router_config_strict on write: <=48 chars, '_' or '.', denylist on every path)"]
        BND["bundle.rs (ALLOWED_TOP_KEYS + 2 MiB cap + case-insensitive SECRET_VALUE_MARKERS + budgets Shannon entropy >= 4.6)"]
    end

    subgraph Vault["Secret Isolation (Rust-only read_secret_internal)"]
        KC["OS Keychain (secret-tool on Linux / /usr/bin/security on macOS)"]
        FV["secrets.vault.json (atomic write, Unix mode 0o600)"]
        RT["relay_token (never returned by relay_status or secrets_list)"]
    end

    subgraph Loopback["Local Loopback Listeners (bounded headers, bodies & timeouts)"]
        SSE["events.rs (127.0.0.1:48125): exact Host & Origin allowlists (403 on mismatch; duplicate Host/Origin -> 400)"]
        RLY["relay.rs (127.0.0.1:48120): loopback-only or fail-closed without relay_token; constant-time Bearer/bearer auth (401); dup Auth/Host/Content-Length -> 400"]
        WHK["webhooks.rs (127.0.0.1:47821): exact Host allowlist (403), 1 MiB cap (413), constant-time x-md-webhook-secret (vault-first, fail-closed)"]
    end

    UI -->|"enforced by WebView"| CSP
    UI <-->|"core:default invoke() only"| IPC
    UI -->|"EventSource /events (exact Origin)"| SSE
    SEC --> KC
    SEC --> FV
    KC --> RT
    FV --> RT
    RT -.->|"Rust-only read_secret_internal"| RLY
    FV -.->|"webhook_{hook_id} lookup"| WHK
    KC -.->|"webhook_{hook_id} lookup"| WHK
    RTR -->|"vault key names only -> router.json"| BND
    BND -->|"strict import re-validates routerConfig"| RTR
```

- **Keychain & vault boundary (`src-tauri/src/secrets.rs`):** Prefers the OS keychain (`secret-tool` on Linux, `/usr/bin/security` on macOS) and falls back to `secrets.vault.json` written atomically with `0o600` permissions on Unix. `secrets_list` exposes metadata only; raw values (including `relay_token` and `webhook_<hook_id>`) are read strictly in Rust via `read_secret_internal`.
- **CSP & capability boundary (`src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`):** Only window `main` receives `core:default`. `script-src` is `'self'` with no unsafe keywords, `connect-src` allows only `'self'` plus `http://127.0.0.1:48125` and `http://localhost:48125`, and `object-src`, `frame-src`, and `frame-ancestors` are `'none'`. Regression-tested by `frontend-upgrade/test/security.test.mjs`.
- **Loopback HTTP boundaries:**
  - `events.rs` (`48125`): exact `Host` allowlist (`127.0.0.1:48125`, `localhost:48125`, `127.0.0.1`, `localhost`) and exact `Origin` allowlist (`http://127.0.0.1:5173`, `http://localhost:5173`, `tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`), returning `403 Forbidden` on mismatches and `400 Bad Request` on malformed or duplicate headers.
  - `relay.rs` (`48120`): refuses non-loopback binds (`relay_start`) unless `relay_token` exists in the vault; rejects duplicate `Host`/`Content-Length`/`Authorization` headers and invalid UTF-8 (`400 Bad Request`); requires constant-time `Bearer`/`bearer` auth on non-`/health` routes whenever `relay_token` is configured (`401 Unauthorized`).
  - `webhooks.rs` (`47821`): exact `Host` allowlist (`403 Forbidden`), `1 MiB` body limit (`413 Payload Too Large`), duplicate header rejection (`400 Bad Request`), and constant-time `x-md-webhook-secret` verification (vault-first, fail-closed).
- **Bundle & router write boundaries (`src-tauri/src/bundle.rs`, `src-tauri/src/router.rs`):** `bundle.rs` restricts exports and imports to `ALLOWED_TOP_KEYS` (`schemaVersion`, `exportedAt`, `budgets`, `reflections`, `routerConfig`) with `deny_unknown_fields`, a `2 MiB` cap, case-insensitive `SECRET_VALUE_MARKERS` plus forbidden key checks (`api_key`, `relay_token`, `authorization`, etc.), and a Shannon entropy check (`>= 40` chars, upper + lower + digit, entropy `>= 4.6`) on free-form `budgets` values. `router.rs` runs `SECRET_NAME_DENYLIST` on every path and enforces `validate_router_config_strict` (`<= 48` chars, containing `_` or `.`) at both write boundaries (`router_config_write` and `workspace_bundle_import`).

## @rahat010122 — Frontend architecture diagram

```mermaid
flowchart TB
    subgraph Shell["App Shell (frontend-upgrade/src/)"]
        MAIN["main.tsx (rail, sidebar, WorkspaceSwitcher, screen router)"]
        CMD["CommandPalette.tsx (Ctrl/Cmd+K modal via paletteNavigation.ts)"]
        ACT["ActivityCenter.tsx + activityCenterLogic.ts (polls event_stream_recent, cap 50)"]
        STORE["storage.ts (safeGetItem / safeSetItem for non-secret UI prefs)"]
    end

    subgraph Screens["Core Connected Screens (frontend-upgrade/src/screens/)"]
        LIVE["LiveDashboard.tsx (EventSource :48125/events, leases, handoffs, flamegraph)"]
        SWARM["SwarmGraph.tsx (live/replay DAG via swarm_events_replay + swarmGraph.ts)"]
        GOV["Governor.tsx (breakers, budgets, BM25 reflections, router config, scheduler)"]
        EVAL["Evals.tsx (eval runs, context benchmarks, comparison, contrastive pick)"]
        RELAY["RelayChat.tsx + relayChat.ts (relayChatReducer, per-room cache & drafts)"]
        BND["WorkspaceBundle.tsx (export download + mandatory dry-run import preview)"]
    end

    subgraph Guards["Client Boundary & Async Safety"]
        GATE["createRequestGate() (governorEvals.ts): drops stale out-of-order IPC replies"]
        TAURI["isTauri() + invoke() / listen() (@tauri-apps/api) + desktopIpc.ts camelCase payloads"]
    end

    subgraph Backend["Rust Desktop Backend"]
        IPC["src-tauri/src/* Tauri commands & relay:message events"]
        SSE["events.rs loopback SSE (http://127.0.0.1:48125/events)"]
    end

    MAIN --> CMD
    MAIN --> ACT
    MAIN --> STORE
    MAIN --> Screens
    ACT -->|"navigate to targetScreen"| MAIN
    RELAY --> STORE
    LIVE --> GATE
    SWARM --> GATE
    GOV --> GATE
    EVAL --> GATE
    GATE --> TAURI
    ACT --> TAURI
    RELAY --> TAURI
    BND --> TAURI
    TAURI <--> IPC
    SSE -->|"text/event-stream"| LIVE
```

- **Shell & navigation (`frontend-upgrade/src/main.tsx`):** Hosts the left rail, collapsible sidebar, `WorkspaceSwitcher`, `CommandPalette.tsx` (`Ctrl+K` / `Cmd+K`), and `ActivityCenter.tsx` (which normalizes and deduplicates `event_stream_recent` entries in `activityCenterLogic.ts` and routes clicks to `Relay chat`, `Governor`, `Swarm graph`, or `Live dashboard`).
- **Reducer-isolated relay state (`RelayChat.tsx` + `relayChat.ts`):** `relayChatReducer` keys room lists, message histories, drafts, send flags, errors, and unread counts by `(workspaceId, roomId)` so delayed responses or live `relay:message` events from an inactive room or workspace never overwrite the active view.
- **Async race protection (`createRequestGate()` in `governorEvals.ts`):** Used by `SwarmGraph.tsx`, `LiveDashboard.tsx`, `Governor.tsx`, `Evals.tsx`, `Vault.tsx`, `WebhookServer.tsx`, `ContextExplorer.tsx`, `TasksBackend.tsx`, `AiTeamBackend.tsx`, `MeetingRoomBackend.tsx`, `OverviewBackend.tsx`, `LspDiagnosticsPanel.tsx`, `peopleController.ts`, and `workspaceController.ts` to invalidate stale in-flight requests on refresh, filter changes, or unmount.
- **Tauri boundary & safe storage:** Every connected screen checks `isTauri()` before invoking backend commands (browser preview stays explicitly gated), uses `camelCase` payload builders such as `bundleImportPayload()` (`desktopIpc.ts`) for `WorkspaceBundle.tsx`, and reads/writes non-secret UI preferences (`kova-bot-enabled`, `kova-sidebar-hidden`, `kova-relay-sender`) exclusively via `safeGetItem` / `safeSetItem` (`storage.ts`).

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
