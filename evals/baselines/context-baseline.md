# Context & Compression Baseline — v0.8.11 (commit `a80617d`)

Recorded: **2026-12-24** (local, UTC+06; `capturedAt` UTC in the JSON) · Owner: `@hsaif2208-a11y`

## Environment & method

- **Repo:** `KOVA-AGENT` at `a80617d` (`main`, version `0.8.11`), working tree at the pre-PR baseline.
- **Machine:** Windows 11 Home 10.0.26300 x64 · Rust `1.100.1` (`x86_64-pc-windows-gnu`) · gcc `16.2.0` (MinGW-W64).
- **Binary:** `src-tauri/target/debug/ox-ctx.exe` — debug build (unoptimized), `ox-ctx v0.8.11`, MCP protocol `2024-11-05`, **8 tools** (`ox_repo_map`, `ox_trim_output`, `ox_read_slice`, `ox_symbol_search`, `ox_lease_check`, `ox_budget_status`, `ox_reflect`, `ox_reflections`).
- **`evals_benchmark_context`:** executed directly in Rust via a temporary `#[cfg(test)]` probe that called `evals_benchmark_context(Some(repo))` (the probe was reverted; not committed). Cache was cleared first with `ox-ctx --clear-cache`. Exact output:
  `filesScanned=136, repoMapBytes=12213, firstCallMs=114, cachedCallMs=69, secondCallWasCached=true, trimSavedPct=90.53607`.
- **`evals_run` (equivalent):** the Tauri command itself needs desktop `State`; the same three underlying functions and payloads were executed through the real `ox-ctx` MCP `stdio` server (`initialize` → `tools/list` → `tools/call`) on the same repo. Each MCP latency includes client-side pipe/JSON-RPC overhead, so these numbers are slightly higher than the in-process `evals_benchmark_context` result. Cache was cleared before each of 3 iterations.
- **Raw data:** [`context-baseline.json`](context-baseline.json) (local paths sanitized to repo-relative placeholders).

## Headline results

| Metric | Value |
| --- | ---: |
| Files scanned | **136** |
| Repo map bytes (cap 12,288) | **12,213** (truncated: `true`) |
| `evals_benchmark_context` — cold `ox_repo_map` (in-process) | **114 ms** |
| `evals_benchmark_context` — cached `ox_repo_map` (in-process) | **69 ms** |
| `secondCallWasCached` | **true** |
| MCP cold `ox_repo_map` — median of 3 | **210.555 ms** |
| MCP cached `ox_repo_map` — median of 3 | **113.484 ms** |
| Cold → cached speedup (MCP medians) | **1.86×** |
| `ox_trim_output` — fixed noisy build log (1,511 B → 143 B) | **90.536% saved (1,368 bytes)** |
| `ox_symbol_search("fn")` | **30 hits** (bounded max) in ~219.7 ms (MCP, run 1) |
| `evals_run` equivalent cases | **3/3 passed (100%)** |

### `ox_trim_output` payload (same fixture as `src-tauri/src/evals.rs`)

- Input: 40 × `Compiling dep v1.0.0\n`, then `\n\x1b[31merror[E0425]: cannot find value \`x\`\x1b[0m\n`, then 25 × `warning: unused variable\n` (`maxLines: 25`).
- Output: **1,511 → 143 bytes (90.5% saved)**, 5 output lines, no ANSI escape sequences in output (`containsAnsiEscape: false`).

### Per-iteration MCP samples

| Iteration | Cold `ox_repo_map` (ms) | Cached `ox_repo_map` (ms) | `trim_output` saved % | `symbol_search` hits / ms |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 235.264 | 113.484 | 90.536 | 30 / 219.661 |
| 2 | 184.555 | 97.880 | 90.536 | 30 / 225.935 |
| 3 | 210.555 | 115.118 | 90.536 | 30 / 266.652 |
| **Median** | **210.555** | **113.484** | **90.536** | — |

### `evals_run` equivalent cases (run 1, MCP timings)

| Case | OK | Duration (ms) | Detail |
| --- | --- | ---: | --- |
| `repo_map` | pass | 235.264 | 136 files, 12,213 bytes (capped) |
| `trim_output` | pass | 0.817 | saved 90.5% (1,511 → 143 bytes) |
| `symbol_search` | pass | 219.661 | 30 hit(s) |

## Caveats

- Timings are single-machine, debug-build, Windows-GNU measurements and include process/pipe overhead for the MCP runs. Compare future runs against the same method/machine class rather than absolute numbers across releases.
- File-system warm/cold state and background CPU load affect `ox_repo_map` latencies; the table above records three cleared-cache samples so variance remains visible.
- The repo-map cap (12,288 bytes) is active at this commit (`truncated: true`). `trim_output` savings are fixed by the synthetic payload, so they are deterministic across machines.

## Reproduce

```bash
cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
./src-tauri/target/debug/ox-ctx --clear-cache
./src-tauri/target/debug/ox-ctx --doctor
# In the KOVA app (Evals screen or IPC) run:
#   evals_run({ label: "baseline-v0.8.11" })
#   evals_benchmark_context({})
# Or over MCP stdio call ox_repo_map (twice), ox_trim_output (payload above), ox_symbol_search("fn").
```

> On this Windows machine, full `cargo test` required local-only workarounds (no committed repo changes): a temporary `crate-type = ["rlib"]` to avoid a MinGW cdylib linker limit, a temporary `src-tauri/icons/icon.ico` for `tauri-build`, a drive-subst path without spaces, `D:\Git\usr\bin` on `PATH` for the `sh`-based checkpoint test, and `GIT_CONFIG_COUNT=1`/`core.autocrlf=false` for LF-sensitive checkpoint assertions. With those, `cargo test --manifest-path src-tauri/Cargo.toml` passed **61/61** tests. These environment gaps are listed in [`automations/E2E-SMOKE-CHECKLIST.md`](../../automations/E2E-SMOKE-CHECKLIST.md#known-gaps-observed-while-writing-this-checklist-v0811-2026-12-24) for the backend/CI lane.
