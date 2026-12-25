# KOVA AGENT v0.8.15

Current release: **`v0.8.15`**
Repository: https://github.com/Ahnaf-Code55/KOVA-AGENT

## What Improved from v0.8.14 → v0.8.15 (Numbers + Words)

```text
╔══════════════════════════════════════════════════════════════════════════════╗
║  KOVA AGENT v0.8.15 — Harness Power Pack, Teamwork UI & Safety Release       ║
╠══════════════════════════════════════════════════════════════════════════════╣
║  • TESTS & RELIABILITY: 123 → 167 Rust tests (+44, +35.8%), 193/193 UI tests ║
║    Zero clippy warnings across all targets; 0 npm vulns across all 3 pkgs.   ║
║                                                                              ║
║  • CONTEXT ENGINE & CACHE SAVINGS: 90.54% trim, 91.9–97.7% ox_outline        ║
║    Persistent outline & import-graph caches hit 5/5 on repeat calls (~151ms  ║
║    cold → ~79–97ms warm in measured QA wave benchmarks).*                    ║
║                                                                              ║
║  • SELF-HEALING & LOOP DETECTION: 0/10 → 10/10 (100.0%) BM25 recall@1        ║
║    Committed reflection benchmark + Rust/Python parity tests; runaway loop   ║
║    trace detector verified 2/2 (warn @ 3, tripped @ 6; 0 alerts on normal).  ║
║                                                                              ║
║  • ENGINE, SCHEDULER & QUEUE: 5/5 SQLite DBs on WAL + camelCase IPC          ║
║    Added NL Routine Scheduler (+ delete), webhook→job queue with strict      ║
║    payload bounds, Python ruff/pyright LSP diagnostics, zero-secret bundle   ║
║    export/import, and workspace-scoped job mutations (#188).                 ║
║                                                                              ║
║  • SECURITY & WORKTREE SAFETY: strict secretName + non-force worktree remove ║
║    Write-boundary secretName validation (#189), case-insensitive + entropy   ║
║    bundle scanner (#209/#215), trusted-repo & symlink-safe worktree ops      ║
║    with non-force default and Windows \\?\ verbatim path fix (#230), and     ║
║    non-crypto relay envelope replay/rate-limit gate (#102).                  ║
║                                                                              ║
║  • WORKSPACE UI & POLISH: Swarm Graph, Flamegraph, Setup Wizard & Team API   ║
║    Shipped Swarm Graph zoom/replay (#100), Cost Flamegraph drill-down (#101),║
║    Command Palette v2 (#115), 3-step zero-key Setup Wizard (#118),           ║
║    Activity Center with Escape focus restore (#113), SSE droppedEvents &     ║
║    stopped alert (#112/#172), and real workspace-scoped Team Activity (#226).║
╚══════════════════════════════════════════════════════════════════════════════╝
```

*`ox_outline`, trim, and cold/warm latency figures are measured from the committed Wave 2/3 live QA report (`automations/evidence/issue194-199-186-181-qa-wave.json`); BM25 `10/10` measures offline top-1 retrieval recall (not paid LLM generation).*

### Numbers Summary (`v0.8.14` → `v0.8.15`)

| Metric | v0.8.14 | v0.8.15 | What Improved |
| --- | ---: | ---: | --- |
| Rust unit tests (lib + `ox-ctx`) | 123 (`120 + 3`) | **167 (`164 + 3`)** | **+44 tests (+35.8%)** covering bundles, scheduler, LSP, relay gate, Team Activity, worktrees & webhook bounds |
| Rust clippy warnings | 0 | **0** | Clean `--all-targets --no-deps -- -D warnings` |
| Frontend tests (`node --test`) | — | **193 / 193 passed** | Includes Swarm zoom/replay, Team Activity, Activity Center sanitization, stress limits & Setup Wizard |
| Frontend production build | — | **Passed (`4.35s`)** | `tsc --noEmit && vite build` clean (555 modules) |
| Eval & parity suites | 6/6 self-check | **6/6 + 2/2 traces + 10/10 BM25** | Runaway loop detector and BM25 reflection recall verified in both Python & Rust |
| Dependency vulnerabilities | 0 | **0 / 0 / 0** | `npm audit` clean in root, `frontend-upgrade/`, and `relay/` |
| Native release installers | 6/6 HTTP 200 | **Building via CI** | Linux (`.AppImage`/`.deb`/`.rpm`), Windows (`.exe`/`.msi`), macOS (`.dmg`) published on tag `v0.8.15` |

### Highlights
- **Engine / Harness:** zero-secret workspace bundles (`bundle.rs`), LSP diagnostics (`rustc`, `tsc`, `ruff`, `pyright`), NL routine scheduler (`scheduler.rs` + `scheduler_delete`), persistent `ox_outline` & import-graph caches, EMA router health stats, SQLite WAL across all 5 DBs, retry handoff packets, trusted-repo non-force worktree operations with Windows `\\?\` fix (`#230`), bounded webhook→job intake (`#193`), and workspace-scoped Team Activity DB contract (`#226`).
- **Frontend UI:** Swarm Graph zoom & replay (`#100`), clickable Cost Flamegraph drill-down (`#101`), SSE `droppedEvents` telemetry & stopped `role="alert"` Retry (`#112`/`#172`), Activity Center focus/outside-click polish (`#113`), frontend stress payload bounds (`#114`, `<0.22ms` median across 500-msg/200-reflection/100-eval fixtures), Command Palette v2 (`#115`), 3-step zero-key Setup Wizard (`#118`), Routine Scheduler UI (`#192`), Workspace Bundle & Router Health panels (`#184`/`#205`), Context Discovery & LSP Diagnostics panels (`#180`/`#185`/`#198`), and live Team Activity UI (`#226`).
- **Security:** strict `secretName` write-boundary validation (`#189`), case-insensitive + Shannon-entropy bundle scanner (`#209`/`#215`), non-crypto relay envelope admission gate (`#102`), workspace-scoped job mutations (`#188`), and `docs/RELAY-FEDERATION-THREAT-MODEL.md` (`SECURITY.md` reviews for `#173`/`#185`/`#198` remain tracked separately).
- **Docs & QA:** `docs/ARCHITECTURE.md` (`#116`), `docs/TROUBLESHOOTING.md` (`#119`), `docs/QA-MATRIX.md` (`#103`), `docs/RELEASE-PLAYBOOK.md` (`#110`), `docs/BACKEND-API.md` §20 (`#226`), `automations/seed-stress-data.py`, and `automations/desktop-ipc-smoke-205.mjs` (`19/19 PASS`).

## Verification
- Rust backend: `cargo test --manifest-path src-tauri/Cargo.toml` → **164 passed; 0 failed** (lib) + **3/3 `ox-ctx`** (**167/167**).
- Clippy: `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings` → **0 warnings**.
- `ox-ctx` binary built cleanly (`cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx`).
- Frontend: `npm --prefix frontend-upgrade test` → **193/193 passed**; `npm --prefix frontend-upgrade run build` → **built in 4.35s**.
- Evals & parity: `run_evals.py self-check` (**6/6**), `verify_usage_traces.py` (**2/2**), `run_reflection_benchmark.py` (**10/10** BM25 vs `0/10` baseline).
- Dependency audit: **0 / 0 / 0** vulnerabilities across root, `frontend-upgrade/`, and `relay/`.
- Release links: `npm run check:links` consistent at **v0.8.15**.
