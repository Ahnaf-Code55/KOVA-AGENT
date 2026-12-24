#!/usr/bin/env python3
"""Regression eval suite for the ox-ctx context & trimming tools (KOVA AGENT #79).

Exercises the real `ox-ctx` MCP binary over stdio JSON-RPC and records:
  - repo_map   : cold vs cached latency + map size (files, bytes)
  - symbol     : symbol_search accuracy against known repo symbols
  - trim       : ox_trim_output byte savings on a noisy build-log sample

Self-check thresholds are defined in evals/ox-ctx/README.md and enforced here.
Only Python's standard library is required. Exits non-zero on any failure.

Usage:
  python3 evals/run_ox_ctx_eval.py --repo . --out evals/ox-ctx/baseline.json
"""

from __future__ import annotations

import argparse
import json
import platform
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DEFAULT_BINARY = ROOT.parent / "src-tauri" / "target" / "debug" / "ox-ctx"

# Self-check thresholds (see evals/ox-ctx/README.md).
THRESHOLDS = {
    "repo_map_min_files": 50,          # repo map must see at least 50 files
    "repo_map_cache_speedup_min": 1.0,  # cached call must not be slower (ratio >= 1.0)
    "symbol_min_hits": 1,              # each known symbol must produce >= 1 hit
    "symbol_expected_files": {          # each query must reference its implementing file
        "relay_status": "relay.rs",
        "checkpoint_restore": "checkpoint.rs",
        "ox_trim_output": "context.rs",
    },
    "trim_min_saved_pct": 50.0,        # trim must save at least 50% on the noisy sample
    "trim_leaves_diagnostics": "error[",  # diagnostics must survive trimming
}

NOISY_SAMPLE = (
    "Compiling serde v1.0.0\n" * 60
    + "\x1b[31merror[E0425]: cannot find value `x` in this scope\x1b[0m\n"
    + "warning: unused variable: `y`\n" * 30
    + "    Checking kova-agent v0.8.13\n"
)


class EvalError(Exception):
    pass


