# ox-ctx Regression Baseline

Recorded: **2026-12-25** · OS: Linux (CachyOS) x86_64 · binary: `src-tauri/target/debug/ox-ctx` (v0.8.13, `d309a6cce`) · command: `python3 evals/run_ox_ctx_eval.py --repo . --out evals/ox-ctx/baseline.json` (exit 0, all thresholds met).

| Case | Result |
| --- | --- |
| `repo_map` | 167 files scanned, map 12,213-byte cap; **cold 18.05 ms**, cached 9.50 ms (**x1.90** speed-up) |
| `symbol_search` | `relay_status` → 1 hit (`src-tauri/src/relay.rs:487`); `checkpoint_restore` → 4 hits (`checkpoint.rs`); `ox_trim_output` → 1 hit (`context.rs`); all expected files present |
| `trim_output` | 2,371 → 196 bytes (**91.73% saved**) on the noisy build-log sample; `error[` diagnostic preserved |

Notes: cached-latency check reuses the same MCP session; cold timing includes the first index build in a fresh process. Update this baseline deliberately via a PR when the repo grows or thresholds are recalibrated. Raw values: [`baseline.json`](baseline.json).
