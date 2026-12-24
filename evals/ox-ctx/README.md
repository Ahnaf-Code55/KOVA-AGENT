# ox-ctx Regression Eval Suite (Issue #79)

Repeatable regression evals for the `ox-ctx` context & trimming MCP tools. They exercise the **real binary** (`src-tauri/target/debug/ox-ctx`) over stdio JSON-RPC, so they catch drift as the repo and tooling grow.

## What is measured

| Case | Tool | Metrics |
| --- | --- | --- |
| `repo_map` | `ox_repo_map` | cold latency, cached latency, cache speed-up, files scanned, map bytes |
| `symbol` | `ox_symbol_search` | hits per known repo symbol, expected implementing file present |
| `trim` | `ox_trim_output` | bytes before/after, saved %, diagnostics preserved |

## Self-check thresholds (enforced by the runner)

- `repo_map` sees **≥ 50 files** and the cached call is **not slower** than the cold call.
- `symbol_search` returns **≥ 1 hit** for each known symbol (`relay_status`, `checkpoint_restore`, `ox_trim_output`) and each result references its implementing file (`relay.rs`, `checkpoint.rs`, `context.rs`). Unique symbols legitimately return exactly 1 hit; accuracy is the expected file, not hit count.
- `ox_trim_output` saves **≥ 50%** on the noisy build-log sample and keeps the `error[` diagnostic line.

The runner exits non-zero if any threshold fails, so it can gate CI or a routine.

## Run

```bash
cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
python3 evals/run_ox_ctx_eval.py --repo . --out evals/ox-ctx/baseline.json
```

Re-run after touching `src-tauri/src/context.rs` or before a release; compare against `baseline.json` (update it deliberately in a PR when the repo grows, noting old vs new values).

## Baseline

Latest recorded run lives in [`baseline.json`](baseline.json) / [`baseline.md`](baseline.md) with real measurements, date, OS, and binary path. Never edit numbers without re-running the suite.

## Adversarial stress test (#109)

[`stress_jsonrpc.py`](stress_jsonrpc.py) feeds the real binary malformed/truncated JSON, unknown methods, missing/mistyped params, path-traversal and symlink-escape probes, huge inputs, empty repos, and rapid-fire sessions. Run it the same way:

```bash
python3 evals/ox-ctx/stress_jsonrpc.py
```

Current status: **42/42 cases pass** (2026-12-25) — no crashes, hangs, leaks, or traversal bypasses. Failures exit non-zero, so it can gate releases.
