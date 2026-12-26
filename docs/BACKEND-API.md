# KOVA AGENT Backend API (`src-tauri/`)

Frontend owner: **Turjo (`TRahman2414`)** (`src/renderer/**`)  
Backend owner: **`src-tauri/**`** (Rust / Tauri v2)

All commands are invoked via `window.__TAURI_INTERNALS__.invoke(cmd, args)` (or `window.cth.*`).

## 1. Context Engine (`src-tauri/src/context.rs` + `ox-ctx` MCP binary) — Token Savings
Standalone MCP `stdio` server binary: `cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx`
- One-click setup: `ox-ctx --install claude | codex | cursor | gemini | opencode` (creates `.ox-bak` backup, preserves existing servers)
- Print snippets: `ox-ctx --print-config`
- `ox_repo_map({ repoCwd?, maxBytes? })` → `{ filesScanned, bytes, truncated, map }`  
  Deterministic, byte-stable repo map (files + top-level symbols) sorted for prompt caching.
- `ox_trim_output({ raw, maxLines? })` → `{ originalBytes, trimmedBytes, savedPct, output }`  
  Strips ANSI codes, collapses repeated lines, prioritizes errors/warnings.
- `ox_read_slice({ path, startLine, endLine, repoCwd? })` → `{ path, startLine, endLine, totalLines, content }`  
  Line-numbered file slice reader (blocks `..`, absolute escapes, and symlink escapes outside `repoCwd`; caps at 400 lines / 64 KB).
- `ox_symbol_search({ query, repoCwd? })` → `[{ file, line, signature }]` *(persistent disk index cache)*  
- `ox_lease_check({ patterns })` → `{ ok, conflicts }` *(MCP `ox-ctx` tool)*
- `ox_budget_status()` → `{ maxTurns, maxMinutes, maxCostUsd }` *(MCP `ox-ctx` tool; CLI also supports `ox-ctx --doctor` & `ox-ctx --clear-cache`)*  
- `ox_reflect({ taskId, agentId, domain?, outcome?, lesson })` → `ReflectionEntry` *(MCP `ox-ctx` tool)*  
- `ox_reflections({ query?, domain?, limit? })` → `ReflectionEntry[]` *(MCP `ox-ctx` tool)*  
- `ox_cache_stats()` → `{ cacheDir, files, bytes }`  
- `ox_cache_clear()` → `{ cacheDir, files, bytes }`  
  Bounded symbol search (max 30 results).

## 2. Agent Harness Engine (`src-tauri/src/harness.rs`)
- `harness_trusted_repos_list()` / `harness_trusted_repo_add({ path })` / `harness_trusted_repo_remove({ path })`  
  Explicit allowlist (`~/.config/kova-agent/trusted-repos.json`) required before `harness_verify` runs `npm`/`cargo`.
- `harness_verify({ repoCwd })` → `{ ok, cwd, checks: [{ name, ok, durationMs, summary, errors }] }` (60s timeout, 256 KB stream cap)
- `harness_worktree_list({ repoCwd? })` → `[{ taskId, path, branch }]`
- `harness_worktree_create({ taskId, repoCwd? })` → `{ taskId, path, branch }` (requires canonicalized `repoCwd` in `trusted-repos.json`; rejects `.ox-worktrees` symlinks or escapes)
- `harness_worktree_remove({ taskId, repoCwd?, force? })` → `boolean` (requires trusted canonicalized `repoCwd`; rejects symlinked `.ox-worktrees` or worktree entries; defaults to **`force: false`** and fails with `worktree '<taskId>' has uncommitted changes or ignored files; pass force: true to discard them` on tracked, untracked or ignored files — pass `force: true` only after explicit user confirmation)
- `harness_check_loop({ history: string[] })` → `{ thrashing, pattern, advice }`
- `harness_lease_list()` → `[{ taskId, agentId, patterns, claimedAt }]`
- `harness_lease_check({ patterns })` → `[{ requestedPattern, heldByAgent, heldByTask, heldPattern }]`
- `harness_lease_claim({ taskId, agentId, patterns })` → `FileLease[]` (rejects overlaps)
- `harness_lease_release({ taskId })` → `FileLease[]`
- `harness_budget_read()` / `harness_budget_write({ payload })` → `{ maxTurns, maxMinutes, maxCostUsd }`
- `harness_handoff_write({ taskId, fromAgent, toAgent, goal, filesChanged, verifyStatus, openRisks?, nextStep })` → `HandoffPacket`  
  Structured agent-to-agent handoffs persisted to `hive/handoffs.json` (last 100, logs to `audit.jsonl`).
