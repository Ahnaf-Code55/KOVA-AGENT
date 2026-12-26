# KOVA AGENT v0.9.0

Current release: **`v0.9.0`**
Repository: https://github.com/Ahnaf-Code55/KOVA-AGENT

## What Improved from v0.8.15 → v0.9.0 (Numbers + Words)

```text
╔══════════════════════════════════════════════════════════════════════════════╗
║  KOVA AGENT / KOVA WORK v0.9.0 — Autonomous Engine, Browser & Ecosystem     ║
╠══════════════════════════════════════════════════════════════════════════════╣
║  • TESTS & RELIABILITY: 167 → 228 Rust tests (+61), 193 → 291 UI tests      ║
║    (+98). TypeScript + Vite build clean across 616 modules.                  ║
║                                                                              ║
║  • NATIVE RUST ENGINE: 26 providers, SHA-256 event log & FTS5 memory         ║
║    Direct autonomous tool-calling loop in Rust with SSE streaming, 3-tier    ║
║    Lean tool routing (0 tools chat / 4 coding / 19+ full), dynamic MCP       ║
║    mounting, LSP diagnostics, auto-learning memory, and loopback daemon      ║
║    on 127.0.0.1:48129.                                                       ║
║                                                                              ║
║  • CHROMIUM COMPANION v0.2.0: Side Panel & live browser bridge               ║
║    Docked MV3 Side Panel with streaming responses, Live control toggle,      ║
║    session-memory-only bearer auth, and browser_tabs / browser_snapshot /    ║
║    approval-gated browser_action tools over authenticated loopback (48129).  ║
║                                                                              ║
║  • 43 BRANDED CONNECTORS + ANYTHINGMCP GATEWAY + LIVE MCP REGISTRY           ║
║    Offline inline SVG brand marks, live registry.modelcontextprotocol.io     ║
║    search, and AnythingMCP Cloud & local Docker loopback gateway cards       ║
║    (1,018+ external connectors with zero bundled AGPL code).                 ║
║                                                                              ║
║  • KOVA WORK DESKTOP EXPERIENCE: flat Bento UI, Kits & embedded Browser      ║
║    Full-screen borderless Markdown output, interactive kova-ui cards, Kits   ║
║    Canvas diff, embedded Tauri child webview Browser, resizable drawer       ║
║    clamped to min(52vw, 720px), SQLite session recovery, feather splash,     ║
║    and toggleable low-CPU Home snow with interactive snowman.                ║
║                                                                              ║
║  • RESILIENCE & UX FIXES: smarter breakers, / & @ commands, search brake     ║
║    Config/auth errors (missing keys, HTTP 400/401/403/404) and max-turns     ║
║    never trip provider breakers; inline Reset breaker & retry; immediate /   ║
║    commands & caret-aware @ mentions; web_search HTTP status check + loop    ║
║    brake; right-aligned model picker; clean user bubbles.                    ║
╚══════════════════════════════════════════════════════════════════════════════╝
```

### Numbers Summary (`v0.8.15` → `v0.9.0`)

| Metric | v0.8.15 | v0.9.0 | What Improved |
| --- | ---: | ---: | --- |
| Rust unit tests (lib + `ox-ctx`) | 167 (`164 + 3`) | **228 (`225 + 3`)** | **+61 tests** covering engine, daemon bridge, web/browser tools, breaker guards & 500-file diff cap |
| Frontend tests (`node --test`) | 193 | **291** | **+98 tests** covering connectors, prompt tokens, session turns, system prompt, capabilities, toasts & snow toy |
| Curated MCP connectors | — | **43 + Live Registry** | Offline SVG brand logos, live MCP Registry search, AnythingMCP Cloud & Local gateways |
| Chromium MV3 extension | — | **v0.2.0** | Side Panel + live loopback bridge (`127.0.0.1:48129`) + 3 AI browser tools |
| Native release installers | 6 assets | **Building via CI** | Linux (`.AppImage`/`.deb`/`.rpm`), Windows (`.exe`/`.msi`), macOS (`.dmg`) published on tag `v0.9.0` |

### Highlights
- **Engine & Daemon (`src-tauri/`):** autonomous Rust tool-calling loop across 26 built-in providers (`agent_engine.rs`), SHA-256 hash-chained event logs + SQLite FTS5 memory (`agent_store.rs`), 3-tier Lean tool routing wired to **Settings → Capabilities → Tool access**, file tools (`read`/`write`/`edit`/`move`/`delete`/`create_dir`), `web_search` + SSRF-safe `web_fetch` (with honest HTTP status handling and 2-failure loop brake), function-level code graph (`context::ox_function_edges`, PR `#259`), embedded native Browser child webview (`browser.rs`), loopback HTTP daemon on `127.0.0.1:48129` (`daemon.rs`), and authenticated extension bridge (`GET /v1/extension/poll`, `POST /v1/extension/result`).
- **Chromium Companion (`browser-extension/`):** MV3 v0.2.0 Side Panel (`sidepanel.html`), quick chips (`Summarize`, `Extract table`, `Find issues`), `Live control` toggle, memory-only bearer token (`chrome.storage.session`), loopback-only validation, and camelCase `POST /v1/runs`.
- **UI & Connectors (`frontend-upgrade/`):** flat matte Bento **KOVA WORK** interface, borderless Markdown output, `KovaThinking` beacon, `KovaUiCard` interactive widgets, Kits `Preview | Edit | Diff` Canvas, persistent chat turns with SQLite recovery, custom system prompt & `.md` import, simplified account menu (**Settings**, **Profile**, **Help**, **Contact us**), **43** branded MCP connectors + **Live Registry** + **AnythingMCP Cloud / Local** gateway cards, right-aligned model picker, instant `/` slash commands, and caret-aware `@` mentions with clean chat bubbles.
- **Reliability & Security:** config/auth errors (`Missing Vault API key`, HTTP `400`/`401`/`403`/`404`) and `reached max turns` no longer trip provider circuit breakers; inline **Reset breaker & retry** and **Open Settings** actions; `frame-src 'none'` and `capabilities/default.json` limited to `["main"]`; zero bundled AGPL code.

## Verification
- Rust unit tests: `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --quiet` → **225 passed; 0 failed** + **`ox-ctx` 3/3** (**228/228**).
- Frontend unit tests: `npm --prefix frontend-upgrade test` → **291/291 passed**.
- Frontend production build: `npm --prefix frontend-upgrade run build` → **passed (`616` modules, `dist/index.html` intact)**.
- Native binary build: `cargo build --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol` → **passed**.
- Release links: `npm run check:links` consistent at **v0.9.0**.
