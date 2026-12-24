# KOVA AGENT — End-to-End Smoke Checklist

Run after major releases and before tagging a release (also referenced by [`skills/release-notes/SKILL.md`](../skills/release-notes/SKILL.md)). Record the date, commit, OS, and exact output/failure for every item.

Owner: `@hsaif2208-a11y` (Automations lane). Backend contract source: `docs/BACKEND-API.md` at commit `a80617d` (v0.8.11).

## 0. Preconditions

- [ ] Working tree on the release commit; note `git rev-parse --short HEAD` and shown app version (`app_info().version` / window).
- [ ] Dependencies installed: `npm --prefix frontend-upgrade ci` if you need to build/test the UI.
- [ ] Rust checks run on the release commit (Linux CI covers these; Windows notes: icons are tracked since v0.8.12 / PR #53, and a debug desktop binary loads the Vite `devUrl` on `127.0.0.1:5173` — see Known gaps and the live driver below):
  ```bash
  cargo test --manifest-path src-tauri/Cargo.toml
  cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings
  cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
  ```
- [ ] KOVA desktop app is running for the HTTP checks below, with **Event stream**, **Relay**, and **Webhook server** started:
  - Event stream: `event_stream_start` (also started when the Live Dashboard opens).
  - Relay: `relay_start` (Relay chat screen → Start).
  - Webhook server: open **Webhook server** in the KOVA frontend and click **Start server** (or invoke `webhook_server_start` via Tauri IPC/devtools).
- [ ] Quick automated probe: `node automations/smoke-check.mjs` (add `--strict` if SKIPs must fail). It checks `ox-ctx --doctor` plus SSE/relay/webhook health and the SSE events endpoint. It does **not** start services or test checkpoints.

Windows note: use `curl.exe` (not the `curl` alias for `Invoke-WebRequest`), or run the PowerShell equivalents.

## 1. `ox-ctx` MCP binary

```bash
./src-tauri/target/debug/ox-ctx --doctor
```

- [ ] Output starts with `ox-ctx v<version> doctor` and lists `host claude`, `host cursor`, `host gemini`, `host codex` plus a `cache` line (`N file(s), N bytes`). Hosts may be `not found` / `present (ox-ctx not configured)`; at least the cache line prints.
- [ ] MCP handshake + tools (newline-delimited JSON-RPC over stdio):

  ```bash
  printf '%s\n' \
    '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}' \
    '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
    '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"ox_repo_map","arguments":{"repoCwd":"'"$PWD"'","maxBytes":12288}}}' \
    | ./src-tauri/target/debug/ox-ctx
  ```
  PowerShell equivalent: pipe those three JSON strings via a here-string (`@' ... '@ | .\src-tauri\target\debug\ox-ctx.exe`).
- [ ] Response 1 has `serverInfo.name = "ox-ctx"`; response 2 lists **8** tools (`ox_repo_map`, `ox_trim_output`, `ox_read_slice`, `ox_symbol_search`, `ox_lease_check`, `ox_budget_status`, `ox_reflect`, `ox_reflections`); response 3 returns `isError: false` with `filesScanned`, `bytes`, `truncated`, `map`.
- [ ] Optional host install check: `./src-tauri/target/debug/ox-ctx --install <claude|codex|cursor|gemini|opencode>` (creates an `.ox-bak` backup and preserves existing servers) and confirm `--doctor` reports that host as `installed`. OpenCode uses `~/.config/opencode/opencode.json` and its `mcp.ox-ctx` local entry is checked by `--doctor`.

## 2. SSE event stream (`127.0.0.1:48125`)

- [ ] Health:
  ```bash
  curl.exe -s http://127.0.0.1:48125/health
  # {"ok":true,"running":true,"port":48125,"subscribers":0,"buffered":0}  (subscriber/buffer counts vary)
  ```
- [ ] Stream with an allowlisted origin (header is optional; when present it must be allowlisted):
  ```bash
  curl.exe -N --max-time 5 -H "Origin: http://127.0.0.1:5173" http://127.0.0.1:48125/events
  ```
  Expect `HTTP/1.1 200 OK`, `Content-Type: text/event-stream`, `Access-Control-Allow-Origin: http://127.0.0.1:5173`, `Vary: Origin`, replayed events (`id:`, `event:`, `data:`) and/or `: ping` keepalive within 15s.
- [ ] Disallowed origin is rejected:
  ```bash
  curl.exe -s -o NUL -w "%{http_code}\n" -H "Origin: http://evil.example" http://127.0.0.1:48125/events
  # 403
  ```
- [ ] Trigger one action that emits an event (for example claim/release a lease, or open Live Dashboard) and confirm the event appears with `{ id, kind, actor, ts, payload }` in `event_stream_recent` / the stream. Known kinds: `task_started`, `task_finished`, `lease_claimed`, `lease_released`, `verify_finished`, `handoff_write`, `usage_ingested`, `breaker_tripped`, `breaker_recovered`.

## 3. Shared Office relay (`127.0.0.1:48120`)

- [ ] Health:
  ```bash
  curl.exe -s http://127.0.0.1:48120/health
  # {"ok":true,"service":"kova-agent-relay-rust"}
  ```
- [ ] Workspace-scoped send + history isolation:
  ```bash
  curl.exe -s -X POST "http://127.0.0.1:48120/rooms/smoke-room/messages?workspace=qa" \
    -H "Content-Type: application/json" -d "{\"sender\":\"smoke\",\"body\":\"ping\"}"
  # 202 {"ok":true,"message":{"id":...,"workspaceId":"qa","roomId":"smoke-room",...}}

  curl.exe -s "http://127.0.0.1:48120/rooms/smoke-room/messages?workspace=qa"
  # 200 {"ok":true,"roomId":"smoke-room","messages":[...]} contains the ping

  curl.exe -s "http://127.0.0.1:48120/rooms/smoke-room/messages?workspace=personal"
  # 200 with "messages":[] (no leak from workspace qa)
  ```
- [ ] HTTP API history persisted across app restart (SQLite `relay.db`): restart the app, start relay, repeat the `GET` for `workspace=qa` — the message is still present.
- [ ] If vault secret `relay_token` is set: non-health relay requests require `Authorization: Bearer <token>` (`401` without it), and non-loopback binds fail closed unless `relay_token` exists. With no `relay_token`, the default loopback bind works unauthenticated. Never print the token.

## 4. Webhook server (`127.0.0.1:47821`)

Open the **Webhook server** screen and click **Start server** (default port 47821), or call `webhook_server_start({ port: 47821 })` via IPC. Pick a test hook such as `smoke-test` and save Vault secret `webhook_smoke-test` in the screen's **Hook secrets** form (or Vault screen / `secrets_set`). Accepted events and payloads appear in the screen's **Inbound events** panel.

- [ ] Health: `curl.exe -s http://127.0.0.1:47821/health` → `{"ok":true,"backend":"rust"}`.
- [ ] Missing/wrong secret fails closed:
  ```bash
  curl.exe -s -o NUL -w "%{http_code}\n" -X POST http://127.0.0.1:47821/hooks/smoke-test \
    -H "Content-Type: application/json" -H "x-md-webhook-secret: wrong" -d "{}"
  # 401
  ```
- [ ] Correct secret accepts and queues:
  ```bash
  curl.exe -s -w "\n%{http_code}\n" -X POST http://127.0.0.1:47821/hooks/smoke-test \
    -H "Content-Type: application/json" -H "x-md-webhook-secret: $env:KOVA_WEBHOOK_SECRET" \
    -d "{\"event\":\"smoke\",\"ok\":true}"
  # {"ok":true,"queued":true}
  # 202
  ```
  Or use `automations/webhooks/send-webhook.ps1` / `send-webhook.sh` with `KOVA_WEBHOOK_SECRET` set.
- [ ] `webhook_events_list()` returns the newest event first with `{ id, hookId:"smoke-test", receivedAt, payload }`, and `webhook:inbound` is emitted. (`webhook_server_stop()` afterwards if you started it only for the test.)

## 5. Checkpoints & instant rollback

Automated unit coverage (9 tests in `checkpoint.rs`, including save/list/restore round-trip, untracked-file collision abort, file/dir conflicts, index reset, subdirectory repo, stash-create failure):

```bash
cargo test --manifest-path src-tauri/Cargo.toml checkpoint
```

- [ ] All checkpoint tests pass.
- [ ] Manual round-trip in a **scratch** git repo (never the real KOVA worktree). Use the Checkpoints screen or IPC (`checkpoint_save({ label, repoCwd })`, `checkpoint_list({ repoCwd })`, `checkpoint_restore({ id, repoCwd })`):

  ```bash
  # Prepare a scratch repo
  git init /tmp/kova-cp-smoke && cd /tmp/kova-cp-smoke
  git config user.email smoke@example.com && git config user.name smoke
  printf 'one\n' > tracked.txt && printf 'untracked\n' > untracked.txt && git add tracked.txt && git commit -m init
  printf 'two\n' > tracked.txt   # change to save in checkpoint
  ```
  Steps:
  1. Save checkpoint with label `smoke` and copy its `id`.
  2. Change `tracked.txt` again (`three`) and edit `untracked.txt` (`keep me`).
  3. Call `checkpoint_restore({ id, repoCwd })`.
  4. Verify `tracked.txt` is back to `two`; `untracked.txt` still exists (and with its post-save content — the checkpoint only captures tracked changes); `git log --oneline` still shows only `init` (no new commits).
  5. `git for-each-ref refs/kova-checkpoints` lists the checkpoint ref; metadata lives in `.git/kova-checkpoints/<id>.json`.
  6. Negative case: create an untracked file at a path present in the snapshot (or a dir/file collision), attempt restore → it must abort with an error and leave files untouched.

## 6. Evals & context baseline

- [ ] Coding-task suite self-check: `python evals/run_evals.py self-check` → `6/6 task(s) valid`.
- [ ] In the Evals screen (or IPC), run `evals_run({ label: "smoke-<version>" })` and `evals_benchmark_context({})`; confirm cases `repo_map`, `trim_output`, `symbol_search` appear and history shows the run.
- [ ] Compare recorded numbers with [`evals/baselines/context-baseline.md`](../evals/baselines/context-baseline.md); large regressions or `secondCallWasCached: false` on a warm cache should be investigated (cache dir: `~/.cache/kova-agent/ox-ctx/` on Linux; `%LOCALAPPDATA%`/equivalent cache dir on Windows).

## 7. Sign-off

| Field | Value |
| --- | --- |
| Date | `<YYYY-MM-DD>` |
| Commit / tag | `<sha>` / `v0.8.x` |
| OS / arch | `<Windows 11 x64 / Ubuntu 24.04 / macOS 14 …>` |
| App build | `<debug/release, packaged?>` |
| Tester | `@<github>` |
| `smoke-check.mjs` | `<N pass, N fail, N skip>` |
| Result | `PASS / FAIL — list failed items` |
| Notes / follow-ups | `<links>` |

### Recorded execution - 2026-12-24 (v0.8.12, includes Issue #68 follow-up)

Full raw evidence: [`automations/evidence/e2e-smoke-2026-12-24-issue68.json`](evidence/e2e-smoke-2026-12-24-issue68.json) (Issue #68 live run; supersedes the earlier [`e2e-smoke-2026-12-24.json`](evidence/e2e-smoke-2026-12-24.json) by adding rebuilt `ox-ctx` + relay auth + restart persistence). Drivers: [`automations/e2e-cdp-driver.mjs`](e2e-cdp-driver.mjs) and [`automations/e2e-relay-auth-restart.mjs`](e2e-relay-auth-restart.mjs). Run against the current debug `kova-agent.exe` (`app_info`: `KOVA AGENT 0.8.12`, `rust-tauri-v2`, `windows`/`x86_64`) with the Vite dev page on `127.0.0.1:5173`, driven over WebView2 CDP. `ox-ctx` was rebuilt before this run (`ox-ctx v0.8.12 doctor`).

| Field | Value |
| --- | --- |
| Date | 2026-12-24 (UTC+06) |
| Commit / tag | base `00467fd` (v0.8.12) + this smoke PR; local debug build |
| OS / arch | Windows 11 Home 10.0.26300 x64 |
| App build | debug `kova-agent.exe` + `frontend-upgrade` Vite dev server; local-only GNU build workaround (`crate-type = ["rlib"]`, restored; no repo change) |
| Tester | `@hsaif2208-a11y` |
| `smoke-check.mjs` | **6 pass, 0 fail, 0 skip** (exit 0) |
| Result | **PASS** - all checklist areas including relay `relay_token` auth and SQLite restart persistence; live untracked-collision negative case not repeated (covered by Rust unit tests); packaged release installer not tested (debug build used) |
| Cleanup | test vault secrets deleted (`webhook_smoke-e2e-20261224`, `relay_token`); webhook stopped `true`; relay stopped `true`; SSE stopped `true`; lease released; relay test rows cleaned from local `relay.db` |

| Area | Observed result |
| --- | --- |
| **ox-ctx** | Rebuilt before run: `ox-ctx v0.8.12 doctor` (cache 2 files, 99,541 bytes); `smoke-check.mjs` → `PASS ox-ctx --doctor — ox-ctx v0.8.12 doctor`. |
| **SSE (`48125`)** | `event_stream_start({port:48125})` → running, URL `http://127.0.0.1:48125/events`; `/health` 200 `{ok:true,running:true,port:48125}`; `/events` 200 `text/event-stream`, reflected `Access-Control-Allow-Origin: http://127.0.0.1:5173`, `Vary: Origin`; unlisted Origin → **403**; real IPC lease actions streamed `lease_claimed` + `lease_released` frames; `event_stream_recent` shows kinds in newest-first order; status after: `subscribers:1, buffered:3`. |
| **Relay (`48120`) — health/isolation** | `relay_start({port:48120})` → running `127.0.0.1`, `authEnabled:false`; `/health` 200 `{ok:true,service:"kova-agent-relay-rust"}`; `POST /rooms/smoke-e2e-20261224/messages?workspace=qa` → **202**, body marker matched; `GET` same room/workspace contains marker; `GET ?workspace=personal` does **not** contain marker (isolation); IPC `relay_list_rooms` / `relay_list_messages` include room + marker. |
| **Relay (`48120`) — `relay_token` auth (Issue #68)** | Test secret `relay_token` set in vault (none existed before); `relay_start` → `running:true, authEnabled:true`; `/health` 200 without auth; unauthenticated `GET`/`POST` → **401** `{"ok":false,"error":"unauthorized"}`; authenticated `GET` with `Authorization: Bearer <token>` → **200**; authenticated `POST` → **202** `{ok:true,...}`; authenticated `GET` + IPC `relay_list_messages` contain marker; token never returned by `relay_status`. |
| **Relay SQLite restart persistence (Issue #68)** | Killed app process and relaunched a fresh `kova-agent.exe`; vault still had `relay_token`; `relay_start` → `authEnabled:true`; unauthenticated GET **401**, authenticated GET **200** with **1 persisted message** (workspace `smoke-auth-20261224`, room `relay-persist-20261224`, body marker matched), IPC list also contains it; `relay.db` exists (20,480 bytes at verification). Cleanup: relay stopped, `relay_token` deleted, absent from vault; test rows cleaned from local `relay.db`. |
| **Webhook (`47821`)** | Test vault secret `webhook_smoke-e2e-20261224` set (`present:true`); `webhook_server_start({port:47821})` running; `/health` 200 `{ok:true,backend:"rust"}`; wrong secret → **401** `unauthorized webhook`; correct secret → **202** `{ok:true,queued:true}`; `webhook_events_list()` newest event matched hook ID + payload marker; secret deleted and server stopped after. |
| **Checkpoint** | Scratch git repo: `checkpoint_save` → `cp-1798058286242-1` (`smoke-e2e`); edit tracked `three` + untracked `keep me`; `checkpoint_restore` returned id; `tracked.txt` restored to `two\n`; `untracked.txt` preserved; `git log --oneline` still **1 commit** (history unpolluted); `refs/kova-checkpoints` contains id; `checkpoint_list` includes id. Collision negative case covered by Rust unit tests, not repeated live. |
| **Evals (live IPC)** | `evals_benchmark_context`: 148 files, 11,861 bytes, first **113 ms**, cached **130 ms**, `secondCallWasCached:true`, trim saved **90.53607%**; `evals_run({label:"smoke-e2e-20261224"})`: **3/3 passed (100%)**, run duration 228 ms (`repo_map`, `trim_output`, `symbol_search` all ok). |

#### Reproduce the live run (Windows debug build)

1. Rebuild `ox-ctx` first: `cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx` (then `./src-tauri/target/debug/ox-ctx --doctor` should report the current version).
2. Start the frontend dev server (debug binary loads `devUrl` `http://127.0.0.1:5173`): `npm --prefix frontend-upgrade run dev`.
3. Launch `src-tauri/target/debug/kova-agent.exe` with WebView2 remote debugging enabled:
   `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222 --remote-allow-origins=*"`, `WEBVIEW2_USER_DATA_FOLDER=<temp folder>`.
4. From the repo root run `node automations/e2e-cdp-driver.mjs automations/evidence/e2e-smoke-<date>.json` for SSE/relay/webhook/checkpoint/evals + smoke-check.
5. Relay auth + restart persistence (Issue #68): with the app running, set `KOVA_RELAY_TOKEN=<random secret>` and run `node automations/e2e-relay-auth-restart.mjs setup --state <state.json> --report <relay-report.json>`, then kill and relaunch `kova-agent.exe`, then run `node automations/e2e-relay-auth-restart.mjs verify --state <state.json> --report <relay-report.json>`. The script refuses to overwrite an existing `relay_token`, never writes the token to evidence, deletes it afterwards, and expects the persisted room message after restart. Clean the test rows from local `relay.db` separately if desired.

## Known gaps observed while writing this checklist (v0.8.11, updated 2026-12-24)

- ~~`src-tauri/icons/icon.ico` is not tracked~~ **Resolved by PR #53 (v0.8.12):** the desktop icon set (`icon.ico`, `icon.icns`, 32/128/256 PNGs) is now tracked and `tauri.conf.json` bundles it. Remaining Windows-GNU build caveat: linking the `cdylib` with MinGW ld can fail with `export ordinal too large`; the local smoke build used a temporary `crate-type = ["rlib"]` (reverted, not committed). Also stop running `ox-ctx.exe` MCP servers in `target/debug` before rebuilding — they lock `WebView2Loader.dll` that `tauri-build` copies. A debug desktop binary expects the Vite dev server on `127.0.0.1:5173` (used by the recorded run above).
- The legacy Capabilities toggle / `src/shared/mcpCatalog.ts` no longer exists after the Electron cleanup; `docs/DESKTOP-CONTROL.md` was updated to describe the actual `desktop_control_status` IPC and host MCP registration.
- ~~`ox-ctx --doctor` checks only Claude, Cursor, Gemini, and Codex configs; it does not detect OpenCode MCP registration.~~ **Resolved (issue #57):** `ox-ctx --install opencode` and `--doctor` now handle `~/.config/opencode/opencode.json` (`mcp.ox-ctx`), with `.ox-bak` backups and unit coverage.
- The **Webhook server** screen in `frontend-upgrade` now covers start/stop, hook secrets, and inbound event/payload inspection; the live HTTP checks in section 4 still require a running Tauri app (the renderer cannot probe `127.0.0.1:47821` directly under the CSP).
- The routine scheduler emits a global `routine:tick` every 60s when any routine is enabled; it does not execute `steps` itself.