class Oxctx:
    def __init__(self, binary: Path, repo: str):
        self.repo = repo
        self.proc = subprocess.Popen(
            [str(binary)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            bufsize=1,
        )
        self._id = 0
        self.call("initialize", {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {"name": "ox-ctx-eval", "version": "1"},
        })

    def call(self, method: str, params: dict) -> dict:
        if self.proc.stdin is None or self.proc.stdout is None:
            raise EvalError("ox-ctx process not running")
        self._id += 1
        self.proc.stdin.write(json.dumps({
            "jsonrpc": "2.0", "id": self._id, "method": method, "params": params,
        }) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            raise EvalError("ox-ctx closed stdio before responding")
        try:
            return json.loads(line)
        except json.JSONDecodeError as exc:
            raise EvalError(f"invalid JSON-RPC response: {line[:200]!r}") from exc

    def tool(self, name: str, args: dict) -> dict:
        resp = self.call("tools/call", {"name": name, "arguments": args})
        result = resp.get("result") or {}
        if result.get("isError"):
            raise EvalError(f"{name} returned isError: {result}")
        return result

    def close(self) -> None:
        try:
            self.proc.stdin.close()  # type: ignore[union-attr]
        except Exception:
            pass
        self.proc.wait(timeout=10)


def tool_text(result: dict) -> str:
    parts = []
    for item in result.get("content", []):
        if isinstance(item, dict) and isinstance(item.get("text"), str):
            parts.append(item["text"])
    return "\n".join(parts)


def tool_json(result: dict):
    text = tool_text(result)
    stripped = text.strip()
    if stripped.startswith("["):
        return json.loads(stripped)
    start = stripped.find("{")
    if start < 0:
        raise EvalError(f"expected JSON in tool output: {stripped[:200]!r}")
    return json.loads(stripped[start:stripped.rfind("}") + 1])


def eval_repo_map(ox: Oxctx, repo: str) -> tuple[dict, list[str]]:
    failures: list[str] = []
    cold_start = time.perf_counter()
    cold = tool_json(ox.tool("ox_repo_map", {"repoCwd": repo, "maxBytes": 12288}))
    cold_ms = (time.perf_counter() - cold_start) * 1000

    cached_start = time.perf_counter()
    ox.tool("ox_repo_map", {"repoCwd": repo, "maxBytes": 12288})
    cached_ms = (time.perf_counter() - cached_start) * 1000

    files = int(cold.get("filesScanned", 0))
    if files < THRESHOLDS["repo_map_min_files"]:
        failures.append(f"repo_map filesScanned={files} < {THRESHOLDS['repo_map_min_files']}")
    speedup = cold_ms / cached_ms if cached_ms > 0 else float("inf")
    if speedup < THRESHOLDS["repo_map_cache_speedup_min"]:
        failures.append(f"cached call slower than cold ({cold_ms:.0f} -> {cached_ms:.0f} ms)")
    return {
        "cold_ms": round(cold_ms, 2),
        "cached_ms": round(cached_ms, 2),
        "cache_speedup": round(speedup, 3),
        "files_scanned": files,
        "bytes": int(cold.get("bytes", 0)),
        "truncated": bool(cold.get("truncated", False)),
    }, failures


def eval_symbols(ox: Oxctx, repo: str) -> tuple[dict, list[str]]:
    failures: list[str] = []
    per_query: dict[str, dict] = {}
    for query, expected_file in THRESHOLDS["symbol_expected_files"].items():
        start = time.perf_counter()
        result = ox.tool("ox_symbol_search", {"query": query, "repoCwd": repo})
        elapsed = (time.perf_counter() - start) * 1000
        hits = tool_json(result)
        if isinstance(hits, dict):
            hits = hits.get("hits", [])
        found_files = " ".join(
            hit.get("path", "") or hit.get("file", "") for hit in hits if isinstance(hit, dict)
        )
        if len(hits) < THRESHOLDS["symbol_min_hits"]:
            failures.append(f"symbol '{query}' hits={len(hits)} < {THRESHOLDS['symbol_min_hits']}")
        if expected_file not in found_files:
            failures.append(f"symbol '{query}' missing expected file {expected_file}")
        per_query[query] = {"hits": len(hits), "ms": round(elapsed, 2), "has_expected_file": expected_file in found_files}
    return {"queries": per_query}, failures


def eval_trim(ox: Oxctx) -> tuple[dict, list[str]]:
    failures: list[str] = []
    result = tool_json(ox.tool("ox_trim_output", {"raw": NOISY_SAMPLE, "maxLines": 25}))
    saved = float(result.get("savedPct", 0))
    output = result.get("output", "")
    if saved < THRESHOLDS["trim_min_saved_pct"]:
        failures.append(f"trim savedPct={saved:.1f} < {THRESHOLDS['trim_min_saved_pct']}")
    if THRESHOLDS["trim_leaves_diagnostics"] not in output:
        failures.append("trim dropped diagnostics from output")
    return {
        "original_bytes": int(result.get("originalBytes", len(NOISY_SAMPLE))),
        "trimmed_bytes": int(result.get("trimmedBytes", len(output))),
        "saved_pct": round(saved, 2),
        "diagnostics_kept": THRESHOLDS["trim_leaves_diagnostics"] in output,
    }, failures


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", default=str(DEFAULT_BINARY))
    parser.add_argument("--repo", default=str(ROOT.parent))
    parser.add_argument("--out", default=None, help="write baseline JSON to this path")
    parser.add_argument("--no-write", action="store_true", help="run without writing a report")
    args = parser.parse_args()

    binary = Path(args.binary)
    if not binary.exists():
        print(f"error: ox-ctx binary not found at {binary}; build with:", file=sys.stderr)
        print("  cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx", file=sys.stderr)
        return 2

    repo = str(Path(args.repo).resolve())
    ox = Oxctx(binary, repo)
    try:
        repo_map, fails_map = eval_repo_map(ox, repo)
        symbols, fails_sym = eval_symbols(ox, repo)
        trim, fails_trim = eval_trim(ox)
    finally:
        ox.close()

    failures = fails_map + fails_sym + fails_trim
    report = {
        "benchmark": "ox-ctx-regression",
        "date": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "binary": str(binary),
        "repo": repo,
        "os": f"{platform.system()} {platform.release()} {platform.machine()}",
        "thresholds": THRESHOLDS,
        "repo_map": repo_map,
        "symbol_search": symbols,
        "trim_output": trim,
        "failures": failures,
    }

    print("ox-ctx regression eval")
    print(f"  repo_map  : {repo_map['files_scanned']} files, cold {repo_map['cold_ms']}ms, "
          f"cached {repo_map['cached_ms']}ms (x{repo_map['cache_speedup']})")
    for query, info in symbols["queries"].items():
        print(f"  symbol    : '{query}' -> {info['hits']} hits in {info['ms']}ms "
              f"(expected file present: {info['has_expected_file']})")
    print(f"  trim      : saved {trim['saved_pct']}% "
          f"({trim['original_bytes']} -> {trim['trimmed_bytes']} bytes), diagnostics kept: {trim['diagnostics_kept']}")
    if failures:
        print("FAIL")
        for failure in failures:
            print(f"  - {failure}")
    else:
        print("self-check: all thresholds met")

    if args.out and not args.no_write:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(f"wrote {out}")

    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