- `harness_handoff_list({ taskId? })` → `HandoffPacket[]` (newest first)
- Background event emitted every 60s when routines are enabled: `routine:tick`

## 3. Webhook Server (`src-tauri/src/webhooks.rs`)
- `webhook_server_status()` → `{ running, port, url, eventCount }`
- `webhook_server_start({ port? })` → `WebhookServerStatus` (binds `127.0.0.1:47821`)
- `webhook_server_stop()` → `WebhookServerStatus`
- `webhook_events_list()` → `[{ id, hookId, receivedAt, payload }]`
- Inbound HTTP: `GET /health`, `POST /hooks/<id>` (verifies `x-md-webhook-secret` in constant time)
- Event emitted on receipt: `webhook:inbound`
- Frontend: **Webhook server** (`frontend-upgrade/src/screens/WebhookServer.tsx`) starts/stops the listener, saves `webhook_<hookId>` secrets through `secrets_set`, lists recent events, and subscribes to `webhook:inbound` for live updates.

## 4. Write-Only Secret Vault (`src-tauri/src/secrets.rs`)
- `secrets_list()` → `[{ name, present, updatedAt }]` (never returns secret values)
- `secrets_set({ name, value })` → `{ name, present, updatedAt }` (`0o600` file perms)
- `secrets_delete({ name })` → `boolean`

## 5. Desktop Control (`src-tauri/src/desktop.rs`)
- `desktop_control_status({ id: "deskdive" | "freefall" })` → `{ id, installed, path, doctorOk, doctorSummary, installHint }`

## 6. Workspaces — Company vs Personal Isolation (`src-tauri/src/workspaces.rs`)
- `workspace_list()` → `{ activeId, active, workspaces: [{ id, name, kind: "company" | "personal", hiveDir, createdAt }] }`
- `workspace_switch({ id })` → `WorkspaceSnapshot`
- `workspace_create({ id, name, kind })` → `WorkspaceSnapshot` (creates isolated `~/.kova-agent/workspaces/<id>/hive`)

## 7. People, Messaging & Meeting Room (`src-tauri/src/comms.rs`, SQLite WAL)
All queries are strictly scoped by `workspaceId` so **Company** and **Personal** data never mix.
- `people_list({ workspaceId })` → `[{ workspaceId, id, name, role, email, channel, updatedAt }]`
- `people_upsert({ workspaceId, id, name, role?, email?, channel? })` → `PersonRecord`
- `messages_list({ workspaceId, personId, limit? })` → `[{ id, workspaceId, personId, channel, direction, body, deliveryStatus, createdAt }]`
- `messages_send({ workspaceId, personId, channel?, body, subject? })` → `MessageRecord`  
  - `channel: "email"` sends **real email** when `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` (optional `SMTP_PORT`, `SMTP_FROM`) are set in the Secret Vault (passed via stdin JSON, never argv/env). Otherwise stays honestly marked `deliveryStatus: "queued"`.
  - Other external channels stay `"queued"` until wired.
- `smtp_status()` → `{ configured, hostPresent, userPresent, passPresent, fromAddrPresent }` (never returns credentials)
- `meetings_list({ workspaceId })` → `[{ id, workspaceId, title, status, participants, notes, createdAt }]`
- `meetings_create({ workspaceId, title, participants? })` → `MeetingRecord`
- `meetings_add_note({ workspaceId, meetingId, note })` → `boolean`

### Shared groups (Issue #161) — contract for the frontend
A group is a named roster bound to **one existing relay room**: `name` + `roomId` + typed members, persisted per workspace in `comms.db` (`groups` table).
- `groups_list({ workspaceId })` → `[{ workspaceId, id, name, roomId, members: [{ kind, id }], createdAt, updatedAt }]` (newest first, max 200)
- `groups_create({ workspaceId, name, roomId, members })` → `GroupRecord` (`id` is generated as `grp-<ts>-<seq>`)
- `groups_update({ workspaceId, id, name?, roomId?, members? })` → `GroupRecord` — omitted fields keep their current value; unknown `id` in that workspace → `group not found: <id>`

Validation (all errors are explicit strings, never silent drops):
- `roomId` must already exist in the **same workspace**, else `room not found in workspace: <id>`; malformed ids → `invalid room_id: <id>`.
- Members are typed `kind: "person" | "agent"` and must exist **in the same workspace** (people checked against `people`, agents against `ai_team_agents`), else `unknown person member: <id>` / `unknown agent member: <id>` — this is what makes a member from the other workspace fail instead of leaking in.
- Also rejected: `duplicate member: person/<id>`, `unsupported member kind: <kind>`, `invalid member id: <id>`, `at most 64 members per group`, `group name must be 1-120 chars`.

