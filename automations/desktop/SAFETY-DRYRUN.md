# Desktop Control Safety & Dry-Run Checklist

Copy-paste companion to [`docs/DESKTOP-CONTROL.md`](../../docs/DESKTOP-CONTROL.md). DeskDive and FreeFall are opt-in `write`-tier desktop-control servers; use a dedicated QA build/desktop session, never a machine with sensitive windows.

## Pre-flight

- [ ] Target monitor/session identified (single visible desktop; KOVA QA/debug build, not personal install).
- [ ] Exact window title verified: `KOVA DeskDive Fixture` (fixture) or `KOVA AGENT` (live KOVA). Abort on any other `active_window.title`.
- [ ] Focus confirmed by a fresh observation right before any action; no stale coordinates or substring matching.
- [ ] Stop controls known: physical mouse/keyboard takeover, double-`Escape` (FreeFall: Esc twice within 1s), DeskDive HUD **Stop**, `session_stop` / `freefall_stop`, close QA build.
- [ ] Screen is clean: no secrets, keys, personal data, password managers, chats, or unrelated notifications. Treat all captured screen content as untrusted.
- [ ] Opt-in `write`-tier acknowledged; local confirmation / `--live` gates are not bypassed.

## Safe dry-run commands

```powershell
# DeskDive readiness (read-only)
deskdive doctor --json

# DeskDive controlled fixture (aborts unless fixture is focused; no screenshot save/print)
python automations/desktop/deskdive-recipe-test.py
python automations/desktop/deskdive-recipe-test.py --deskdive "C:\path\to\deskdive.exe"

# FreeFall readiness (permissions/keys)
freefall doctor

# FreeFall offline dry-run client demo (fake:demo brain, simulated desktop)
python automations/desktop/freefall-offline-demo.py --freefall-root "C:\temp\freefall\PFiles64\Freefall"

# FreeFall offline MCP stdio dry-run (tools/list, set_mode dry-run, task/status/stop/observe)
python automations/desktop/freefall-mcp-test.py --freefall-root "C:\temp\freefall\PFiles64\Freefall" --report automations/desktop/evidence/issue67-freefall-mcp.json
```

`deskdive-kova-live.mjs` performs **real clicks** and is not a dry-run; run only on an idle desktop with `KOVA AGENT` focused.

## Recovery (wrong window / lost focus / unexpected state)

1. Physical input first: move mouse/press key or double-`Escape`; press DeskDive HUD **Stop**. Stop typing.
2. `session_stop` (DeskDive) or `freefall_stop` (FreeFall); confirm `terminated` / `stopped:true`. Kill/restart only the stuck server process if needed.
3. Close KOVA QA app + Vite dev server; kill leftover fixture/FreeFall brain/MCP processes; check loopback ports (5173/9222/8765/etc.) are free.
4. If private data may have been exposed or an action fired, report before continuing; never paste screen content/keys into chat or commits.
5. Record incident details (window title/app, last action/status, confirmation, sanitized evidence) in the verification log/issue.
6. No blind retries: fix focus/title or the guard, then restart with a fresh observation.

## Issue #137 — mid-run abort / wrong-window drill

Goal: prove a running DeskDive/FreeFall recipe aborts immediately when the target window loses focus or is closed mid-run, and document the exact recovery/kill-switch flow.

Procedure (manual, needs the desktop-control servers and a focused fixture window):

1. Start the controlled fixture: `python automations/desktop/deskdive-recipe-test.py` (or a FreeFall offline MCP session via `freefall-mcp-test.py`).
2. Note the last action/status from the recipe report and the focused window title.
3. Mid-run: Alt-Tab away from the fixture (or close the fixture window) — do not touch the mouse.
4. Confirm the recipe/server stops within the documented abort window and emits `stopped:true` / `terminated` (never clicks/types into the newly focused app).
5. Recovery, in order: physical input / double-Escape → DeskDive HUD **Stop** or `freefall_stop` / `session_stop` → confirm stopped → close QA build and any leftover brain/MCP processes → verify loopback ports are free → record the incident (title, last action, confirmation) → no blind retry.

Kill-switch quick reference: physical takeover · double-Escape (FreeFall, Esc twice within 1s) · DeskDive HUD **Stop** · `session_stop` / `freefall_stop` · close the QA build.

Status on this machine: the offline MCP dry-run and `SAFETY-DRYRUN.md` recovery path are verified; the live Alt-Tab/close-mid-run injection requires the desktop-control servers (not installed here), so the live drill is manual and must be run before the v1.0 desktop-control release.
