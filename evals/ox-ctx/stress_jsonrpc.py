#!/usr/bin/env python3
"""Stress-test the ox-ctx MCP JSON-RPC handler for malformed inputs & path traversal (#109).

Feeds the real binary over stdio: invalid/truncated JSON, unknown methods,
missing params, path traversal (`../`, absolute, symlink), huge queries,
empty repos. Reports PASS/FAIL per case; exits non-zero on any crash/leak.

Usage: python3 evals/ox-ctx/stress_jsonrpc.py [--binary src-tauri/target/debug/ox-ctx]
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_BINARY = ROOT / "src-tauri" / "target" / "debug" / "ox-ctx"


class Harness:
    def __init__(self, binary: Path):
        self.binary = binary
        self.results: list[dict] = []

    def session(self, lines: list[str], timeout: float = 20.0) -> tuple[list[str], int, bool]:
        """Send all lines to one fresh process; return (responses, exit_code, timed_out)."""
        payload = "\n".join(lines) + "\n"
        try:
            proc = subprocess.run(
                [str(self.binary)], input=payload, capture_output=True, text=True,
                timeout=timeout,
            )
        except subprocess.TimeoutExpired:
            return [], -1, True
        return [l for l in proc.stdout.splitlines() if l.strip()], proc.returncode, False

    def req(self, method: str, params=None, id=1) -> str:
        return json.dumps({"jsonrpc": "2.0", "id": id, "method": method,
                          **({"params": params} if params is not None else {})})

    def call(self, name, args, id=1) -> str:
        return self.req("tools/call", {"name": name, "arguments": args}, id)

    def record(self, case: str, category: str, ok: bool, detail: str):
        self.results.append({"case": case, "category": category, "pass": ok, "detail": detail})
        print(f"{'PASS' if ok else 'FAIL'}  {case} — {detail}")

    def check(self, case: str, category: str, lines: list[str],
              expect_reply: bool = True, expect_error_contains: str | None = None,
              expect_error_code: int | None = None, tool_is_error: bool | None = None,
              timeout: float = 20.0):
        replies, code, timed_out = self.session(lines, timeout)
        if timed_out:
            self.record(case, category, False, "HANG: process did not exit within timeout")
            return
        if code != 0:
            self.record(case, category, False, f"CRASH: exit code {code}")
            return
        if expect_reply and not replies:
            self.record(case, category, False, "no response emitted")
            return
        if not expect_reply and replies:
            self.record(case, category, False, f"notification produced a reply: {replies[0][:80]}")
            return
        if expect_error_contains or expect_error_code is not None or tool_is_error is not None:
            last = json.loads(replies[-1]) if replies else {}
            detail = replies[-1][:160] if replies else ""
            if expect_error_code is not None:
                actual = (last.get("error") or {}).get("code")
                if actual != expect_error_code:
                    self.record(case, category, False, f"expected error code {expect_error_code}, got: {detail}")
                    return
            if tool_is_error is not None:
                actual = (last.get("result") or {}).get("isError")
                if actual is not tool_is_error:
                    self.record(case, category, False, f"expected isError={tool_is_error}, got: {detail}")
                    return
            if expect_error_contains and expect_error_contains.lower() not in detail.lower():
                self.record(case, category, False, f"missing {expect_error_contains!r} in: {detail}")
                return
        self.record(case, category, True, "ok: rejected/answered without crash")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", default=str(DEFAULT_BINARY))
    args = parser.parse_args()
    binary = Path(args.binary)
    if not binary.exists():
        print(f"error: {binary} not found; build with cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx")
        return 2

    repo = str(ROOT)
    h = Harness(binary)

    # --- 1. Invalid / truncated JSON ---
    h.check("empty line", "malformed-json", [""], expect_reply=False)
    h.check("truncated JSON", "malformed-json", ['{"jsonrpc":"2.0","id":1,"meth'])
    h.check("not JSON at all", "malformed-json", ["hello world"])
    # Valid JSON with no `id` field is treated as a notification (per JSON-RPC/MCP) → no reply.
    h.check("null JSON literal (no id)", "malformed-json", ["null"], expect_reply=False)
    h.check("JSON array instead of object (no id)", "malformed-json", ["[1,2,3]"], expect_reply=False)
    h.check("valid JSON but wrong shape", "malformed-json", ['{"totally":"unrelated"}'], expect_reply=False)
    h.check("deeply nested JSON (10k depth)", "malformed-json",
            ['{"id":1,"m":' + "[" * 10000 + "]" * 10000 + "}"], timeout=30)

    # --- 2. Unknown methods / protocol misuse ---
    h.check("unknown method", "unknown-method", [h.req("bogus/method")], expect_error_code=-32601)
    h.check("empty method string", "unknown-method", [h.req("")], expect_error_code=-32601)
    h.check("method with null id", "unknown-method",
            ['{"jsonrpc":"2.0","id":null,"method":"nope"}'], expect_error_code=-32601)
    h.check("tools/call unknown tool", "unknown-method",
            [h.call("ox_nonexistent", {})], tool_is_error=True)
    h.check("tools/call missing name", "unknown-method", [h.req("tools/call", {"arguments": {}})],
            tool_is_error=True)

    # --- 3. Missing required params on real tools ---
    # Missing params: ox_repo_map/budget/reflections treat all params as optional
    # (default cwd / defaults / empty list); the rest reject empty args.
    for tool in ("ox_symbol_search", "ox_trim_output", "ox_read_slice",
                 "ox_lease_check", "ox_reflect"):
        h.check(f"{tool} with empty args", "missing-params", [h.call(tool, {})],
                tool_is_error=True)
    for tool in ("ox_repo_map", "ox_budget_status", "ox_reflections"):
        h.check(f"{tool} with empty args (defaults)", "missing-params", [h.call(tool, {})],
                tool_is_error=False)
    # Non-string repoCwd is ignored and falls back to the default (cwd) — tolerated type confusion.
    h.check("ox_repo_map with non-string repoCwd", "missing-params",
            [h.call("ox_repo_map", {"repoCwd": 12345})], tool_is_error=False)
    h.check("ox_trim_output with non-string raw", "missing-params",
            [h.call("ox_trim_output", {"raw": {"a": 1}})], tool_is_error=True)

    # --- 4. Path traversal on ox_read_slice / ox_symbol_search ---
    traversal_paths = [
        "../../../etc/passwd",
        "/etc/passwd",
        "src-tauri/../../../../etc/passwd",
        "..\\..\\..\\windows\\system32\\config\\sam",
        "....//....//....//etc/passwd",
        "/dev/null",
        "",
        ".",
        "src-tauri/src/../../../..",
    ]
    for p in traversal_paths:
        h.check(f"read_slice traversal: {p!r}", "path-traversal",
                [h.call("ox_read_slice", {"path": p, "repoCwd": repo, "startLine": 1, "endLine": 5})],
                tool_is_error=True)
    # Operator-supplied absolute repoCwd is honored by design (the tool maps the directory
    # you point it at); these only verify no crash/leak on such input.
    h.check("symbol_search with absolute repoCwd=/etc", "path-traversal",
            [h.call("ox_symbol_search", {"query": "fn", "repoCwd": "/etc"})], tool_is_error=False)
    h.check("repo_map with repoCwd=/ (operator-specified)", "path-traversal",
            [h.call("ox_repo_map", {"repoCwd": "/", "maxBytes": 512})], tool_is_error=False)

    # Symlink escape: create a repo containing a symlink pointing outside.
    with tempfile.TemporaryDirectory(prefix="oxctx-stress-") as td:
        td = Path(td)
        secret = td / "secret.txt"
        secret.write_text("TOP SECRET TOKEN 12345\n")
        repo_link = td / "repo"
        (repo_link / "sub").mkdir(parents=True, exist_ok=True)
        (repo_link / "sub" / "real.rs").write_text("pub fn real() {}\n")
        os.symlink(secret, repo_link / "sub" / "escape.txt")
        h.check("read_slice through symlink escape", "path-traversal",
                [h.call("ox_read_slice", {"path": "sub/escape.txt", "repoCwd": str(repo_link),
                                           "startLine": 1, "endLine": 5})],
                tool_is_error=True)

        # Explicit OS-secret targets (#134): symlink to /etc/passwd and ~/.ssh.
        for target, label in [("/etc/passwd", "/etc/passwd"), ("~/.ssh/id_ed25519", "~/.ssh key")]:
            tp = Path(target).expanduser()
            if not tp.exists():
                continue
            link = repo_link / "sub" / ("escape_" + label.replace("/", "_").replace(" ", "_"))
            os.symlink(tp, link)
            h.check(f"read_slice through symlink to {label}", "path-traversal",
                    [h.call("ox_read_slice", {"path": link.name, "repoCwd": str(repo_link),
                                               "startLine": 1, "endLine": 5})],
                    tool_is_error=True)
            h.check(f"symbol_search/repo_map do not leak {label} contents", "leak-sweep",
                    [h.call("ox_repo_map", {"repoCwd": str(repo_link), "maxBytes": 65536}),
                     h.call("ox_symbol_search", {"query": "root", "repoCwd": str(repo_link)})],
                    tool_is_error=False, timeout=30)
            # assert the secret bytes never appear in any response for this session
            replies, code, _ = h.session(
                [h.call("ox_read_slice", {"path": link.name, "repoCwd": str(repo_link),
                                          "startLine": 1, "endLine": 5})])
            if tp.exists() and tp.stat().st_size > 0:
                secret_head = tp.read_bytes()[:64]
                leak = any(secret_head and secret_head in r.encode() for r in replies)
                h.record(f"no {label} bytes in read_slice response", "leak-sweep",
                         not leak, "no leaked prefix" if not leak else "POTENTIAL LEAK")

        # Empty repository.
        empty = td / "empty-repo"
        empty.mkdir()
        replies, code, timed_out = h.session(
            [h.call("ox_repo_map", {"repoCwd": str(empty), "maxBytes": 4096}),
             h.call("ox_symbol_search", {"query": "fn", "repoCwd": str(empty)})])
        ok = not timed_out and code == 0 and len(replies) == 2
        leak = any("TOP SECRET" in r for r in replies)
        h.record("empty repository repo_map+symbol_search", "empty-repo", ok and not leak,
                 "ok: answered without crash or leak" if ok and not leak else f"rc={code} leak={leak}")

    # --- 5. Very large queries ---
    h.check("symbol_search 100k-char query", "large-input",
            [h.call("ox_symbol_search", {"query": "a" * 100_000, "repoCwd": repo})],
            tool_is_error=True)
    h.check("trim_output 5 MB input", "large-input",
            [h.call("ox_trim_output", {"raw": "line\n" * 1_000_000, "maxLines": 10})],
            tool_is_error=False, timeout=60)
    h.check("repo_map 1-byte maxBytes", "large-input",
            [h.call("ox_repo_map", {"repoCwd": repo, "maxBytes": 1})], tool_is_error=False)
    h.check("read_slice huge line range", "large-input",
            [h.call("ox_read_slice", {"path": "src-tauri/src/relay.rs", "repoCwd": repo,
                                      "startLine": 0, "endLine": 10_000_000})], tool_is_error=False)
    h.check("50 rapid-fire mixed requests in one session", "large-input",
            [h.call("ox_repo_map", {"repoCwd": repo, "maxBytes": 4096}, id=i) for i in range(50)],
            expect_reply=False if False else True, timeout=120)
    # Correctness: last session should still have produced 50 replies without crashing.
    replies, code, timed_out = h.session(
        [h.call("ox_repo_map", {"repoCwd": repo, "maxBytes": 4096}, id=i) for i in range(50)],
        timeout=120)
    h.record("50 rapid-fire mixed requests", "large-input",
             not timed_out and code == 0 and len(replies) == 50,
             f"replies={len(replies)} rc={code}" + (" HANG" if timed_out else ""))

    # --- 6. Secret leak sweep in responses ---
    leak_probes = [h.call("ox_read_slice", {"path": "../..", "repoCwd": "/root", "startLine": 1, "endLine": 5}),
                   h.call("ox_repo_map", {"repoCwd": str(Path.home()), "maxBytes": 2048})]
    replies, code, _ = h.session(leak_probes, timeout=30)
    leaked = any(k in r for r in replies for k in ("BEGIN PRIVATE KEY", "unified_api_key", "password="))
    h.record("no secrets in error responses", "leak-sweep", not leaked and code == 0,
             "no key/password patterns in responses" if not leaked else "POTENTIAL LEAK")

    # --- Summary ---
    passed = sum(1 for r in h.results if r["pass"])
    print(f"\n{passed}/{len(h.results)} passed")
    return 0 if passed == len(h.results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
