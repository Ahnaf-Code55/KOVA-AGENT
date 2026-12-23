#!/usr/bin/env python3
"""FreeFall MCP stdio verification against the offline fake/demo brain (Windows preview).

Starts the FreeFall Windows-preview bundled brain with `--provider fake:demo
--decider local` on loopback, then drives the bundled `freefall.cli mcp` stdio
server through JSON-RPC: initialize, tools/list, freefall_set_mode (dry-run),
freefall_run_task ("hi"), freefall_task_status polling, freefall_tasks,
freefall_stop, and freefall_observe.

This is an offline, dry-run-only check: the Windows preview never clicks or
types, and `--fake` uses a simulated desktop (no screen/microphone/API key).
Live FreeFall app actions remain a separate, untested recipe.

Usage:
  python automations/desktop/freefall-mcp-test.py \
    --freefall-root "%TEMP%\\opencode\\freefall-msi-extract\\PFiles64\\Freefall" \
    --report automations/desktop/evidence/issue67-freefall-mcp.json
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--freefall-root", required=True, help="folder containing freefall-brain.cmd and brain\\python\\python.exe")
    parser.add_argument("--report", required=True, help="output JSON report path")
    parser.add_argument("--port", type=int, default=8765, help="loopback brain port (default 8765)")
    args = parser.parse_args()

    if os.name != "nt":
        print("This test targets the FreeFall Windows preview (bundled Python/brain).", file=sys.stderr)
        return 2
    root = Path(args.freefall_root).resolve()
    brain_cmd = root / "freefall-brain.cmd"
    py = root / "brain" / "python" / "python.exe"
    if not brain_cmd.is_file() or not py.is_file():
        print(f"FreeFall preview files not found under {root}", file=sys.stderr)
        return 2

    report: dict = {
        "tool": "FreeFall",
        "version": "0.3.0 Windows preview (bundled Python)",
        "mode": "offline fake:demo brain + local decider; dry-run/guide metadata only; no real desktop input",
        "port": args.port,
    }
    brain = subprocess.Popen(
        ["cmd.exe", "/c", str(brain_cmd), "--provider", "fake:demo", "--decider", "local", "--port", str(args.port)],
        cwd=str(root), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
    )
    try:
        listening = False
        lines: list[str] = []
        deadline = time.time() + 20
        while time.time() < deadline:
            line = brain.stdout.readline()
            if not line:
                break
            lines.append(line.rstrip())
            if "brain listening" in line.lower():
                listening = True
                break
        report["brainListening"] = listening
        report["brainBanner"] = next((l for l in lines if "brain listening" in l.lower()), None)
        if not listening:
            report["result"] = "FAIL"
            report["brainTail"] = lines[-6:]
            Path(args.report).parent.mkdir(parents=True, exist_ok=True)
            Path(args.report).write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            print(json.dumps(report, indent=2))
            return 1

        proc = subprocess.Popen(
            [str(py), "-I", "-B", "-m", "freefall.cli", "mcp"],
            cwd=str(root), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", errors="replace",
        )
        seq = [0]

        def _request(method: str, params=None, timeout: int = 20) -> dict:
            seq[0] += 1
            request_id = seq[0]
            msg = {"jsonrpc": "2.0", "id": request_id, "method": method}
            if params is not None:
                msg["params"] = params
            proc.stdin.write(json.dumps(msg) + "\n")
            proc.stdin.flush()
            deadline = time.time() + timeout
            while time.time() < deadline:
                line = proc.stdout.readline()
                if not line:
                    break
                line = line.strip()
                if not line.startswith("{"):
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if obj.get("id") == request_id:
                    return obj
            raise TimeoutError(f"no response to {method}")

        def call_tool(name: str, arguments: dict | None = None, timeout: int = 30) -> dict:
            resp = _request("tools/call", {"name": name, "arguments": arguments or {}}, timeout=timeout)
            result = resp.get("result", {})
            texts = [c.get("text") for c in result.get("content", []) if c.get("type") == "text"]
            parsed = None
            if texts:
                try:
                    parsed = json.loads(texts[0])
                except Exception:
                    parsed = texts[0]
            return {"isError": result.get("isError"), "parsed": parsed, "raw_error": resp.get("error")}

        try:
            init = _request("initialize", {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "kova-live-test", "version": "1.0"}})
            report["serverInfo"] = init.get("result", {}).get("serverInfo")
            tools = _request("tools/list", {})
            report["tools"] = [t["name"] for t in tools.get("result", {}).get("tools", [])]
            proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
            proc.stdin.flush()

            report["setMode"] = call_tool("freefall_set_mode", {"mode": "dry-run"})
            run = call_tool("freefall_run_task", {"text": "hi", "mode": "dry-run", "provider": "fake:demo", "decider": "local"})
            report["runTask"] = run
            parsed_run = run.get("parsed") if isinstance(run.get("parsed"), dict) else {}
            task_id = parsed_run.get("task_id") or parsed_run.get("id") or parsed_run.get("taskId")
            report["taskId"] = task_id
            statuses = []
            if task_id is not None:
                for _ in range(15):
                    status = call_tool("freefall_task_status", {"id": task_id})
                    statuses.append(status)
                    parsed_status = status.get("parsed") if isinstance(status.get("parsed"), dict) else {}
                    if parsed_status.get("outcome") in ("completed", "stopped", "needs_input"):
                        break
                    time.sleep(0.5)
            report["taskStatuses"] = statuses
            report["tasks"] = call_tool("freefall_tasks")
            report["stop"] = call_tool("freefall_stop")
            report["observe"] = call_tool("freefall_observe", {}, timeout=15)
        finally:
            try:
                proc.stdin.close()
            except OSError:
                pass
            proc.terminate()
            try:
                _, err = proc.communicate(timeout=5)
            except Exception:
                _, err = "", ""
            report["mcpStderrTail"] = (err or "").strip()[-400:]

        final_task = None
        for status in report.get("taskStatuses", []):
            parsed_status = status.get("parsed") if isinstance(status.get("parsed"), dict) else {}
            if parsed_status.get("outcome"):
                final_task = parsed_status
                break
        parsed_stop = report.get("stop", {}).get("parsed") if isinstance(report.get("stop", {}).get("parsed"), dict) else {}
        parsed_observe = report.get("observe", {}).get("parsed") if isinstance(report.get("observe", {}).get("parsed"), dict) else {}
        ok = (
            listening
            and "freefall_observe" in report.get("tools", [])
            and report.get("setMode", {}).get("parsed", {}).get("mode") == "dry-run"
            and report.get("runTask", {}).get("isError") is False
            and task_id is not None
            and final_task is not None
            and final_task.get("outcome") == "completed"
            and any("dry run finished" in n.lower() for n in final_task.get("notes", []))
            and parsed_stop.get("stopped") is True
            and parsed_observe.get("mode") == "dry-run"
        )
        report["result"] = "PASS" if ok else "FAIL"
        Path(args.report).parent.mkdir(parents=True, exist_ok=True)
        Path(args.report).write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(json.dumps({k: report.get(k) for k in ("result", "version", "serverInfo", "brainBanner", "tools", "taskId")}, indent=2, ensure_ascii=False))
        print("wrote", args.report)
        return 0 if ok else 1
    finally:
        subprocess.run(["taskkill", "/PID", str(brain.pid), "/T", "/F"], capture_output=True)
        try:
            brain.terminate()
        except OSError:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
