#!/usr/bin/env python3
"""Safe Windows desktop-automation recipe test using DeskDive's MCP stdio server.

It launches a controlled WinForms fixture window (desktop-fixture.ps1), then
drives it through the six DeskDive MCP tools: desktop_observe, desktop_act
(key chord + text), overlay_annotate, session_status and session_stop.

The test aborts before sending any action if the focused window is not the
fixture. It never saves or prints the captured screen image. The negative case
(starting text with a newline under --headless) verifies fail-closed local
confirmation: DeskDive refuses the action when no confirmation surface exists.

Usage (from anywhere):
  python automations/desktop/deskdive-recipe-test.py
  python automations/desktop/deskdive-recipe-test.py --deskdive "C:\\path\\deskdive.exe"
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

FIXTURE_TITLE = "KOVA DeskDive Fixture"
MARKER = "KOVA DeskDive smoke OK 2026-12-24"


def default_deskdive() -> str:
    local = os.environ.get("LOCALAPPDATA")
    if local:
        candidate = Path(local) / "DeskDive" / "bin" / "deskdive.exe"
        if candidate.is_file():
            return str(candidate)
    found = shutil.which("deskdive")
    return found or "deskdive"


class DeskDiveMcp:
    def __init__(self, exe: str):
        self.proc = subprocess.Popen(
            [exe, "mcp", "--headless"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        self.seq = 0

    def request(self, method: str, params=None) -> dict:
        self.seq += 1
        message = {"jsonrpc": "2.0", "id": self.seq, "method": method}
        if params is not None:
            message["params"] = params
        self.proc.stdin.write(json.dumps(message) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            raise RuntimeError(f"no MCP response for {method}: {self.proc.stderr.read()}")
        return json.loads(line)

    def call(self, name: str, arguments: dict) -> dict:
        response = self.request("tools/call", {"name": name, "arguments": arguments})
        result = response.get("result", {})
        texts = [c.get("text", "") for c in result.get("content", []) if c.get("type") == "text"]
        parsed = None
        if texts:
            try:
                parsed = json.loads(texts[0])
            except json.JSONDecodeError:
                parsed = texts[0]
        return {"isError": result.get("isError"), "parsed": parsed, "raw_error": response.get("error")}

    def close(self) -> None:
        try:
            self.proc.stdin.close()
        except OSError:
            pass
        self.proc.terminate()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--deskdive", default=default_deskdive(), help="path to deskdive executable")
    parser.add_argument("--fixture", default=str(Path(__file__).with_name("desktop-fixture.ps1")))
    args = parser.parse_args()

    if os.name != "nt":
        print("This fixture test targets Windows (WinForms + PowerShell).", file=sys.stderr)
        return 2

    tmp_dir = Path(tempfile.mkdtemp(prefix="kova-deskdive-recipe-"))
    state_path = tmp_dir / "fixture-state.txt"
    fixture = subprocess.Popen(
        [
            "powershell", "-STA", "-NoProfile", "-ExecutionPolicy", "Bypass",
            "-File", args.fixture, "-StatePath", str(state_path),
        ]
    )
    mcp = None
    out: dict = {"marker": MARKER, "temporaryFixtureDir": str(tmp_dir)}
    ok = False
    try:
        # Wait for the fixture window and its state file to appear.
        for _ in range(40):
            if state_path.exists():
                break
            time.sleep(0.1)
        time.sleep(1.0)

        mcp = DeskDiveMcp(args.deskdive)
        mcp.request("initialize", {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {"name": "kova-recipe-test", "version": "1.0"},
        })

        def status() -> dict:
            return mcp.call("session_status", {})["parsed"]

        def observe() -> dict:
            return mcp.call("desktop_observe", {"max_size": [640, 360]})["parsed"]

        def act(obs: dict | None, action: dict, command_id: str) -> dict:
            st = status()
            envelope = {
                "session_id": st["session_id"],
                "generation_id": st["generation_id"],
                "seq": st["next_seq"],
                "command_id": command_id,
                "observation_id": obs.get("observation_id") if obs else st.get("observation_id"),
                "scene_revision": st["scene_revision"],
            }
            return mcp.call("desktop_act", {"envelope": envelope, "action": action})

        obs = observe()
        window = obs.get("active_window") or {}
        out["initialWindow"] = {
            "app": window.get("app"),
            "title": window.get("title"),
            "bounds": obs.get("bounds"),
        }
        if FIXTURE_TITLE not in (window.get("title") or ""):
            out["aborted"] = f"fixture window not focused; active={window.get('title')!r}"
            print(json.dumps(out, indent=2))
            return 3

        key_result = act(obs, {"key": {"chord": ["Ctrl", "a"]}}, "recipe-key-1")
        out["keyChord"] = {"isError": key_result["isError"], "status": (key_result["parsed"] or {}).get("status")}
        time.sleep(0.35)

        obs = observe()
        text_result = act(obs, {"text": MARKER}, "recipe-text-1")
        out["textInject"] = {
            "isError": text_result["isError"],
            "status": (text_result["parsed"] or {}).get("status"),
        }
        time.sleep(0.9)
        state_text = state_path.read_text(encoding="utf-8") if state_path.exists() else ""
        out["stateContainsMarker"] = MARKER in state_text

        # Negative test: text containing a newline needs local confirmation; in
        # --headless mode there is no confirmation surface, so it must fail closed.
        obs = observe()
        blocked = act(obs, {"text": MARKER + "\n"}, "recipe-text-confirm-1")
        parsed_blocked = blocked["parsed"] if isinstance(blocked["parsed"], dict) else {}
        out["confirmationFailClosed"] = {
            "isError": blocked["isError"],
            "status": parsed_blocked.get("status"),
            "reason": parsed_blocked.get("reason"),
        }

        # Overlay annotation (box + normalized label).
        obs = observe()
        st = status()
        envelope = {
            "session_id": st["session_id"],
            "generation_id": st["generation_id"],
            "seq": st["next_seq"],
            "command_id": "recipe-annotate-1",
            "observation_id": obs.get("observation_id"),
            "scene_revision": st["scene_revision"],
        }
        ann = mcp.call("overlay_annotate", {
            "envelope": envelope,
            "base_revision": st["scene_revision"],
            "shapes": [
                {"box": {"bounds": {"x": 640, "y": 380, "width": 480, "height": 160}}},
                {"label": {"at": {"x": 0.36, "y": 0.38}, "text": "KOVA smoke marker"}},
            ],
        })
        ann_parsed = ann["parsed"] if isinstance(ann["parsed"], dict) else {}
        out["annotate"] = {"isError": ann["isError"], "status": ann_parsed.get("status")}
        time.sleep(0.4)

        st_before = status()
        out["statusBeforeStop"] = {
            "state": st_before.get("state"),
            "generationId": st_before.get("generation_id"),
            "sceneRevision": st_before.get("scene_revision"),
        }
        stop = mcp.call("session_stop", {})["parsed"]
        out["stop"] = {"state": stop.get("state") if isinstance(stop, dict) else None}
        after = status()
        out["statusAfterStop"] = {"state": after.get("state")}

        ok = (
            out["keyChord"].get("status") == "executed"
            and out["textInject"].get("status") == "executed"
            and out["stateContainsMarker"] is True
            and out["confirmationFailClosed"].get("isError") is True
            and out["annotate"].get("status") == "executed"
            and out["statusAfterStop"].get("state") == "terminated"
        )
        out["result"] = "PASS" if ok else "FAIL"
        print(json.dumps(out, indent=2))
        return 0 if ok else 1
    finally:
        if mcp is not None:
            mcp.close()
        subprocess.run(["taskkill", "/PID", str(fixture.pid), "/T", "/F"], capture_output=True)
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