**Semantics: membership is informational, not access control.** It exists so the Groups screen can stop storing rosters on the local device. Rooms stay workspace-visible exactly as before — being listed (or not) does not currently gate who can read or post in a room. Agents "join" simply by being listed as an `agent` member of the group whose `roomId` they answer in, and respond through the normal relay path (`relay_send_message` in that room); there is no separate join handshake. Enabling enforcement (only listed members may post/read) is deliberately deferred until the frontend integrates this contract and the team agrees to flip it on.

## 8. Eval & Benchmark Runner (`src-tauri/src/evals.rs`)
- `evals_run({ repoCwd?, label? })` → `{ id, label, passed, total, passRatePct, durationMs, repoMapBytes, trimSavedPct, cases }`  
  Runs built-in context/token-savings benchmarks (`repo_map`, `trim_output`, `symbol_search`) and persists up to 50 runs to `hive/eval-history.json`.
- `evals_history()` → `EvalRun[]` (newest first)
- `evals_compare({ baseId, candidateId })` → `{ passRateDeltaPct, durationDeltaMs, repoMapBytesDelta, trimSavedDeltaPct }`
- `evals_benchmark_context({ repoCwd? })` → `{ repoCwd, filesScanned, repoMapBytes, firstCallMs, cachedCallMs, secondCallWasCached, trimSavedPct }`

## 9. Structured Audit Trail (`src-tauri/src/audit.rs`)
Append-only JSONL log at `~/.local/share/kova-agent/audit.jsonl` (`0o600` perms).
- `audit_append({ category, action, actor?, detail? })` → `AuditEntry`
- `audit_list({ limit?, category? })` → `AuditEntry[]` (newest first, max 500)
- `audit_stats()` → `{ totalEvents, earliestMs, latestMs, byCategory }`
- `audit_export()` → raw JSONL string (last 5 MB)

## 10. Live Cost & Token Tracker (`src-tauri/src/usage.rs`, SQLite WAL)
Workspace-isolated usage database at `~/.local/share/kova-agent/usage.db`.
- `usage_record({ workspaceId, agentId, model, taskId?, inputTokens, outputTokens, cacheReadTokens?, costUsd? })` → `UsageRecord`
- `usage_list({ workspaceId, limit? })` → `UsageRecord[]` (newest first, max 500)
- `usage_summary({ workspaceId, sinceMs? })` → `{ turns, inputTokens, outputTokens, cacheReadTokens, totalTokens, cacheHitPct, totalCostUsd, byAgent, byModel }`
- `usage_ingest_jsonl({ workspaceId, agentId, path, modelHint? })` → `{ path, scannedLines, inserted, skippedDuplicates, totalTokensAdded }` (parses Claude/OpenAI JSONL logs with `INSERT OR IGNORE` deduplication, emits `usage_ingested` SSE event; only allowlisted token/model/cost/timestamp metadata is stored, prompt and credential fields are discarded, secret-like model/task labels are redacted, and reads are bounded to 16 MB file / 5,000 lines / 512 KB per line with deterministic IDs derived from extracted metadata only)

