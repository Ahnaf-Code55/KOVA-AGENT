# Webhook Trigger Pack

Templates for the local Rust webhook server (`src-tauri/src/webhooks.rs`, default `http://127.0.0.1:47821`).

## How the server actually behaves

| Aspect | Behavior |
| --- | --- |
| Bind | `127.0.0.1:<port>` (default `47821`; `port` must be ≥ 1024). |
| Health | `GET /health` → `200 {"ok":true,"backend":"rust"}` (no auth, still requires a valid `Host` header). |
| Trigger | `POST /hooks/<hook_id>` with header `x-md-webhook-secret: <secret>` and a JSON body ≤ 1 MB. |
| Hook ID | 1–128 chars, only `A-Z a-z 0-9 - _`. Invalid IDs → `400`. |
| Auth lookup | **Vault first:** secret named `webhook_<hook_id>` (recommended). **Fallback:** `config.json` → `webhookTriggers[]` entry with matching `id`, `enabled: true`, and non-empty `secret`. Unknown hook, disabled entry, empty secret, or missing/wrong header → `401 {"ok":false,"error":"unauthorized webhook"}`. |
| Accepted | `202 {"ok":true,"queued":true}`; the event is stored in the in-memory event list (last 100) and emitted as `webhook:inbound` with `{ id, hookId, receivedAt, payload }`. |
| Rejected | Invalid/non-JSON body is accepted as `{ "raw": "<body>" }`; wrong method/path → `404`; foreign `Host` (DNS rebinding) → `403`; > 1 MB → `413`; chunked transfer encoding unsupported → `400`. |
| Not built in | No signature/HMAC verification beyond the shared secret header, no retries, no persistence across app restarts, no public TLS. Keep it loopback-only. |
| Tauri IPC | `webhook_server_start({ port? })`, `webhook_server_stop()`, `webhook_server_status()`, `webhook_events_list()`. There is no dedicated webhook screen in `frontend-upgrade` yet. |

## Quick start

1. **Start the server** (app running): invoke `webhook_server_start` via the KOVA app IPC/devtools (or your automation bridge) and confirm `GET /health`:

   ```bash
   curl -s http://127.0.0.1:47821/health
   # {"ok":true,"backend":"rust"}
   ```

2. **Create one secret per hook in the vault** (recommended; never in `config.json`). Use the Vault screen or `secrets_set({ name: "webhook_build-failed", value: "<random-secret>" })`. Generate a random value, for example:

   ```bash
   openssl rand -hex 32
   ```

   Vault naming rule: `webhook_` + hook ID, e.g. hook `build-failed` → vault name `webhook_build-failed`.

   *Fallback only:* if you cannot use the vault, copy [`triggers.example.json`](triggers.example.json) into your local `config.json` `webhookTriggers` array, set a real random secret, and set `enabled: true`. The shipped example keeps entries disabled with empty secrets on purpose; it fails closed until you change both.

3. **Send a sample payload** (PowerShell or POSIX shell). The secret is read from an environment variable, never from a committed file:

   ```powershell
   # PowerShell (Windows)
   $env:KOVA_WEBHOOK_SECRET = "<random-secret>"
   .\send-webhook.ps1 -HookId build-failed -PayloadFile .\payloads\build-failed.json
   ```

   ```bash
   # POSIX shell (Linux/macOS/Git Bash)
   export KOVA_WEBHOOK_SECRET="<random-secret>"
   ./send-webhook.sh build-failed --payload ./payloads/build-failed.json
   ```

   Raw `curl` equivalent:

   ```bash
   curl -i -X POST http://127.0.0.1:47821/hooks/build-failed \
     -H "Content-Type: application/json" \
     -H "x-md-webhook-secret: $KOVA_WEBHOOK_SECRET" \
     --data-binary @payloads/build-failed.json
   ```

4. **Confirm receipt:** the HTTP response is `202 {"ok":true,"queued":true}`; call `webhook_events_list()` via IPC (newest first) or listen for the `webhook:inbound` event in the app. A wrong secret returns `401`, an unknown/disabled hook returns `401`, and a malformed hook ID returns `400`.

## Included triggers

| Trigger | Hook ID | Vault secret name | Sample payload | Suggested automation |
| --- | --- | --- | --- | --- |
| Build failed | `build-failed` | `webhook_build-failed` | [`payloads/build-failed.json`](payloads/build-failed.json) | Kick off `daily-repo-health` / inspect failing job, request agent bug-fix run. |
| Test regression | `test-regression` | `webhook_test-regression` | [`payloads/test-regression.json`](payloads/test-regression.json) | Open a bug-fix task with the failing command and trimmed output. |
| PR opened | `pull-request-opened` | `webhook_pull-request-opened` | [`payloads/pull-request-opened.json`](payloads/pull-request-opened.json) | Run the `pr-review` skill ([`skills/pr-review/SKILL.md`](../../skills/pr-review/SKILL.md)) and post findings. |
| Eval regression | `eval-regression` | `webhook_eval-regression` | [`payloads/eval-regression.json`](payloads/eval-regression.json) | Re-run `evals_run` / `run_evals.py self-check`, compare against baseline in `evals/baselines/`. |

Trigger metadata lives in [`triggers/<id>.json`](triggers/) and is documentation for wiring these hooks; the backend only needs the hook ID and secret. Payloads are examples with sample values — replace fields with real data from your CI/agent host.

## Script reference

`send-webhook.ps1`

```powershell
.\send-webhook.ps1 -HookId <id> [-PayloadFile <path>] [-Body '<json>'] [-BaseUrl http://127.0.0.1:47821] [-Secret <override>]
```

`send-webhook.sh`

```bash
./send-webhook.sh <hook-id> [--payload <path>] [--body '<json>'] [--url http://127.0.0.1:47821]
```

Both scripts read `KOVA_WEBHOOK_SECRET` by default, validate the hook ID client-side, send `Content-Type: application/json`, print the HTTP status/body, and exit non-zero on network/HTTP failure. They do not print the secret.

## Verification status

- Server contract above is taken from `src-tauri/src/webhooks.rs` and its unit tests (`constant_time_eq_works`, `host_header_blocks_dns_rebinding`) at commit `a80617d`.
- The send scripts were syntax-checked and exercised against a local mock listener on 2026-12-24 (header + body delivery). They were **not** tested against a live KOVA Tauri process in this environment because the desktop app was not running; use the smoke checklist during release verification.
