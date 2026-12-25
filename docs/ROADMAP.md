# KOVA AGENT — Master Engineering Roadmap

> Built for a 4-person **AI-velocity team** (`@Ahnaf-Code55`, `@TRahman2414`, `@rahat010122`, `@hsaif2208-a11y`).  
> Every item has clear ownership, measurable impact, and zero fluff.

---

## Live Baseline (`v0.8.14` shipped)
- Pure **Rust / Tauri v2** + **React 18 / TypeScript / Vite 7** (`0` legacy Electron, `0` npm vulnerabilities)
- **Layer 2 Smart Model Router** (`router.rs`), **PageRank Repo Map** (`context.rs`), **A2A Agent Cards** (`harness.rs`), **SQLite Relay** (`relay.db`), **OS Keychain Vault** (`secrets.rs`), **Runaway Loop Detector** (`usage.rs`), **Self-Healing Retry Planner** (`runner.rs`), **SSE Backpressure Telemetry** (`events.rs`)
- **6 native installers live** (Linux `.AppImage`/`.deb`/`.rpm`, Windows `.exe`/`.msi`, macOS `.dmg`)
- **Wiki + Project Board #2 + `CONTRIBUTORS.md`** live

---

## Milestone 1 — `v0.8.15`: Deep Engine & Context Dominance *(in progress on `feat/engine-oss-six-upgrades`)*
### Engine & New Features (`@Ahnaf-Code55`)
- [x] **#1 (`harness2`) Contrastive *Propose → Probe → Compose* Selector** (`harness_contrastive_select` in `governor.rs`)
- [x] **#2 (`adk-python`) Scoped Session State & Tool Lifecycle Hooks** (`pipeline.rs`: `session:`/`user:`/`app:` + `before_tool`/`after_tool`/`on_error` with secret redaction)
- [x] **#4 (`dsh-superagent-prototype`) Async Worker Job Queue** (`job_queue.rs`, SQLite `jobs.db` with priority claim, auto-requeue & router tagging)
- [x] **#7 (`SWE-agent`) ACI Pre-Write Syntax/Balance Gate** (`ox_syntax_check` for JSON/Rust/TS/JS/Python)
- [x] **#8 (`zed`) Structural File Outline** (`ox_outline` — signatures only, **~60–85% fewer read tokens**)
- [x] **#9 (`modelcontextprotocol`) Dynamic Tool Loading** (`OX_CTX_GROUPS` + `ox_tool_groups`)
- [ ] **UI Wiring for New Engine APIs** (`@rahat010122` / `@TRahman2414`): add **Model Router** tab in Governor, **Job Queue** monitor, and **Outline / Syntax Gate** quick view

### Bug Fixes & Hardening
- [ ] **#111** Cross-workspace data leak audit across every IPC command & UI screen *(all 4)*
- [ ] **#112** Offline & backend-unavailable graceful degradation audit (zero stuck spinners) *(all 4)*
- [ ] **#114** Large-payload stress test (500+ messages, 200+ reflections, 100+ evals) *(all 4)*
- [ ] Close out remaining PR review polish, `Checkpoints` confirmation UX, and safe `localStorage` guards

---

## Milestone 2 — `v0.9.0`: Autonomous Multi-Agent Control Room
### New Features
- [ ] **#100 Multi-Agent Swarm Live Graph & Replay Timeline** — real-time SVG/CSS DAG showing spawns, active file leases, handoff packets, breaker trips & time-scrubbing replay
- [ ] **#101 Live Token & Cost Flamegraph + Runaway Loop Detector UI** — real-time drill-down to the exact agent/task/tool call burning tokens
- [ ] **#104 Autonomous Self-Healing Runner Loop** — full closed-loop execution: `running -> checkpoint -> verify -> reflect -> bounded retry | tripped | done`
- [ ] **#113 Unified Notification & Activity Center** — real top-bar drawer aggregating SSE, relay mentions, breaker trips & budget warnings
- [ ] **#115 Command Palette v2** — grouped quick actions (Start/Stop Relay, Run Eval, Save Checkpoint, Toggle Theme, Open Shortcuts, Dispatch Job)
- [ ] **#117 Workspace Bundle Import/Export** — share budgets, reflections, router presets & eval baselines with **hard proof of zero leaked secrets**
- [ ] **#118 First-Run Interactive Setup Wizard** — 3-step Tauri v2 onboarding (CLI check, harness home init, SSE health check)

