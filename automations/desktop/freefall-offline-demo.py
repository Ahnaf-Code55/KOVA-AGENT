#!/usr/bin/env python3
"""Offline FreeFall Windows-preview dry-run demo test.

FreeFall's Windows preview (v0.3.0) ships a bundled Python brain and a
`freefall-windows.exe` client. This script starts the brain with the offline
`fake:demo` provider + `local` decider on a free loopback port, runs the fake
client in `dry-run` and `guide` modes with the text "hi", reports whether every
planned command returned `ok=true`, and stops the brain.

Nothing is clicked or typed by the Windows preview; the `--fake` client uses a
simulated desktop and no screen, microphone, or API key is required. This
validates the recipe's brain/client wiring and safe dry-run flow only.

Usage (Windows preview extracted from Freefall-windows-x64.msi):
  python automations/desktop/freefall-offline-demo.py --freefall-root "%LOCALAPPDATA%\\Freefall"
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--freefall-root", required=True, help="folder containing freefall-brain.cmd and bin\\freefall-windows.exe")
    parser.add_argument("--timeout", type=int, default=25, help="seconds per client run")
    args = parser.parse_args()

    root = Path(args.freefall_root).resolve()
    brain_cmd = root / "freefall-brain.cmd"
    client = root / "bin" / "freefall-windows.exe"
    if os.name != "nt":
        print("This test targets the FreeFall Windows preview.", file=sys.stderr)
        return 2
    if not brain_cmd.is_file() or not client.is_file():
        print(f"FreeFall preview files not found under {root}", file=sys.stderr)
        return 2

    port = free_port()
    brain_url = f"ws://127.0.0.1:{port}/v1/session"
    brain = subprocess.Popen(
        ["cmd.exe", "/c", str(brain_cmd), "--provider", "fake:demo", "--decider", "local", "--port", str(port)],
        cwd=str(root),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    out: dict = {"brainUrl": brain_url, "clientRuns": []}
    try:
        listening = False
        brain_lines: list[str] = []
        deadline = time.time() + 20
        while time.time() < deadline:
            line = brain.stdout.readline()
            if not line:
                break
            brain_lines.append(line.rstrip())
            if "brain listening" in line.lower():
                listening = True
                break
        out["brainListening"] = listening
        out["brainBanner"] = next((l for l in brain_lines if "brain listening" in l.lower()), None)
        if not listening:
            out["result"] = "FAIL"
            out["brainTail"] = brain_lines[-6:]
            print(json.dumps(out, indent=2))
            return 1

        all_ok = True
        for mode in ("dry-run", "guide"):
            try:
                proc = subprocess.run(
                    [str(client), "--fake", "--brain", brain_url, "--mode", mode, "--text", "hi"],
                    cwd=str(root),
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=args.timeout,
                )
                stdout = (proc.stdout or "").strip()
                stdout_lines = stdout.splitlines()
                ok_lines = [l for l in stdout_lines if " ok=true" in l]
                dry_run_note = any("dry run" in l.lower() for l in stdout_lines)
                ok = proc.returncode == 0 and len(ok_lines) > 0 and dry_run_note
                all_ok = all_ok and ok
                out["clientRuns"].append({
                    "mode": mode,
                    "exitCode": proc.returncode,
                    "okCommands": len(ok_lines),
                    "dryRunNotice": dry_run_note,
                    "firstLines": stdout_lines[:4],
                    "stderr": (proc.stderr or "").strip()[:300],
                    "pass": ok,
                })
            except subprocess.TimeoutExpired:
                all_ok = False
                out["clientRuns"].append({"mode": mode, "pass": False, "error": "timeout"})

        out["result"] = "PASS" if all_ok else "FAIL"
        print(json.dumps(out, indent=2))
        return 0 if all_ok else 1
    finally:
        subprocess.run(["taskkill", "/PID", str(brain.pid), "/T", "/F"], capture_output=True)
        try:
            brain.terminate()
        except OSError:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
