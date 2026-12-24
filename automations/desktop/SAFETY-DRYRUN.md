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