### Engine Improvements
- [ ] **Real LSP Diagnostics Integration** (`rust-analyzer`, `tsc`, `pyright`) inside `harness_verify` for line-accurate compiler feedback
- [ ] **Semantic Embedding / Hybrid BM25+Vector Reflection Search** — upgrade `governor.rs` reflection recall beyond token overlap
- [ ] **Dynamic Provider Latency & Error-Rate Scoring** — auto-prefer the fastest healthy route inside the same `ModelTier` in `router.rs`
- [ ] **Prompt-Cache Hit Ratio Telemetry** — measure actual DeepSeek/Claude/Gemini KV-cache hit % inside `usage.rs`
- [ ] **GitHub Webhook → Job Queue Bridge** — auto-enqueue labeled issues directly into `jobs.db` for autonomous router/worker dispatch

### Performance & Reliability
- [ ] **Virtualize Long Lists** (Relay chat, Audit log, Live SSE stream, Job queue) for buttery 60 FPS with 10,000+ rows
- [ ] **Unmount Inactive Screens + Lazy-Load Heavy Views** — trim idle Tauri RAM target below **~55 MB**
- [ ] **SQLite WAL Mode + Prepared Statement Reuse** across `db.rs`, `relay.rs`, `usage.rs`, `jobs.db`

---

## Milestone 3 — `v1.0.0`: Public Flagship Launch
### Security & Federation
- [ ] **#102 Zero-Trust Shared Office Relay Federation (E2E Encrypted)** — cross-laptop encrypted rooms, safety-number verification, replay-nonce rejection, rate limiting, zero plaintext on relay
- [ ] **Optional OS Sandbox Execution Mode** — run untrusted agent commands inside isolated containers / bubblewrap (`bwrap`) on Linux
- [ ] **Automated Secret Scanning Gate in CI** (reject commits containing keys/tokens/canaries)
- [ ] **Code Signing & Auto-Updater** — signed macOS/Windows/Linux releases + in-app Tauri updater

### Design & Documentation
- [ ] **Full KOVA AGENT v1.0 Design System** — unified monochrome brand identity, refined typography, micro-motion (`prefers-reduced-motion`), WCAG AA contrast
- [ ] **#110 `docs/RELEASE-PLAYBOOK.md`**, **#116 `docs/ARCHITECTURE.md`**, **#119 `docs/TROUBLESHOOTING.md`**
- [ ] **Interactive Public Docs Site** (auto-published from Wiki / `docs/`)

### Launch Gate
- [ ] **#103 Break-the-App Adversarial Bug Bash** — zero open `P0`/`P1` bugs; all 4 teammates sign **`GO`** on Linux, Windows & macOS
- [ ] **Benchmark Report** — publish real measured **tokens saved**, **cost/task**, **cache hit %**, and **self-healing pass-rate lift** across Claude, Codex, Gemini, DeepSeek & OpenCode

---

## Milestone 4 — `v1.5.0`: Next-Gen Horizon (Post-1.0)
- [ ] **Optional Pure-Rust Native Client (`kova-native/` using `iced` or `gpui`)** — ~20–35 MB RAM, instant startup, 120 FPS UI reusing the exact same `src-tauri/` Rust core
- [ ] **Multi-Repo Workspace Mesh** — coordinate agent swarms editing 2–5 linked repositories (API + Web + CLI) atomically
- [ ] **Plugin / Extension SDK for Custom Skills & Tools** — install signed community `skills/` + MCP packs directly from inside KOVA AGENT
- [ ] **Continuous Nightly Eval Farm** — automated benchmark runs comparing new model releases every week and updating default `router.json` tiers automatically
- [ ] **Team Shared Reflection Hub (Opt-in)** — sync anonymized engineering lessons across teammates so one person's bug fix teaches everyone's agents
- [ ] **Voice & Ambient Status Mode** — hands-free task dispatch + crisp audio cues when a long swarm finishes or needs approval
- [ ] **Formal Spec Experiment (Rattle-inspired Contracts)** — document strict pre/postconditions for security-critical Rust parsers (`relay`, `events`, `checkpoint`, `audit`)

---

## Release Note Standard (`v0.8.15+`)
Every release MUST show **numbers AND words together**:
- Exact measured numbers (tests passed, clippy warnings, npm vulnerabilities, build/latency/size deltas, live installer checks)
- Real-world impact summary (clearly distinguishing measured benchmarks from workflow estimates)
