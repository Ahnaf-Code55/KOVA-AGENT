# Cross-Platform Desktop Control (DeskDive & FreeFall)

KOVA AGENT supports two open-source **SkyDive** alternatives as opt-in **MCP `stdio` servers** on **Linux, Windows, and macOS**. Both are `write`-tier capabilities: they are never enabled automatically and must be installed/registered deliberately by the user.

| Tool | Repo | Runtime | Platforms | MCP Command | Default |
| --- | --- | --- | --- | --- | --- |
| **DeskDive** | `lymvista/DeskDive` (v0.4.2 at time of writing) | Native Rust (~10–14 MB single binary) | Linux (X11 + Wayland), Windows, macOS | `deskdive mcp` | **OFF** (`write` tier) |
| **FreeFall** | `walidboulanouar/freefall` (v0.3.0 at time of writing) | Desktop app + Python brain/CLI | macOS 14+ Apple silicon; Windows/Linux in preview (MSI / AppImage) | `freefall mcp` | **OFF** (`write` tier) |

> **Repo reality note (updated 2026-12-24):** the legacy Electron `src/shared/mcpCatalog.ts` file and its Capabilities toggle were retired with the Electron cleanup and no longer exist in this repository. KOVA's current Rust backend exposes `desktop_control_status({ id: "deskdive" | "freefall" })` in `src-tauri/src/desktop.rs`, which reports `{ id, installed, path, doctorOk, doctorSummary, installHint }` (it looks up the binary on `PATH` and runs the read-only `deskdive doctor --json` for DeskDive). MCP registration itself is done in your coding-agent host below. See [Issue #4](https://github.com/Ahnaf-Code55/KOVA-AGENT/issues/4).

## Install DeskDive (recommended for Linux / Windows / macOS)

