# Troubleshooting — real bugs we actually hit

Searchable by exact error message. Format per entry: **Symptom / Error** → **Cause** (one sentence) → **Fix** (exact command/steps).

> Status: Saif's section is complete below (`@hsaif2208-a11y`). The other owners' sections are stubbed with their assigned topics from Issue #119 — each teammate should replace their stub with their top 2 real gotchas so the doc meets its done-when bar.

## @hsaif2208-a11y — Desktop automation, evals, QA matrix, Windows build/test

### 1. DeskDive session pauses mid-run: `Action rejected: session is currently paused.` (`-32001`)

- **Symptom / Error:** DeskDive MCP `desktop_observe`/`desktop_act` suddenly returns JSON-RPC `-32001` with `data: {state: "paused"}` and message `Action rejected: session is currently paused.` (seen live during Issue #67 KOVA walkthrough after 7 successful screen clicks).
- **Cause:** Any physical mouse/keyboard input (operator takeover) pauses DeskDive automation immediately by design.
- **Fix:** Stop sending input, let the operator finish, then start a fresh DeskDive session (`session_stop` was already called by the harness) and re-run on an idle desktop. Do not try to bypass the pause. Always check `active_window.title` first and require the exact expected title (`KOVA AGENT`) before sending input — a substring match can hit a browser tab mentioning the repo. Harnesses: `automations/desktop/deskdive-kova-live.mjs` (guard + re-observe), `automations/desktop/deskdive-recipe-test.py`.

### 2. PowerShell blocks npm scripts: `npm.ps1 cannot be loaded because running scripts is disabled`

- **Symptom / Error:** `npm --prefix frontend-upgrade ci` fails under PowerShell with `UnauthorizedAccess` / execution-policy errors (also `.ps1` webhook helpers appear blocked).
- **Cause:** Windows PowerShell execution policy blocks `npm.ps1` shims.
- **Fix:** Invoke npm through `cmd`: `cmd /c "npm --prefix frontend-upgrade ci"` and `cmd /c "npm --prefix frontend-upgrade run build"`, or run one-off scripts with `powershell -ExecutionPolicy Bypass -File <script.ps1>`. For evals: `python evals/run_evals.py self-check` (no npm needed).

### 3. Windows build fails with paths containing spaces: `windres: preprocessing failed` / `cc1.exe: fatal error: shiii\KOVA-AGENT\... No such file or directory`

- **Symptom / Error:** `cargo build` (Tauri `tauri-build` resource step) fails when the repo lives under a path with spaces; `windres` splits the `resource.rc` path at the space.
- **Cause:** GNU `windres` invocation through `tauri-winres`/`embed-resource` does not quote the spaced output path.
- **Fix (local only, do not commit):** map the repo to a space-free drive and build there:
  ```powershell
  subst X: "C:\path with spaces\KOVA-AGENT"
  $env:Path = "$HOME\.cargo\bin;$env:Path"; Set-Location X:\
  cargo test --manifest-path src-tauri/Cargo.toml
  subst X: /D
  ```
  (If the same build then fails with `ld.exe: error: export ordinal too large`, that is the MinGW `cdylib` limit — locally set `crate-type = ["rlib"]` temporarily, restore before committing, as done for smoke builds.)

### 4. Build fails with `The process cannot access the file because it is being used by another process. (os error 32)` on `libresource.a`

- **Symptom / Error:** `tauri-build` custom build command fails copying/linking `libresource.a`; `cargo build` exits 101 before compiling the crate.
- **Cause:** A still-running `ox-ctx.exe` MCP server from a previous session has the debug target directory open, so `tauri-build` cannot copy `WebView2Loader.dll` / link resources.
- **Fix:** Stop stale MCP servers before rebuilding: `Get-Process ox-ctx,kova-agent -ErrorAction SilentlyContinue | Stop-Process -Force`, then rerun the build. (Restart your MCP host afterwards if you need `ox-ctx` again; it will respawn.)

### 5. Throwaway-home tests still hit the real home directory (Windows `dirs` crate)

- **Symptom / Error:** Setting `USERPROFILE`/`HOME` to a temp dir has no effect — the app/`ox-ctx` still read the real `~/.kova-agent/hive`, so "isolated" tests pollute real state (hit during Issue #141 repro).
- **Cause:** The Rust `dirs` crate resolves Windows folders via Known Folders APIs, ignoring `USERPROFILE` environment overrides.
- **Fix:** Redirect state through the app's own config: write `harnessHome` (absolute throwaway path) into `%APPDATA%\kova-agent\config.json` (back up the original bytes first, restore/delete afterwards), which makes `hive_root()` use `<harnessHome>/hive`. Pattern used by `automations/corrupt-json-test.py`. Never point tests at the real hive without a backup.

### 6. Debug app opens a blank/`about:blank` page and CDP shows no Tauri bridge

- **Symptom / Error:** Launching `src-tauri/target/debug/kova-agent.exe` directly shows a blank page (or CDP target `about:blank` with `window.__TAURI_INTERNALS__` undefined) and every IPC call fails.
- **Cause:** A debug Tauri binary loads `build.devUrl` (`http://127.0.0.1:5173`), so without the Vite dev server there is no frontend to bridge to.
- **Fix:** Start the frontend first, then the app:
  ```powershell
  cmd /c "npm --prefix frontend-upgrade run dev"   # leave running on 127.0.0.1:5173
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222 --remote-allow-origins=*"
  .\src-tauri\target\debug\kova-agent.exe
  ```
  For CDP drivers, wait/poll for `typeof window.__TAURI_INTERNALS__ === "object"` instead of assuming the first page target is ready (see `automations/e2e-cdp-driver.mjs`).

### 7. Running the eval task suite locally

- **Symptom / Error:** `python evals/run_evals.py prepare <task> <dest>` copies `tests/` into the workspace, leaking the hidden checks to the model.
- **Cause:** Older `prepare` copied fixture + tests together (fixed: `prepare` copies fixture only; `verify` overlays hidden tests after the model exits).
- **Fix:** Always use the current runner: `python evals/run_evals.py self-check` (6/6 gate), `prepare` for a model attempt, `verify` afterwards. Automated sweep: `python evals/run_scoreboard.py --out evals/scoreboard/runs/<date>-weekly.json`.

## @Ahnaf-Code55 — pending owner entries

Topics assigned in Issue #119: Linux Wayland/WebKit (`WEBKIT_DISABLE_DMABUF_RENDERER=1`), `git stash create` failures, Windows `sh`/CRLF notes, `ox-ctx --doctor`.
_Index only — please replace with your top 2 real gotchas in the Symptom/Cause/Fix format above._

## @TRahman2414 — pending owner entries

Topics assigned in Issue #119: CSP / `Origin` 403 rejections, non-loopback `relay_token` errors, `npm audit` workspace checks.
_Index only — please replace with your top 2 real gotchas in the Symptom/Cause/Fix format above._

## @rahat010122 — pending owner entries

Topics assigned in Issue #119: Vite dev preview vs real Tauri (`isTauri()`), mocked bridge debugging, favicon/localStorage gotchas.
_Index only — please replace with your top 2 real gotchas in the Symptom/Cause/Fix format above._