## 11. Native Rust Relay Service (`src-tauri/src/relay.rs`)
Workspace-isolated local Shared Office room relay (`127.0.0.1:48120`, emits `relay:message` and scoped `relay:message:<workspaceId>` events). Rooms and messages are persisted in SQLite (`<data-local-dir>/kova-agent/relay.db`) so history survives app restarts; workspace/room isolation and the per-room (200 message) and global (64 room) caps apply to the persisted store.
- `relay_status()` → `{ running, host, port, url, authEnabled, rooms, totalMessages }`
- `relay_start({ port?, bindHost? })` → `RelayStatus` (defaults to `127.0.0.1`; non-loopback binds fail closed unless vault secret `relay_token` is set, requiring `Authorization: Bearer <token>`)
- `relay_stop()` → `RelayStatus`
- `relay_list_rooms({ workspaceId })` → `string[]` (sorted room IDs persisted in that workspace, including empty rooms; relay rooms and messages live in SQLite and survive app restarts)
- `relay_create_room({ workspaceId, roomId })` → `string` (persists an empty room without a message; validates both IDs and enforces the global `MAX_ROOMS` limit)
- `relay_list_messages({ workspaceId, roomId, limit? })` → `RelayMessage[]` (validates `workspaceId` and `roomId`; returns up to `limit.clamp(1, 200)` most recent messages in chronological order)
- `relay_send_message({ workspaceId, roomId, sender, body })` → `RelayMessage` (validates `workspaceId` and `roomId`, trims and rejects empty body, truncates `sender` to 64 chars and `body` to 8192 chars, caps at `MAX_ROOMS` 64 total rooms and `MAX_MESSAGES_PER_ROOM` 200 per room; emits scoped event `relay:message:<workspaceId>` plus `relay:message` carrying `workspaceId` in the payload)
- `RelayMessage` shape: `{ id, workspaceId, roomId, sender, body, sentAt }`; `workspaceId` has `#[serde(default)]`, so older JSON without it stays readable.
- HTTP endpoints: `GET /health`, `GET /rooms/<id>/messages?workspace=<id>`, `POST /rooms/<id>/messages?workspace=<id>` (`?workspace=` defaults to `default` when omitted; invalid workspace ids are rejected with `400`).
- Strict backend `(workspace_id, room_id)` key scoping: rooms and messages are stored under `(workspace_id, room_id)` keys, so the same `roomId` in `company` vs `personal` never leaks messages, and listing rooms is scoped to one workspace. Migration note: callers must now pass `workspaceId` to all three relay IPC commands; HTTP callers should send `?workspace=<id>` (defaults to `default`).
- `relay_token` stays strictly in the Rust vault: it is never returned to the renderer and never sent to the frontend; there is no wildcard CORS on the relay (loopback bind by default, non-loopback fails closed without the vault token).
- **E2E Encrypted Federation (`XChaCha20-Poly1305`, Issue `#102`):**
  - `relay_e2e_generate_key({ workspaceId, roomId, keyId })` → `{ workspaceId, roomId, keyId, safetyNumber, keyStored }` (generates a 32-byte CSPRNG key into OS keychain / `0o600` vault under `relay_e2e_<sha256[..24]>`; **never returns raw key bytes**).
  - `relay_e2e_safety_number({ workspaceId, roomId, keyId })` → `SafetyNumberInfo` (16-block uppercase SHA-256 fingerprint matching `relayFederation.ts:formatSafetyNumber`).
  - `relay_e2e_encrypt({ workspaceId, roomId, keyId, plaintext })` → `EncryptedEnvelope` (`{ workspaceId, roomId, keyId, nonce, ciphertext, sentAt }`; 24-byte CSPRNG nonce, canonical length-prefixed AAD binding all 4 metadata fields, max `48 KB` plaintext).
  - `relay_e2e_decrypt({ clientId?, envelope })` → `{ workspaceId, roomId, keyId, sentAt, plaintext, nonceCacheSize, clientRequestsInWindow }` (runs rate limiter + FIFO replay-nonce cache `4,096` + marker checks before vault lookup and AEAD decrypt; fails loudly on wrong key, tampered tag, or AAD swap).
  - `relay_forward_envelope({ clientId?, envelope })` → `EnvelopeForwardResult` (admission-gate check only, no decryption).
  - `relay_send_envelope({ clientId?, envelope })` → `EnvelopeForwardResult` (persists opaque ciphertext in SQLite `relay_envelopes` with persistent `UNIQUE(workspace_id, room_id, key_id, nonce)` replay guard, pruned to `200`/room; emits `relay:envelope:<workspaceId>` and `relay:envelope`).
  - `relay_list_envelopes({ workspaceId, roomId, limit? })` → `EncryptedEnvelope[]` (opaque ciphertexts only, chronological).
  - HTTP wire endpoints: `GET /rooms/<id>/envelopes?workspace=<id>` and `POST /rooms/<id>/envelopes?workspace=<id>` (`202 Accepted`, `409 Conflict` on replay, `429 Too Many Requests` on rate/room limit, `400 Bad Request` on route mismatch or invalid envelope).

## 12. Checkpoints & Instant Rollback (`src-tauri/src/checkpoint.rs`)
Lightweight git snapshots under `refs/kova-checkpoints/<id>` (never pollutes commit history). Captures **tracked** staged/unstaged changes only; untracked files are untouched by `checkpoint_restore`. Fails loudly if `git stash create` exits non-zero (falls back to `HEAD` only on exit 0 with no tracked changes).
- `checkpoint_save({ label?, repoCwd })` → `{ id, commit, label, createdAt }`
- `checkpoint_list({ repoCwd })` → `CheckpointInfo[]` (newest first)
- `checkpoint_restore({ id, repoCwd })` → `id` (restores tracked files to snapshot)

## 13. Closed-Loop Auto-Runner (`src-tauri/src/runner.rs`)
- `runner_start_task({ taskId, agentId, repoCwd, patterns, label? })` → `{ taskId, checkpoint, worktree, leaseCount }`  
  Saves checkpoint → creates isolated `.ox-worktrees/<taskId>` → claims file lease → logs audit.