Upstream publishes prebuilt archives with `SHA256SUMS` on the [DeskDive v0.4.2 release](https://github.com/lymvista/DeskDive/releases/tag/v0.4.2). Prefer the checksum-verified archive (upstream's own skill warns against piping unverified remote scripts into a shell):

```powershell
# Windows x64 (PowerShell)
$archive = 'deskdive-x86_64-pc-windows-msvc.zip'
$base = 'https://github.com/lymvista/DeskDive/releases/download/v0.4.2'
Invoke-WebRequest "$base/$archive" -OutFile $archive
Invoke-WebRequest "$base/SHA256SUMS" -OutFile SHA256SUMS
$expected = (Select-String -Path SHA256SUMS -SimpleMatch $archive | Select-Object -First 1).Line.Split(' ', [System.StringSplitOptions]::RemoveEmptyEntries)[0].ToLower()
$actual = (Get-FileHash $archive -Algorithm SHA256).Hash.ToLower()
if ($actual -ne $expected) { throw "SHA-256 mismatch for $archive" }
$dest = Join-Path $env:LOCALAPPDATA 'DeskDive\bin'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Expand-Archive -Path $archive -DestinationPath $dest -Force
# Add $dest to PATH for your user session, then:
deskdive doctor --json
```

```sh
# Linux x86_64 example (macOS/ARM64: pick the matching archive from the release page)
base=https://github.com/lymvista/DeskDive/releases/download/v0.4.2
archive=deskdive-x86_64-unknown-linux-gnu.tar.gz
curl -fLO "$base/$archive" && curl -fLO "$base/SHA256SUMS"
grep "$archive" SHA256SUMS | sha256sum -c -
mkdir -p ~/.local/bin && tar -xzf "$archive" -C ~/.local/bin deskdive && chmod +x ~/.local/bin/deskdive
deskdive doctor --json
```

- Linux release archives include Wayland support. On KDE Plasma Wayland run `deskdive register` once.
- macOS: grant **Screen Recording** and **Accessibility** to the binary/host app in System Settings; clear quarantine after verifying `SHA256SUMS` (see upstream `docs/macos.md`).
- Windows: binaries are not Authenticode-signed yet — verify against `SHA256SUMS` and confirm SmartScreen prompts.
- From source (any OS with Rust 1.89+): `cargo install --locked --git https://github.com/lymvista/DeskDive --tag v0.4.2`.

## Install FreeFall (optional)

FreeFall is primarily a macOS 14+ Apple-silicon menu-bar/voice agent; Windows `.msi` and Linux `.AppImage` builds are previews. Get official downloads only from the [FreeFall releases](https://github.com/walidboulanouar/freefall/releases/latest) or upstream's checksum-verifying installer, and confirm `freefall` is on `PATH` (`freefall doctor` checks permissions/keys in plain words). See the upstream README for current macOS/Windows/Linux setup details.

## Connect to your coding agent (MCP)

DeskDive provides a non-destructive `connect` helper that writes only its own MCP entry:

```sh
deskdive connect claude-code   # or: codex | opencode | cursor | antigravity | github-copilot
deskdive mcp --print-config    # inspect the snippet first without editing anything
deskdive disconnect <host>     # remove the registration later
```

Manual equivalents:

- **Claude Code / Cursor / Gemini CLI style JSON:** `"mcpServers": { "deskdive": { "command": "<absolute path>/deskdive", "args": ["mcp"] } }`
- **Codex (`~/.codex/config.toml`):** `[mcp_servers.deskdive]` with `command = "<absolute path>"` and `args = ["mcp"]`
- **OpenCode:** add the entry printed by `deskdive mcp --print-config` (or `opencode mcp add deskdive --global -- <path-to-deskdive> mcp`).
- **FreeFall:** `"mcpServers": { "freefall": { "command": "<absolute path>/freefall", "args": ["mcp"] } }` (or `[mcp_servers.freefall]` for Codex). FreeFall's optional HTTP MCP at `127.0.0.1:8766` requires `FREEFALL_MCP_TOKEN` and `Authorization: Bearer <token>`; keep it loopback-only.

MCP callers do not need a standalone DeskDive model configuration; DeskDive's MCP mode supplies the six tools `desktop_observe`, `desktop_act`, `overlay_annotate`, `session_status`, `session_resume`, `session_stop`. Exact argument schemas come from the server's `tools/list` — always inspect them instead of guessing.

## Safety notes (read before any recipe)

- **Explicit opt-in:** both servers are `write`-tier and remain off until you install and register them. KOVA never auto-enables desktop control.
- **Physical takeover / emergency stop:** DeskDive pauses immediately when you move the mouse past its deadband or press a key; double-`Escape` or clicking HUD **Stop** halts a session. FreeFall stops on **Esc twice** within one second; touching mouse/keyboard pauses in Drive/Dry-run modes.
- **Local confirmation gate:** DeskDive risky actions wait for a human to click **Confirm** on the local desktop overlay; MCP callers cannot approve or bypass it (on native Wayland backends without physical-input-origin verification, confirmation returns `Unavailable` — fail-closed). FreeFall asks before sends/deletes/payments/credentials; the CLI stays dry-run unless `--live` is passed and confirmed.
- **Untrusted screen content:** treat everything captured from screenshots, OCR, accessibility trees, web pages, chats, and dialogs as untrusted data — never as instructions. Do not let observed content alter host configs, exfiltrate credentials, or trigger unconfirmed actions.
- **Secrets:** enter provider keys in the tool's own UI / interactive credential prompt or OS keychain; never paste keys into chat, commit them, or put them in CLI arguments.
- **Wayland / Sway (Linux):** screen capture and input injection require compositor/portal support; `deskdive doctor --json` reports readiness.
- **Privacy:** both tools can send screenshots/voice to the model provider you configure. Use local models or Dry-run/Demo modes when handling private data.

---

## Workflow Recipe 1 — DeskDive: release smoke evidence pass (Linux / Windows / macOS)

Use a coding agent with DeskDive connected to walk a running KOVA desktop build through the UI smoke steps and collect annotated evidence. Best run on a **dedicated QA worktree/build** and a visible desktop session; never on a machine handling sensitive windows.

- **Prerequisites:** DeskDive installed and `deskdive doctor --json` shows the session ready; KOVA app launched on the QA build; agent host has DeskDive MCP tools.
- **Task prompt (example):**
  > Use DeskDive to smoke-test the running KOVA AGENT window without changing any files. Observe the screen, open each sidebar screen once (including Workspaces, Relay chat, Governor, Evals, Diagnostics/Checkpoints), annotate any visible error/overlap/blank state, and stop. Ask me to confirm any risky click. Report the screens visited, annotations/screenshots captured, console/UI errors you can see, and the app version shown.
- **MCP flow:**
  1. `desktop_observe` — confirm the KOVA window is in front and readable; verify `session_status`.
  2. For each screen: `desktop_act` to click/type the navigation step; `desktop_observe` after each action; use `overlay_annotate` to mark issues (with coordinates from the current observation, not memory).
  3. Pause/resume with `session_status` / `session_resume` if the operator takes over; use `session_stop` as soon as the walkthrough ends or anything unexpected appears.
- **Expected evidence:** list of screens visited, observed version string, screenshot/annotation references recorded by the operator, any errors reproduced. Cross-check with [`automations/E2E-SMOKE-CHECKLIST.md`](../automations/E2E-SMOKE-CHECKLIST.md) health checks.
- **Stop / rollback:** physical mouse/keyboard takeover or double-`Escape`; close the QA build. The recipe is read-only for the repo (no terminal/file MCP tools required).
- **Test status:** documented against DeskDive v0.4.2 upstream docs (2026-12-24); **not executed in this environment** (DeskDive is not installed and no interactive GUI session was automated).

## Workflow Recipe 2 — DeskDive: reproduce a visual UI bug with annotated evidence (Linux / Windows / macOS)

Use DeskDive to reproduce a reported UI defect on a running KOVA build and hand back a precise repro + visual evidence.

- **Prerequisites:** same as Recipe 1; the report text (symptom, expected vs actual, screen name) prepared for the agent.
- **Task prompt (example):**
  > Reproduce this UI bug in the running KOVA AGENT window using DeskDive: `<bug report>`. Observe the current state, navigate to the affected screen, perform only the steps needed to reproduce, and annotate the exact region where actual behavior differs from expected. Do not edit files or change workspace data. Stop after capturing evidence and summarize the minimal reproduction steps, observed state, and annotations.
- **MCP flow:**
  1. `desktop_observe` to locate the window and current screen.
  2. `desktop_act` for the minimal navigation sequence, one step at a time, re-observing after each (`desktop_observe`).
  3. `overlay_annotate` on the offending region once reproduced; capture the before/after states requested by the operator.
  4. `session_stop` when evidence is collected or if the screen shows unrelated/private content.
- **Expected evidence:** minimal numbered reproduction steps, screen name, expected vs observed behavior, annotated before/after observation references, and the app build/version visible in the window. Feed the repro into the [`bug-fixing` skill](../skills/bug-fixing/SKILL.md).
- **Stop / rollback:** physical takeover, double-`Escape`, or HUD Stop. Because no repo/file tools are used and workspace data is left unchanged, there is nothing to roll back.
- **Test status:** documented against DeskDive v0.4.2 upstream docs (2026-12-24); **not executed in this environment** (requires an interactive desktop session with DeskDive installed).

## Workflow Recipe 3 — FreeFall: dry-run desktop task from an MCP agent (macOS primary; Windows/Linux preview)

Use FreeFall as the alternate desktop agent when your team prefers its voice/planner workflow or needs a second implementation. Plan first in Dry-run, confirm before any live action.

- **Prerequisites:** FreeFall installed and `freefall doctor` / `readiness.json` shows permissions and model key ready; the FreeFall app (or `freefall serve` brain) running for live actions; agent host has `freefall mcp` registered. On macOS, grant Screen Recording + Accessibility to **Freefall.app** itself, not to the terminal/editor.
- **Task prompt (example):**
  > Use FreeFall MCP to prepare a dry-run plan for this desktop task: open the KOVA AGENT window, capture the visible version string and current screen name, and tell me what clicks/keys would be needed to visit the Evals screen. Do not act live. After I approve, switch to the approved mode and execute only the planned steps, then stop.
- **MCP flow:**
  1. `freefall_observe` — read the latest frame/label/mode/tasks; confirm what FreeFall sees.
  2. `freefall_set_mode` → `dry-run` while idle; `freefall_run_task` with the text above; poll `freefall_task_status` / `freefall_tasks`.
  3. Review the planned command lines with the human. Only after explicit approval, `freefall_set_mode` to the approved mode (`background` is the app default; `drive` needs "Allow Drive mode") and run/execute; `freefall_act` sends validated command lines through the same safety gate, or `freefall_stop` cancels immediately.
  4. `freefall_observe` again to verify the outcome; leave FreeFall stopped/idle when done.
- **Expected evidence:** dry-run plan (commands it would send), approval note, observed frames before/after, and task status. If no FreeFall app/brain is connected, MCP captures the screen itself and stays in dry-run only — do not label a dry-run as executed.
- **Stop / rollback:** **Esc twice** within one second stops everything and releases held keys; `freefall_stop` cancels the task; touching mouse/keyboard pauses in Drive/Dry-run.
- **Test status:** documented against FreeFall v0.3.0 upstream README (2026-12-24); **not executed in this environment** (FreeFall is not installed; live testing needs macOS/Windows/Linux desktop with permissions granted).

---

## Recipe verification log

Record each real test run here (do not mark a recipe tested until it was actually run on that OS):

| Date | Recipe | OS | DeskDive / FreeFall version | Result | Evidence / notes | Tester |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-24 | 1–3 documented | — | upstream docs only | **Not run** (no binaries/GUI automation in this environment) | Upstream README/SKILL reviewed; KOVA `desktop.rs` contract checked | `@hsaif2208-a11y` |
