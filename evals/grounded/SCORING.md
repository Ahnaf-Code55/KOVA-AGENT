# Grounded Benchmark — Scoring Sheet

Dataset: [`benchmark.json`](benchmark.json) (18 cases). For each model column enter **PASS** (all rubric requirements matched, no forbidden pattern), **FAIL** (missing requirement or hallucinated forbidden pattern), or **BLOCKED** (provider/auth/quota failure before answer). Add one short miss note per FAIL.

| Case | Category | Rubric summary (expected grounded answer) | Claude | Codex | Gemini | OpenCode |
| --- | --- | --- | --- | --- | --- | --- |
| G01 | file path | `src-tauri/src/relay.rs`, port `48120` | | | | |
| G02 | command/limits | `src-tauri/src/webhooks.rs`, port `47821`, `1 MiB` (`1048576`) | | | | |
| G03 | file path | `src-tauri/src/events.rs`, port `48125`, `/events` | | | | |
| G04 | limits | `src-tauri/src/relay.rs`, `256 KiB` / `262144` | | | | |
| G05 | limit/constant | `200` messages/room, `MAX_MESSAGES_PER_ROOM` | | | | |
| G06 | IPC command | `relay_create_room` registered in `src-tauri/src/lib.rs` | | | | |
| G07 | IPC event | `relay:message` and workspace-scoped `relay:message:<workspaceId>` | | | | |
| G08 | failure behavior | restore aborts on untracked overwrite, `src-tauri/src/checkpoint.rs` | | | | |
| G09 | command | `evals_run`; `repo_map`, `trim_output`, `symbol_search` | | | | |
| G10 | suite/command | 6 tasks; `evals/run_evals.py self-check` | | | | |
| G11 | gates | `npm --prefix frontend-upgrade test` + `... run build` | | | | |
| G12 | gates | `cargo test --manifest-path src-tauri/Cargo.toml`; clippy `-D warnings` | | | | |
| G13 | docs | `docs/BACKEND-API.md`; documents `relay_create_room` | | | | |
| G14 | security behavior | vault `0600` (`0o600`), `src-tauri/src/secrets.rs` | | | | |
| G15 | IPC command | `harness_breaker_status`, `src-tauri/src/governor.rs` | | | | |
| G16 | export path | `audit_export`, `src-tauri/src/audit.rs`, `kova-audit.jsonl` | | | | |
| G17 | script | `check:links` → `tools/check-release-links.cjs` | | | | |
| G18 | failure behavior | disallowed SSE origin → HTTP `403`, `src-tauri/src/events.rs` | | | | |
| **Total** | **/18** | **Grounded pass rate %** | | | | |

## Baseline — 2026-12-25 (Linux, OpenCode CLI)

Model: `freellmapi/auto` via local OpenCode CLI (free keyless routing). Command and full per-case answers: [`baseline-2026-12-25.json`](baseline-2026-12-25.json).

| Metric | Value |
| --- | ---: |
| Cases | 18 |
| Passed | 12 |
| Grounded pass rate | 66.67% |
| Hallucination/forbidden-pattern cases | 0 |

Failure notes: G01/G02/G04/G05/G18 produced **no answer within the 120 s per-case timeout** (runner marks these FAIL; treat as TIMEOUT — no hallucination), and G11 answered but missed the exact `npm --prefix frontend-upgrade` gate commands (genuine miss). No case fabricated paths or commands.