- `runner_finish_task({ taskId, agentId, toAgent, goal, repoCwd, filesChanged, nextStep })` → `{ taskId, verified, report, handoff }`  
  Runs trusted verification gate → writes Typed Handoff Packet → logs audit.
- `secrets_backend_info()` → `{ backend, permissions, returnsValuesToRenderer, osKeychainAvailable, osKeychainBackend, osKeychainPlanned }` (auto-uses OS keychain via `secret-tool` on Linux with zero plaintext on disk, falling back cleanly to `0600` atomic `file-vault`)

## 14. Core (`config.rs`, `fs_ops.rs`, `pty.rs`, `hive.rs`, `db.rs`, `features.rs`)
- Config: `config_read`, `config_write` (raw `config_write` rejects `"settings"` patches and credential-shaped keys/values)
- Settings (typed, validated, stored under `settings` in `config.json` with `0600` atomic writes, preserving unrelated top-level keys):
  - `settings_get()` → `{ theme, reducedMotion, sidebarDefaultHidden, showFloatingAgent, defaultRelaySender, defaultWorkspaceId, harness: { maxTurns, maxMinutes, maxCostUsd, autoVerify, worktreeNonForceDefault }, notifications: { enabled, sound, minSeverity }, privacy: { redactHostPaths, storeUsageMetadataOnly } }`
  - `settings_update({ patch })` → `AppSettings` (allowlisted fields only; validates enums/bounds/ASCII workspace IDs, blocks C0/C1/bidi chars and credential markers/keys)
  - `settings_reset({ section? })` → `AppSettings` (`section`: `all` | `general` | `appearance` | `workspaces` | `harness` | `notifications` | `privacy`; recovers a broken targeted section cleanly)
  - `settings_meta()` → `{ configPath, appName, appVersion, runtime, os, arch, exists, sizeBytes, updatedAtMs }`
