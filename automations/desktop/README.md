# Desktop Control Test Kit

Safe, reproducible harnesses for the DeskDive / FreeFall recipes in [`docs/DESKTOP-CONTROL.md`](../../docs/DESKTOP-CONTROL.md). Owner: `@hsaif2208-a11y`.

| File | Platform | What it does |
| --- | --- | --- |
| `desktop-fixture.ps1` | Windows (PowerShell + WinForms) | Launches a controlled **KOVA DeskDive Fixture** window with a TextBox and mirrors its text to a temp state file every 200 ms. |
| `deskdive-recipe-test.py` | Windows | Drives the fixture through DeskDive's MCP stdio server (`desktop_observe`, `desktop_act` key + text, `overlay_annotate`, `session_status`, `session_stop`). Aborts if the fixture is not the focused window, verifies the typed marker in the state file, verifies the fail-closed local-confirmation path under `--headless`, and prints sanitized JSON. Never saves or prints captured screen images. |
| `freefall-offline-demo.py` | Windows (FreeFall preview) | Starts the FreeFall bundled brain with the offline `fake:demo` provider + `local` decider on a free loopback port, runs `freefall-windows.exe --fake --mode dry-run|guide --text hi`, checks for exit 0 + `ok=true` commands + dry-run notice, then stops the brain. |

## Run

```powershell
# DeskDive v0.4.2 installed (e.g. %LOCALAPPDATA%\DeskDive\bin\deskdive.exe)
python automations/desktop/deskdive-recipe-test.py
# or: python automations/desktop/deskdive-recipe-test.py --deskdive "C:\path\to\deskdive.exe"

# FreeFall v0.3.0 Windows preview MSI extracted (admin extract, no install required):
#   msiexec /a Freefall-windows-x64.msi /qn TARGETDIR="C:\temp\freefall"
python automations/desktop/freefall-offline-demo.py --freefall-root "C:\temp\freefall\PFiles64\Freefall"
```

Both scripts exit `0` only when every expectation passes (`result: "PASS"` in the JSON output).

## What the 2026-12-24 Windows 11 run proved

- **DeskDive v0.4.2** (`SHA256` verified against upstream `SHA256SUMS`): `deskdive doctor --json` → `status:"ok"` with 6/6 checks ok. The MCP fixture test returned `result:"PASS"`:
  - `desktop_observe` identified the focused fixture window;
  - `desktop_act` key chord executed; text injection executed and the marker appeared in the fixture state file;
  - newline-containing text failed closed with `Action requires local confirmation, which is unavailable on the active overlay.` (headless mode has no local confirmation surface);
  - `overlay_annotate` box + label executed;
  - `session_stop` moved the session to `terminated`.
- **FreeFall v0.3.0 Windows preview** (`SHA256` verified, extracted from MSI): brain listened on a loopback URL with `provider=fake:demo decider=local`; fake client runs exited `0` for `dry-run` (5 `ok=true` commands) and `guide` (2 `ok=true` commands), each printing the dry-run notice. The Windows preview does **not** click or type yet, and a separately launched brain prints `brain not verified: this launch did not start the brain...` (as in the upstream two-terminal demo).

## Limits (not claimed as tested)

- Full walkthrough against a running packaged **KOVA AGENT** window (recipes 1/2).
- Live FreeFall actions (app + model keys/permissions) — only the offline fake/dry-run demo was exercised here.
- macOS and Linux hosts — the recipes are documented as cross-platform, but the runs above were Windows 11 only.
- The fixture test writes nothing into the repo; it uses a temp folder and cleans it up. It only sends input after confirming the fixture window is focused, and never prints screenshots.
