# Scheduled Routines Pack

[`routines.example.json`](routines.example.json) contains four recurring routines for KOVA AGENT:

| Routine ID | Cadence | Purpose |
| --- | --- | --- |
| `daily-repo-health` | daily 09:00 local | Fetch/prune, working-tree status, recent commits, `ox_repo_map`, open issues/PR triage. |
| `ox-ctx-cache-stats` | daily 09:15 local | `ox-ctx --doctor`, `ox_cache_stats`, repo-map header check; **never auto-clears** the cache. |
| `weekly-eval-run` | weekly Monday 10:00 local | `run_evals.py self-check`, `evals_run` (dated label), `evals_benchmark_context`, compare with baseline. |
| `weekly-model-scoreboard` | weekly Friday 16:00 local | Run `evals/run_scoreboard.py` (fresh fixture-only workspaces + hidden tests), update the cost-per-task tracker with `evals/cost_efficiency.py`, and append real rows/JSON telemetry to `evals/scoreboard/` + `evals/COST-EFFICIENCY.md`. Provider-quota blocks are recorded as `BLOCKED`. |

## How KOVA executes routines today

From `src-tauri/src/harness.rs` (`spawn_routine_scheduler`), `src-tauri/src/features.rs`, and `docs/BACKEND-API.md`:

- `routines_read()` reads `<hive>/routines.json`; `routines_write({ payload })` atomically writes it (2 MB cap).
- `<hive>` is `<config.harnessHome>/hive` when `harnessHome` is set, otherwise `~/.kova-agent/hive`.
- The background scheduler wakes every **60 seconds** and counts entries in `routines[]` whose `enabled` field is boolean `true`. If the active count is greater than 0 it emits the Tauri event **`routine:tick`** with `{ activeCount, checkedAt }`.
- **The Rust backend does not run the steps itself.** It does not currently evaluate `schedule`, `steps`, `successCriteria`, or `reportTo`. Those fields are a stable, declarative contract for a host/agent automation that listens for `routine:tick`, checks which routines are due, and executes them. Do not assume a routine ran just because a tick fired.
- The tick is a single global event; with all four example routines enabled, `activeCount` is `4` every minute. Set `enabled: false` on routines you do not want to count as active, or have a host filter on the schedule.

## Install

**Via Tauri IPC (recommended, atomic):**

```js
// In the KOVA app devtools / automation bridge after merging your chosen routines:
const payload = /* contents of automations/routines.example.json (or a trimmed copy) */;
await window.__TAURI_INTERNALS__.invoke("routines_write", { payload });
const stored = await window.__TAURI_INTERNALS__.invoke("routines_read");
```

**Or directly on disk** (equivalent, when the app is not running):

- Copy the file to `~/.kova-agent/hive/routines.json` (or `<harnessHome>/hive/routines.json`).
- Keep it valid JSON; invalid JSON is ignored by the scheduler and `routines_read` falls back to `{ "routines": [] }`.

## Field reference

| Field | Used by backend? | Meaning |
| --- | --- | --- |
| `routines[].enabled` | **Yes** | Boolean; counts toward `routine:tick.activeCount`. |
| `routines[].id` | No | Stable identifier for hosts/reports. |
| `routines[].name`, `description` | No | Human-readable metadata. |
| `routines[].schedule` | No | Declarative cadence (`daily`/`weekly`, local time, weekday). A host must interpret it. |
| `routines[].steps[]` | No | Suggested `command` and/or `tool` calls (including `ox-ctx` MCP tools and KOVA IPC names). |
| `routines[].successCriteria`, `reportTo` | No | What to check and where to report results. |

## Safety rules

- Routines only **read/report** by default. Destructive actions (cache clear, branch deletion, reset, force-push, publishing releases) require explicit human approval and are not included as automatic steps.
- The weekly scoreboard routine must record **real** verification results and token telemetry only; never estimate or invent model scores.
- Never place secrets in `routines.json`; reference vault-managed names instead.
- Because ticks are global and occur every minute, a host should persist the last-run timestamp per routine so the daily/weekly cadence is not repeated each minute.