- FS: `fs_list_dir`, `fs_read_text`, `fs_write_text`, `fs_stat`
- PTY: `pty_spawn`, `pty_write`, `pty_resize`, `pty_kill`, `pty_list` (events: `pty:data:<id>`, `pty:exit:<id>`)
- Hive: `hive_health`, `hive_list_agents`, `hive_board`, `hive_read_memory`, `hive_read_tasks`, `hive_write_tasks`
- SQLite: `history_add({ workspaceId, agentId, text })`, `history_list({ workspaceId, agentId?, limit? })`, `team_list_members({ workspaceId })`, `ai_team_list({ workspaceId })`, `ai_team_upsert({ workspaceId, agent })` — all strictly scoped by `workspaceId` (Issue #111; legacy history/team rows migrate to `company`)
- Features: `git_diff_summary`, `routines_read`, `routines_write`, `replay_read`, `replay_append`

## 15. Live SSE Harness Event Stream (`src-tauri/src/events.rs`)
Zero-dependency loopback Server-Sent Events stream (`127.0.0.1:48125`) with a 64-event replay buffer, 15s keepalive heartbeats, and DNS-rebinding `Host` protection.
- `event_stream_start({ port? })` → `{ running, port, url, subscribers, buffered }`
- `event_stream_stop()` → `EventStreamStatus`
- `event_stream_status()` → `EventStreamStatus`
- `event_stream_recent({ limit? })` → `HarnessEvent[]` (`{ id, kind, actor, ts, payload }`)
- HTTP endpoints: `GET /health`, `GET /events` (`text/event-stream`)
- CORS: `Origin` is checked case-insensitively; only `http://127.0.0.1:5173`, `http://localhost:5173`, `tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost` are allowed (reflected back with `Vary: Origin`, never `*`); unlisted origins get `403 Forbidden`. CSP `connect-src` also allows `http://127.0.0.1:48125 http://localhost:48125` (loopback SSE only).
- Emitted event kinds: `task_started`, `task_finished`, `lease_claimed`, `lease_released`, `verify_finished`, `handoff_write`, `usage_ingested`, `breaker_tripped`, `breaker_recovered`

## 16. Harness Governor (`src-tauri/src/governor.rs`)
Per-agent circuit breaker, Harness²-style persistent experience reflections, budget enforcement, and local CLI readiness probe.
- `harness_breaker_status({ agentId? })` → `AgentBreaker[]` (`closed` | `open` | `half_open`)
- `harness_breaker_record({ agentId, ok, maxFailures?, cooldownMs? })` → `AgentBreaker` (emits `breaker_tripped` / `breaker_recovered`)
- `harness_breaker_reset({ agentId })` → `boolean`
- `harness_reflection_add({ taskId, agentId, domain, outcome, lesson })` → `ReflectionEntry` (persists last 200 lessons)
- `harness_reflection_search({ query?, domain?, limit? })` → `ReflectionEntry[]`
- `harness_budget_check({ usedTurns, usedMinutes, usedCostUsd })` → `{ allowed, status, remainingTurns, remainingMinutes, remainingCostUsd, reason }`
- `harness_cli_status()` → `[{ name, available }]` (`claude`, `codex`, `gemini`, `opencode`, `git`, `cargo`, `node`, `python3`)


## 17. Workspace-scoped AI Team Roster (`src-tauri/src/db.rs`, SQLite)
AI team roster entries are stored in the bundled `kova-agent.db` under `(workspace_id, id)` keys so Company and Personal teams never mix.
- `ai_team_list({ workspaceId })` → `AiTeamAgentRow[]` (newest updated first, max 128 agents per workspace)
- `ai_team_upsert({ workspaceId, agent })` → `AiTeamAgentRow`

## 18. Smart Model Router / Gateway (`src-tauri/src/router.rs`)
Layer 2 cost- and breaker-aware model router persisting non-secret config in `<hive_root>/router.json` (`secretName` references vault keys only — never raw API keys).
- `router_config_read()` → `RouterConfig` (`{ version, defaultTier, autoEscalateAfterFailures, routes }`)
- `router_config_write({ config })` → `RouterConfig` (validates unique IDs, non-negative costs, valid vault `secretName` tokens)
- `router_select_model({ request })` → `RouteDecision` (`{ selected, requestedTier, fallbackChain, skippedProviders, estimatedCostUsd, escalated, reason }`)
  - Classifies tasks into `fast` / `balanced` / `frontier`, auto-escalates after repeated failures, and skips providers whose circuit breaker is `open` in `governor.rs`.
- `router_estimate_cost({ routeId, inputTokens, outputTokens })` → `{ routeId, inputTokens, outputTokens, estimatedCostUsd }`
- Also exposed over MCP stdio via `ox-ctx`: `ox_route_task`.

## 19. Import / Dependency Graph Context (`src-tauri/src/context.rs`)
AST-lite import resolver across Rust (`mod`, `use crate::`, `use super::`), TypeScript/JavaScript (`import`/`export ... from`, `require()`), and Python (`import`, `from ... import`).
- `ox_related_files({ path, repoCwd?, maxDepth? })` → `{ target, imports, importedBy, transitive }` (`maxDepth` clamped to `1..=3`, blocks traversal & symlink escapes)
- Also exposed over MCP stdio via `ox-ctx`: `ox_related_files`.
  Validates agent IDs/workspace IDs, 1-80 character names, 1-120 character roles, allowed kind/icon/status/permissions/budget/approvals labels, 1-64 character departments/providers, 1-120 character devices, 1-80 character action labels, and up to 50 memory items (1-80 character labels, 1-1000 character values, bounded serialized memory). New records receive server timestamps; updates preserve `createdAt`. Provider and device are display labels only, and no agent process is started or configured by this command.
- `AiTeamAgentRow` shape: `{ workspaceId, id, name, role, kind, department, icon, provider, device, online, status, permissions, budget, approvals, actionLabel, memory: [{ id, label, value }], createdAt, updatedAt }`

## 20. Workspace-Scoped Team Activity, Membership & Presence (Issue #226)

### Reuse audit of existing APIs
- `people_list({ workspaceId })` (`comms.rs`): **reuse** for workspace-scoped human directory records (`people` table). No live presence field.
- `ai_team_list({ workspaceId })` (`db.rs`): **reuse** for workspace-scoped AI agents. `online` is a persisted display toggle, **not** heartbeat-verified live presence.
- `team_list_members({ workspaceId })` (`db.rs`): **reuse** for listing workspace-scoped pinned team members (`team_members` table). Previously read-only; membership mutations added below.
- `audit_list({ limit?, category? })` (`audit.rs`): **do not bind directly** to Team Activity history — `audit.jsonl` is global across workspaces and would leak Company vs Personal events.

### New commands (`src-tauri/src/db.rs`, SQLite `kova-agent.db`)
All commands strictly scope reads and writes by `workspaceId` (`valid_workspace_id`: ASCII `[A-Za-z0-9_-]`, `1..=64`).
- `team_member_add({ workspaceId, id, displayName, controlLevel?, actor? })` → `TeamMemberRow`
  - Upserts `(workspace_id, id)` in `team_members` (updates preserve original `pinnedAt`).
  - `controlLevel` allowlist: `"observer" | "task-requests" | "manage-members"` (defaults to `"task-requests"`).
  - Enforces `128` members per workspace on new inserts; updates still succeed at capacity.
  - Atomically writes a workspace-scoped `member_added` or `member_updated` entry to `team_activity` (pruned to newest `500` rows per workspace) and mirrors to `audit.jsonl` (`category: "team"`, `workspaceId` in `detail`).
- `team_member_remove({ workspaceId, id, actor? })` → `TeamActivityRow`
  - Deletes `(workspace_id, id)` strictly inside that workspace; returns `team member not found in workspace: <id>` if absent or present only in another workspace.
  - Atomically records `member_removed` in `team_activity` and mirrors to `audit.jsonl`.
- `team_activity_list({ workspaceId, limit? })` → `TeamActivityRow[]`
  - `{ id, workspaceId, action, actor, subjectId, summary, createdAt }` (newest first, `limit.clamp(1, 200)`, default `50`).
- `team_presence_list({ workspaceId })` → `TeamPresenceEntry[]`
  - `{ workspaceId, memberId, kind: "person" | "agent", state: "live" | "offline" | "unknown", source, observedAtMs: number | null }`.

### Presence states & honesty contract
- `"live"`: reserved for future runtime heartbeat signals with a real `observedAtMs`.
- `"offline"`: reserved for previously observed peers whose heartbeat has expired.
- `"unknown"`: returned whenever no live heartbeat source exists (`observedAtMs: null`). Currently:
  - Human members in `team_members` return `state: "unknown"`, `source: "no_heartbeat_source"`.
  - AI agents in `ai_team_agents` return `state: "unknown"`, `source: "config_flag_only"` (since `online` is a static display flag, not a live heartbeat).
- Frontend toolbar guidance (`@TRahman2414`): only show `N live` for entries with `state === "live"`; render `"unknown"` neutrally (e.g., member count / `Status unknown`) and never label unknown members as `Live` or `Offline`.

### Authorization model & error strings
- **Current boundary:** KOVA AGENT is a single-user local desktop app without multi-user session tokens yet. Tauri IPC runs under the local workspace owner context; caller-supplied `actor` is audit metadata only (not an auth boundary). When multi-user remote relay membership is enabled, gate `team_member_add` / `team_member_remove` on a verified `"manage-members"` session principal before opening remote mutation routes.
- **Explicit errors:**
  - `invalid workspace_id`
  - `invalid member id`
  - `display_name must be 1-80 characters` / `display_name must not contain control characters`
  - `actor must be 1-64 characters` / `actor must not contain control characters`
  - `unsupported control_level`
  - `workspace team member limit reached (128)`
  - `team member not found in workspace: <id>`

## 21. Backend contracts for the Connected / Recent previews (Issue #250)

Status: ✅ shipped (contract below) · ⛔ intentionally unsupported (rationale given). The Connected/Recent UI (#249) ships preview-only labels for the ⛔ rows; those labels must stay until a service actually exists.

### 21.1 Terminal / PTY sessions ✅ shipped
- `pty_spawn({ id, command, args?, cwd?, env?, cols?, rows? })` → `{ ok, id }`
- `pty_write({ id, data })` → `void` · `pty_resize({ id, cols, rows })` → `void`
- `pty_kill({ id })` → `boolean` · `pty_list()` → `string[]`
- **Events:** `pty:data:{id}` → `string` (lossy UTF-8 output chunk); `pty:exit:{id}` → `{ id, exitCode: number | null }`.
- **Limits:** `id` ≤ 128 chars from `[A-Za-z0-9-_:/]`; renderer-supplied `env` is allowlist-filtered (blocks `PATH`, `HOME`, `SHELL`, `LD_*`, `DYLD_*`, `GIT_*`, `NODE_OPTIONS`, `PYTHON*`, proxies, …); re-spawning an id replaces the session and the superseded generation still emits `pty:exit`.

### 21.2 Agent session history ✅ shipped
- `history_add({ workspaceId, agentId, text })` → row · `history_list({ workspaceId, agentId?, limit? })` → rows
- Strictly workspace-scoped (`WHERE workspace_id = ?`); legacy history rows migrate to `company`.

### 21.3 File browsing / editing & core config ✅ shipped
- `fs_list_dir({ dir })` → `DirEntryInfo[]` · `fs_read_text({ path })` → `string`
- `fs_write_text({ path, content })` → `void` · `fs_stat({ path })` → `StatInfo`
- `config_read()` → config object · `config_write({ patch })` → merged config (write is audited).
- **Limits / boundary:** paths go through the backend `validate_path` check, but there is **no sandbox** — these commands run with the user's OS permissions by design (local single-user desktop tool). The renderer stays untrusted and the Rust side re-validates every call; writes only happen on explicit user action.

### 21.4 Git diff & replay ✅ shipped (diff-per-checkpoint added here)
- `git_diff_summary({ cwd? })` → `{ ok, cwd, status, diff, truncated }` — read-only `git status --short` + diff for the Live Diff tab.
- `replay_read()` → timeline events · `replay_append({ event })` → appends one event; capped at the last **200** events in `<hive>/replay.json`.
- `checkpoint_list({ repoCwd? })` → `CheckpointInfo[]` is the **replay history** (id, commit, label, createdAt, newest first).
- **New — `checkpoint_diff({ id, repoCwd? })`** → `{ id, commit, files: [{ path, status, added, removed }], insertions, deletions, fileCount, truncated, identical }`
  - `status` ∈ `added | modified | deleted | renamed | typechange | binary`; counts come from `git diff --numstat -z`, status from `git diff --name-status -z`, both scoped `--no-renames` against the checkpoint commit → working tree (staged + unstaged). `-z` is required: it emits raw NUL-terminated path bytes, so Unicode (`résumé.txt`), leading/trailing spaces and tabs inside filenames round-trip exactly instead of being C-quoted (`"r\303\251sum\303\251.txt"`) or trimmed (#253).
  - **Limits:** first **500** files returned (`truncated: true` past that; `fileCount` still totals everything); untracked files are excluded because `checkpoint_restore` preserves them.
  - **Fails closed:** `invalid checkpoint id`, `checkpoint not found: <id>` (id is `[A-Za-z0-9-_]` ≤ 80, then `rev-parse --verify` on `refs/kova-checkpoints/<id>`).

### 21.5 Closed-loop harness orchestration ✅ shipped
- `runner_retry_step` persists attempts and the highest reported cumulative turn, minute and USD counters per `taskId` in the agent store. Its `retryAfterMs` gives the remaining backoff when a retry is pending. Use a new task ID for a new task. Interrupted attempts retain a five-minute reservation before retrying. The read-only `runner_retry_plan` does not reserve attempts.
- Runner: `runner_start_task({ task_id, agent_id, repo_cwd, … })`, `runner_finish_task({ task_id, agent_id, to_agent, … })`, `runner_retry_plan(…)`, `runner_retry_step(…)`.
- Leases: `harness_lease_claim` · `harness_lease_list` · `harness_lease_check` · `harness_lease_release`.
- Handoffs: `harness_handoff_write` · `harness_handoff_list`.
- **No new backend is required for gap 5** — start/finish orchestration and the full lease/handoff workflow already have IPC; this is frontend wiring only.

### 21.6 Desktop calling & attachment delivery ⛔ intentionally unsupported
- Shipped: `desktop_control_status({ id })` → `{ id, installed, path, doctorOk, doctorSummary, installHint }` only.
- **Not implemented, by decision:** audio/video calling and file/attachment delivery. Rationale: both need OS-level services that do not exist in this backend (signalling + a WebRTC stack for calls; an OS share/transfer path for delivery), and the desktop lane currently ships DeskDive/FreeFall *control* with doctor/status only. Claiming delivery without a service would be a false promise, so the preview stays preview-labelled until a real service lands in its own issue.

### 21.7 Encrypted relay transport ✅ shipped (chat-flow wiring is frontend only)
- **Backend is complete.** #246 delivered the full E2E envelope transport on an audited crate (`chacha20poly1305 = "0.10"`, XChaCha20-Poly1305) — no hand-rolled crypto. All seven commands are registered, with shapes, limits and the HTTP wire endpoints documented in §11 above: `relay_e2e_generate_key`, `relay_e2e_safety_number`, `relay_e2e_encrypt`, `relay_e2e_decrypt`, `relay_forward_envelope`, `relay_send_envelope`, `relay_list_envelopes`.
- `EncryptedEnvelope { workspaceId, roomId, keyId, nonce, ciphertext, sentAt }` (`deny_unknown_fields`) is the wire type: 24-byte CSPRNG nonce, length-prefixed AAD binding all four metadata fields, max 48 KB plaintext, per-client rate limiting, a 4,096-entry FIFO replay-nonce cache, and a `UNIQUE(workspace_id, room_id, key_id, nonce)` replay guard pruned to 200 per room. Raw key bytes never leave the OS keychain / `0o600` vault; responses report `nonceCacheSize` and `clientRequestsInWindow`.
- **Live event:** `relay:envelope:<workspaceId>` (plus broadcast `relay:envelope`) fires on every persisted envelope.
- **Remaining for this issue:** connecting send/receive to the chat UI — **frontend only, no backend gap**. Swap the preview label for `relay_send_envelope` → `relay_list_envelopes` → `relay_e2e_decrypt` plus the event listener; key setup and the safety-number UI already exist.
