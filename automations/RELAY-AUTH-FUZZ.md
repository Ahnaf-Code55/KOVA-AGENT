# Relay Auth Brute-Force & Malformed Bearer Fuzz Test (Issue #145)

Owner: `@hsaif2208-a11y` · Test: [`relay-auth-fuzz-test.mjs`](relay-auth-fuzz-test.mjs) · Evidence: [`evidence/issue145-relay-auth-fuzz.json`](evidence/issue145-relay-auth-fuzz.json) (**22/22 PASS**, 2026-12-24)

## Question

Can the Shared Office relay be bypassed by brute-forcing or malforming the `Authorization:` header, and does a non-loopback bind without a vault `relay_token` fail closed?

## Answer

**Zero bypasses found. Non-loopback binds without `relay_token` fail closed.** Every malformed credential was rejected (401) or the request was rejected as malformed (400), the server stayed alive and correct-token requests kept working, and timing probes showed no hangs or crashes. Two hardening gaps found during the test were fixed:

1. **Duplicate `Authorization` headers silently overwrote each other** (last-wins), unlike duplicate `Host`/`Content-Length` which were already rejected. Duplicates now reject the whole request (400).
2. **`constant_time_eq` returned immediately on length mismatch** (the comparison itself never short-circuited on a matching prefix, but length was an early exit). It now always scans the longer input with the length difference folded into the accumulator.

## Live results (Windows 11, KOVA AGENT v0.8.12 debug build, WebView2 CDP + raw sockets)

### Non-loopback bind gate

| Attempt | Result |
| --- | --- |
| `relay_start({bindHost:"0.0.0.0"})` **without** `relay_token` | **Rejected**: `non-loopback relay bind requires secret 'relay_token' in vault (fail-closed)`; `relay_status.running = false` |
| `relay_start({bindHost:"192.168.1.50"})` **without** `relay_token` | **Rejected** (same error); not running |
| `relay_start({bindHost:"0.0.0.0"})` **with** `relay_token` | Started, `authEnabled:true`; unauthenticated GET → **401**, Bearer GET → **200** (then stopped) |

Loopback hosts (`127.0.0.1`, `localhost`, `::1`) are accepted by design; anything else (including `0.0.0.0`, LAN IPs, uppercase/trailing-dot variants, and shorthand forms such as `127.1`) is treated as non-loopback and requires the token — fail-closed on the safe side.

### Authorization fuzz matrix (GET `/rooms/<room>/messages?workspace=smoke-authfuzz-20261224`, token set)

| Case | Expected | Observed |
| --- | --- | --- |
| No header | 401 | 401 |
| `Authorization:` (empty) | 401 | 401 |
| `Authorization: Bearer` (no token) | 401 | 401 |
| `Authorization: Bearer ` (blank) | 401 | 401 |
| Bare token, no scheme | 401 | 401 |
| `Basic <correct>` (wrong scheme) | 401 | 401 |
| `Token <correct>` (wrong scheme) | 401 | 401 |
| `BEARER <correct>` (uppercase scheme) | 401 | 401 (only `Bearer`/`bearer` accepted) |
| Tab instead of space after scheme | 401 | 401 |
| Exact `Bearer <token>` | 200 | **200** |
| `bearer <token>` (lowercase scheme) | 200 | **200** |
| Wrong token | 401 | 401 |
| Prefix match (token minus last char) | 401 | 401 |
| Token + extra suffix char / word | 401 | 401 |
| Unicode token (`ééé`) | 401 | 401 |
| Emoji token (🔑🔑) | 401 | 401 |
| Homoglyph scheme (`Bеarer`, Cyrillic е) | 401 | 401 |
| Duplicate headers (wrong → correct) | 400 (after fix) | **400** |
| Duplicate headers (correct → wrong) | 400 (after fix) | **400** |
| 64 KB Authorization header | 400 | **400** (16 KiB header cap; request rejected by parser) |
| Invalid UTF-8 in header bytes | 400 | **400** |

After the fuzz: `/health` still 200, `relay_status.running=true`, authenticated POST → 202. No crashes, no hangs, no connection wedging.

### Timing probes (5 runs each, milliseconds)

| Probe | Avg | Max |
| --- | ---: | ---: |
| Wrong token | 81 ms | 81 ms |
| Prefix token (first 8 chars of real token) | 81 ms | 81 ms |
| Correct token | 81 ms | 83 ms |

Responses are dominated by loopback/accept overhead (~80 ms in this harness); no probe approached the 5 s request deadline.

## Code changes

- **`src-tauri/src/relay.rs`**
  - `read_request`: a second `Authorization` header now rejects the request (`return None` → HTTP 400), matching duplicate `Host`/`Content-Length` handling.
  - `constant_time_eq`: no length early-return; always scans `max(len(a), len(b))` and folds the length difference into the accumulator.
  - Unit tests: `bearer_fuzz_headers_never_match_unless_exact` (empty/no-scheme/wrong-scheme/tab/uppercase/prefix/suffix/unicode/emoji/homoglyph) and `relay_http_parser_rejects_duplicate_authorization_headers` (both orders rejected, single header still parses). Existing `relay_auth_helpers_fail_closed` and malformed-input/16 KiB-header parser tests still pass.
- **`automations/relay-auth-fuzz-test.mjs`** — live harness (CDP IPC + raw sockets): refuses if a `relay_token` already exists, generates a random token in memory (never written to evidence), fuzz cases with per-case status/timing, bind-gate checks with/without token, post-fuzz health/POST checks, and cleanup (relay stopped, token deleted).
- **`automations/evidence/issue145-relay-auth-fuzz.json`** — raw PASS evidence (exact bind-rejection error string captured, token value never recorded).
- **`automations/README.md`** — links this doc/test/evidence.

Already-correct behavior verified (unchanged): `is_loopback_host` exact-match list, non-loopback bind refusal in `relay_start`, auth check before room handling (only `/health` is unauthenticated, by design, and returns no message data), 16 KiB header cap, invalid-UTF-8 head rejection, and duplicate `Host`/`Content-Length` rejection.

## Residual notes (honest)

- `relay_status` after `relay_stop` still reports the last session's `authEnabled` value while `running:false` (cosmetic stale flag; nothing is listening).
- Bearer scheme acceptance is intentionally narrow: exactly `Bearer ` or `bearer `, followed by the exact token (surrounding whitespace on the header value/token is trimmed). `BEARER`, tab separators, and bare tokens fail closed.
- Timing in this harness is dominated by connection setup (~80 ms); the test asserts prompt completion/no hangs rather than claiming a statistical timing-oracle result. The comparison itself does not short-circuit on matching prefixes.
- `/health` remains reachable without a token by design (service name only, no room/message data).

## Reproduce

```bash
cargo test --manifest-path src-tauri/Cargo.toml relay
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings
# Live (Windows debug build + Vite dev server on 5173 + WebView2 CDP on 9222):
node automations/relay-auth-fuzz-test.mjs automations/evidence/issue145-relay-auth-fuzz.json
# summary: {"result":"PASS","bindWithoutTokenOk":true,"fuzzOk":true,"timingOk":true,...} 22/22 cases
```

Cleanup after the live run: relay stopped, test `relay_token` deleted (vault absent afterwards), test room rows removed from local `relay.db`, KOVA debug app + Vite dev server terminated, ports 5173/9222/48120 free.
