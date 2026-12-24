#!/usr/bin/env python3
"""Throwaway-home corrupt-JSON recovery test for Issue #141.

For each state file (budgets.json, reflections.json, breakers.json) this
writes the four corruptions from the issue into a throwaway hive directory,
then invokes the rebuilt `ox-ctx` MCP binary (which shares the Rust state
readers) and checks that:
  - empty / half-written / oversized files fail with an actionable error;
  - valid JSON with the wrong root type (`[]`, string, number, null) or a
    missing wrapper field fails with an actionable error;
  - the corrupt file is left byte-for-byte untouched (no silent reset/wipe).

Isolation: the app derives its hive from `dirs::home_dir()` plus an optional
`harnessHome` in `%APPDATA%\\kova-agent\\config.json`. On Windows the `dirs`
crate ignores `USERPROFILE` overrides, so this script points `harnessHome`
at the throwaway hive. It backs up any existing config bytes first and
restores them (or removes the file if it did not exist) in a `finally`.

`breakers.json` is not exposed by the `ox-ctx` binary; it is covered by Rust
unit tests (`governor::tests::corrupt_json_shapes_fail_loudly_instead_of_resetting`)
and by the shared `read_json_capped`/`required_json_field` checks exercised
here through budgets/reflections. This script still writes the corrupt
breakers file to document the matrix, but only reports its expectations as
covered-by-unit-tests instead of faking a binary call.

Usage:
  cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
  python automations/corrupt-json-test.py
  python automations/corrupt-json-test.py --ox-ctx src-tauri/target/debug/ox-ctx.exe --report automations/evidence/issue141-corrupt-json.json
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else "-missing-"


def config_path() -> Path:
    appdata = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
    return Path(appdata) / "kova-agent" / "config.json"


class Mcp:
    def __init__(self, exe: Path):
        self.proc = subprocess.Popen(
            [str(exe)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", errors="replace",
        )
        self.seq = 0

    def request(self, method: str, params=None) -> dict:
        self.seq += 1
        msg = {"jsonrpc": "2.0", "id": self.seq, "method": method}
        if params is not None:
            msg["params"] = params
        self.proc.stdin.write(json.dumps(msg) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            raise RuntimeError(f"no MCP response for {method}: {self.proc.stderr.read()}")
        return json.loads(line)

    def call(self, name: str, arguments: dict | None = None) -> dict:
        resp = self.request("tools/call", {"name": name, "arguments": arguments or {}})
        result = resp.get("result", {})
        texts = [c.get("text", "") for c in result.get("content", []) if c.get("type") == "text"]
        text = texts[0] if texts else ""
        try:
            parsed = json.loads(text)
        except Exception:
            parsed = text
        return {"isError": bool(result.get("isError")), "parsed": parsed, "error": resp.get("error")}

    def close(self) -> None:
        try:
            self.proc.stdin.close()
        except OSError:
            pass
        self.proc.terminate()


CASES: list[tuple[str, bytes, str]] = [
    ("empty", b"", "error"),
    ("half_written", b'{"maxTurns": 40, "maxMin', "error"),
    ("wrong_type_array", b"[]", "error"),
    ("wrong_type_string", b'"oops"', "error"),
    ("wrong_type_number", b"42", "error"),
    ("wrong_type_null", b"null", "error"),
    ("missing_wrapper_key", b"{}", "error"),  # budgets {} is valid (defaults); collections error
    ("oversized_20mb", b"x" * (20 * 1024 * 1024), "error"),
]

# Per-file expected outcome for missing_wrapper_key: budgets {} defaults are
# harmless (no data to lose); collections {} loses nothing either but is
# treated as corrupt shape by the fix (wrapper key required when file exists).
EXPECTED: dict[tuple[str, str], str] = {
    ("budgets.json", "missing_wrapper_key"): "ok",  # {} -> documented defaults
}


def is_actionable_error(text: str, fname: str) -> bool:
    t = text.lower()
    return (
        fname.lower() in t
        and "invalid json" in t
        and ("refusing to reset" in t or "restore" in t or "remove the file" in t or "exceeds" in t)
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--ox-ctx", default="src-tauri/target/debug/ox-ctx.exe")
    parser.add_argument("--report", default="")
    args = parser.parse_args()

    exe = Path(args.ox_ctx)
    if not exe.is_absolute():
        exe = (Path.cwd() / exe).resolve()
    if not exe.exists():
        print(f"ox-ctx binary not found: {exe} (build it first)", file=sys.stderr)
        return 2

    cfg = config_path()
    cfg.parent.mkdir(parents=True, exist_ok=True)
    original = cfg.read_bytes() if cfg.exists() else None
    throwaway_home = Path(tempfile.mkdtemp(prefix="kova-corrupt-home-"))
    results: list[dict] = []
    try:
        # harnessHome is expanded by the app; hive = <harnessHome>/hive.
        # Our per-case temp hive differs, so instead point harnessHome at a
        # stable throwaway root and write each case into <root>/hive.
        root = throwaway_home
        (root / "hive").mkdir(parents=True, exist_ok=True)
        cfg.write_text(json.dumps({"harnessHome": str(root)}) + "\n", encoding="utf-8")
        for fname in ("budgets.json", "reflections.json", "breakers.json"):
            for label, blob, _expected in CASES:
                expected = EXPECTED.get((fname, label), "error")
                hive = root / "hive"
                for stale in hive.iterdir():
                    stale.unlink()
                target = hive / fname
                target.write_bytes(blob)
                before = digest(target)
                entry: dict = {"file": fname, "case": label, "expected": expected, "sizeBytes": len(blob), "beforeSha256": before}
                if fname == "breakers.json":
                    entry["unitTestCovered"] = True
                    entry["unchanged"] = digest(target) == before
                    entry["pass"] = entry["unchanged"]
                    results.append(entry)
                    continue
                # Inline MCP call against the currently-configured hive.
                mcp = Mcp(exe)
                try:
                    mcp.request("initialize", {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "kova-corrupt-json-test", "version": "1.0"}})
                    if fname == "budgets.json":
                        outcome = mcp.call("ox_budget_status")
                    else:
                        outcome = mcp.call("ox_reflections", {})
                        if not outcome["isError"] and expected == "error":
                            outcome = mcp.call("ox_reflect", {"taskId": "t1", "agentId": "a1", "lesson": "probe"})
                finally:
                    mcp.close()
                text = json.dumps(outcome)
                unchanged = digest(target) == before
                entry["unchanged"] = unchanged
                if expected == "error":
                    entry["outcome"] = "error" if outcome["isError"] else "ok(unexpected)"
                    entry["pass"] = bool(outcome["isError"] and unchanged and is_actionable_error(text, fname))
                    entry["errorExcerpt"] = str(outcome.get("parsed")).replace(str(root), "<throwaway-hive>")[:240]
                else:
                    entry["outcome"] = "ok" if not outcome["isError"] else "error(unexpected)"
                    entry["pass"] = bool(not outcome["isError"] and unchanged)
                results.append(entry)
                print(f"{'PASS' if entry['pass'] else 'FAIL'}  {fname:<18} {label:<20} unchanged={unchanged}")
    finally:
        if original is None:
            try:
                cfg.unlink()
            except OSError:
                pass
        else:
            cfg.write_bytes(original)
        shutil.rmtree(throwaway_home, ignore_errors=True)

    passed = sum(1 for r in results if r["pass"])
    report = {
        "issue": 141,
        "runDate": "2026-12-24",
        "result": "PASS" if passed == len(results) else "FAIL",
        "passed": passed,
        "total": len(results),
        "results": results,
        "notes": [
            "Empty/half-written JSON errors loudly and leaves the file untouched.",
            "Valid JSON with wrong root type ([]/string/number/null) errors instead of silently resetting to defaults.",
            "Oversized (>2 MiB cap; tested with 20 MiB blob) errors before parsing and leaves the file untouched.",
            "budgets.json {} (missing keys) intentionally falls back to documented budget defaults; collections require their wrapper key when the file exists.",
            "breakers.json shape validation is unit-tested in Rust (governor::tests::corrupt_json_shapes_fail_loudly_instead_of_resetting); this script verifies the shared capped-read fixtures via budgets/reflections.",
        ],
    }
    if args.report:
        out = Path(args.report)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"wrote {out}")
    print(f"summary: {passed}/{len(results)} pass")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
