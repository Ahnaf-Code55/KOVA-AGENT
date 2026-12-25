# Troubleshooting — real bugs we actually hit

> Status: `@Ahnaf-Code55`'s section (Issue #119 owner slice) is filled in below.
> Teammate sections are tracked in PR #210 (`@hsaif2208-a11y`) and Issue #119.

## @Ahnaf-Code55 — Linux/WebKit, git checkpoints, Windows & `ox-ctx`

### 1. Linux Wayland/WebKit renders blank, white, or crashes on launch

- **Symptom / Error:** Desktop window opens blank, flickers, or logs `AcceleratedSurfaceDMABuf` / WebKitGTK DMA-BUF errors on Linux (especially Wayland / hybrid GPUs).
- **Cause:** WebKitGTK's DMA-BUF renderer conflicts with certain Linux GPU/Wayland compositor stacks.
- **Fix:** Launch with DMA-BUF disabled:
  ```bash
  WEBKIT_DISABLE_DMABUF_RENDERER=1 ./src-tauri/target/release/kova-agent
  ```
  (On dual-monitor setups, move the window to your primary display if GTK places it off-screen.)

### 2. `checkpoint_save` fails when `git stash create` returns non-zero or empty

- **Symptom / Error:** `git stash create failed: ...` or `checkpoint_save` fails inside a brand-new repo or dirty working tree with unresolved conflicts.
- **Cause:** `git stash create` requires at least one commit (`HEAD`) and clean merge state; it also writes empty stdout when the tracked working tree is completely clean (only falling back to `HEAD` on exit code 0).
- **Fix:** Ensure the repo has an initial commit and no merge conflicts before saving a checkpoint:
  ```bash
  git status -sb
  git log -n 1 --oneline
  ```
  If `checkpoint_restore` aborts on an untracked collision or file/dir mismatch, move or commit the untracked file manually — restore is intentionally fail-closed so it never wipes untracked work.

### 3. Windows shell / CRLF quirks break hook tests or script parsing

- **Symptom / Error:** Line-ending mismatches (`\r\n`) or POSIX `sh` path issues when running cross-platform scripts or parsing compiler output on Windows.
- **Cause:** Git `core.autocrlf=true` converts `\n` to `\r\n`, and Windows paths use backslashes plus verbatim `\\?\` prefixes from `fs::canonicalize`.
- **Fix:** Normalize line endings to LF in scripts/fixtures (`.gitattributes` or `git config core.autocrlf input`), and verify path normalization uses forward slashes (`/`) when matching import graphs or diagnostics.

### 4. `ox-ctx` MCP server not detected or stale binary after backend changes

- **Symptom / Error:** Coding agents don't see new `ox-ctx` tools (`ox_outline`, `ox_related_files`, `ox_discover_context`) or report stale responses after pulling `main`.
- **Cause:** The prebuilt `src-tauri/target/debug/ox-ctx` (or release binary) wasn't rebuilt after pulling Rust updates, or OpenCode/Claude config points at an old binary path.
- **Fix:** Rebuild and inspect live configuration with `--doctor`:
  ```bash
  cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
  ./src-tauri/target/debug/ox-ctx --doctor
  ```
  Restart your MCP host so it respawns the updated binary.

## @TRahman2414 — pending owner entries

Topics assigned in Issue #119: CSP / `Origin` 403 rejections, non-loopback `relay_token` errors, `npm audit` workspace checks.

## @rahat010122 — pending owner entries

Topics assigned in Issue #119: Vite dev preview vs real Tauri (`isTauri()`), mocked bridge debugging, favicon/localStorage gotchas.

## @hsaif2208-a11y — see PR #210

Saif's 7 real Windows/QA troubleshooting entries live in PR #210 (`docs/TROUBLESHOOTING.md`).
