# Issue #4 — Skills/Evals Lab + Desktop Control & Automations Closeout

Owner: `@hsaif2208-a11y` · Closeout date: **2026-12-25** · Base revision: `d309a6c` (v0.8.13 line)
Tracking issue: [Issue #4](https://github.com/Ahnaf-Code55/KOVA-AGENT/issues/4) · Charter: [Issue #5](https://github.com/Ahnaf-Code55/KOVA-AGENT/issues/5)

All **11 checklist items** in Issue #4 are complete and mapped to merged PRs + recorded evidence below. Follow-up work discovered while executing the lane is tracked separately in Issues #66 and #67 (linked at the bottom); none of it leaves an unchecked item in #4.

## Checklist → deliverables → evidence

### Day-1 setup

| Item | Status | Deliverable / evidence | Merged in |
| --- | --- | --- | --- |
| Accept collaborator invite & clone `KOVA-AGENT` | Done | Cloned repo; `hsaif2208-a11y` push access; lane branches/PRs merged | #50 |
| Run `ox-ctx --doctor` | Done | `ox-ctx` built locally (rebuilt to `v0.8.12` for #68); doctor 4 host lines + cache OK; recorded in E2E evidence | #50, #87, #89 |
| Install `ox-ctx` into preferred AI CLI | Done | Registered in OpenCode global config via `opencode mcp add ox-ctx --global -- <path>`; `opencode mcp list --print-logs --log-level debug` reported `ox-ctx connected`; gap noted: `--doctor`/`--install` don't cover OpenCode yet | #50 |

### Lane 1 — Agent Skills, Evals & Benchmarks Lab (`skills/`, `evals/`)

| Item | Status | Deliverable / evidence | Merged in |
| --- | --- | --- | --- |
| Starter Skill Pack (`skills/`) | Done | [`skills/README.md`](README.md) + Agent Skills-format workflows: [`bug-fixing`](bug-fixing/SKILL.md), [`multi-file-refactoring`](multi-file-refactoring/SKILL.md), [`pr-review`](pr-review/SKILL.md), [`release-notes`](release-notes/SKILL.md) | #50 |
| Eval Task Suite (`evals/`) | Done | 6 reproducible tasks (`py-lease-glob`, `js-debounce`, `py-secure-slice`, `js-log-trimmer`, `py-semver-bump`, `js-request-gate`) with fixture/solution/hidden tests + `evals/run_evals.py` (`list/self-check/prepare/verify`); hidden-test isolation fixed in #85; `self-check` **6/6 valid** | #50, #85 |
| Context & Compression Baseline | Done | [`evals/baselines/context-baseline.md`](../evals/baselines/context-baseline.md) + [`.json`](../evals/baselines/context-baseline.json): 136 files, 12,213 B, 114 ms cold → 69 ms cached, trim 1,511 → 143 B (90.536% saved), `evals_run` equivalent 3/3; live IPC reruns recorded in E2E evidence (148 files, 113→130 ms, 3/3 pass) | #50, #87, #89 |
| Weekly Model Scoreboard | Done (with tracked paid-tier limitation) | [`evals/SCOREBOARD.md`](../evals/SCOREBOARD.md), [`evals/run_scoreboard.py`](../evals/run_scoreboard.py), [`weekly-scoreboard.csv`](../evals/scoreboard/weekly-scoreboard.csv), raw [`2026-12-24-weekly.json`](../evals/scoreboard/runs/2026-12-24-weekly.json): OpenCode `deepseek-v4.1-flash-free` 5/6 (83.3%, cache 77.05%, 325,072 tok), `mimo-v2.6-flash-free` 4/6 (66.7%, cache 89.63%, 352,148 tok); Claude/Codex/Gemini probes attempted and recorded **BLOCKED** by Token Harbor `provider.quota` HTTP 402 (no plan/balance) | #85 (follow-up: #66) |

Bonus delivered from the same lane (follow-up issue): **cost-per-task efficiency tracker** ([`evals/COST-EFFICIENCY.md`](../evals/COST-EFFICIENCY.md), [`evals/cost_efficiency.py`](../evals/cost_efficiency.py), [`evals/scoreboard/cost-efficiency.csv`](../evals/scoreboard/cost-efficiency.csv), [`task-types.json`](../evals/scoreboard/task-types.json)) populated from 12 real runs across 6 tasks, with weekly best-value recommendations | #88 (closes #82)

### Lane 2 — Desktop Control & Automations (`automations/`, `docs/DESKTOP-CONTROL.md`)

| Item | Status | Deliverable / evidence | Merged in |
| --- | --- | --- | --- |
| Webhook Trigger Pack (`automations/webhooks/`) | Done | [`automations/webhooks/README.md`](../automations/webhooks/README.md) + 4 trigger templates, payloads, `send-webhook.ps1` / `.sh` (mock-tested 202/401/invalid-id); live webhook server verified in E2E: health 200, wrong secret 401, correct secret 202 queued, event listed with payload; test secret deleted | #50, #87, #89 |
| Scheduled Routines Pack (`automations/routines.example.json`) | Done | [`routines.example.json`](../automations/routines.example.json) (4 routines: daily repo health, ox-ctx cache stats, weekly eval run, weekly model scoreboard) + [`ROUTINES.md`](../automations/ROUTINES.md); documents that the backend currently only emits global `routine:tick` (steps are declarative for a host); wired to `run_scoreboard.py` + `cost_efficiency.py` | #50, #85, #88 |
| DeskDive / FreeFall Workflow Pack | Done (verified vs untested separated) | [`docs/DESKTOP-CONTROL.md`](../docs/DESKTOP-CONTROL.md) updated for current repo reality + 3 recipes + safety notes. Test kit in [`automations/desktop/`](../automations/desktop/README.md). Verified: DeskDive v0.4.2 doctor 6/6; fixture MCP flow PASS (observe/key/text/annotate/stop + fail-closed confirmation); live KOVA window walkthrough reached 7/15 screens before physical-input pause (safety takeover recorded); FreeFall v0.3.0 Windows preview offline client dry-run/guide PASS + MCP stdio 9 tools dry-run task completed PASS. Evidence: [`issue67-live-verification.json`](../automations/desktop/evidence/issue67-live-verification.json), [`issue67-freefall-mcp.json`](../automations/desktop/evidence/issue67-freefall-mcp.json) | #74, #97 (follow-up: #67) |
| End-to-End Smoke Checklist | Done | [`automations/E2E-SMOKE-CHECKLIST.md`](../automations/E2E-SMOKE-CHECKLIST.md), [`smoke-check.mjs`](../automations/smoke-check.mjs), [`e2e-cdp-driver.mjs`](../automations/e2e-cdp-driver.mjs), [`e2e-relay-auth-restart.mjs`](../automations/e2e-relay-auth-restart.mjs). Live Windows 11 run (v0.8.12, rebuilt `ox-ctx v0.8.12`, WebView2 CDP): `smoke-check.mjs` **6 pass / 0 fail / 0 skip**; SSE health/events/Origin 403/lease frames; relay health/isolation + `relay_token` auth (401 → Bearer 200/202) + SQLite persistence across app restart (1 persisted message); webhook; checkpoint save/restore (tracked restored, untracked preserved, history unpolluted); evals 3/3 + benchmark; cleanup verified. Evidence: [`e2e-smoke-2026-12-24-issue68.json`](../automations/evidence/e2e-smoke-2026-12-24-issue68.json) | #87, #89 (closes #68) |

## Merged PR ledger for this lane

- **#50** — Issue #4 starter packs: skills, eval suite, context baseline, webhook/routine packs, desktop-control docs, smoke checklist + probes
- **#74** — DeskDive/FreeFall test kit + Windows fixture/offline results
- **#85** — weekly scoreboard runner + first real sweep (2026-12-24) + hidden-test isolation fix
- **#87** — live CDP E2E smoke driver + live PASS run (v0.8.12)
- **#88** — cost-per-task efficiency tracker (closes #82)
- **#89** — rebuilt `ox-ctx` + relay auth + SQLite restart persistence verification (closes #68)
- **#97** — live DeskDive KOVA walkthrough + FreeFall MCP stdio verification (closes #67; partial/live limits recorded)

## Closeout verification run (2026-12-25, base `d309a6c`)

- `python evals/run_evals.py self-check` → **6/6 task(s) valid**
- `python evals/cost_efficiency.py --run evals/scoreboard/runs/2026-12-24-weekly.json --no-write` → **12 completed runs**, 12 CSV rows, per-category best-value summary matches `COST-EFFICIENCY.md`
- `python -m py_compile` on `evals/run_evals.py`, `evals/run_scoreboard.py`, `evals/cost_efficiency.py`, `automations/desktop/freefall-mcp-test.py`, `freefall-offline-demo.py`, `deskdive-recipe-test.py` → exit 0
- `node --check` on `automations/smoke-check.mjs`, `e2e-cdp-driver.mjs`, `e2e-relay-auth-restart.mjs`, `desktop/deskdive-kova-live.mjs` → exit 0
- `node tools/check-release-links.cjs` → **release links consistent at v0.8.13**
- Evidence JSON files (`evals/baselines/context-baseline.json`, `evals/scoreboard/runs/2026-12-24-weekly.json`, `automations/evidence/e2e-smoke-2026-12-24-issue68.json`, `automations/desktop/evidence/issue67-*.json`) parse as valid JSON; relative links in lane markdown files verified

## Follow-ups tracked outside Issue #4 (not open #4 checklist items)

- **#66 — Weekly Model Scoreboard for Claude/Codex/Gemini/OpenCode:** OpenCode rows are real; Claude/Codex/Gemini were attempted but Token Harbor returned `provider.quota` HTTP 402 before execution. Add a Token Harbor plan/wallet balance or direct API keys, then rerun `python evals/run_scoreboard.py --out evals/scoreboard/runs/<date>-weekly.json` and update the scoreboard/CSV/cost tracker.
- **#67 — remaining live desktop verification:** DeskDive live KOVA walkthrough reached 7/15 screens before physical operator input paused the session (safety behavior); live overlay annotation, bug-specific repro, live FreeFall desktop action, and macOS/Linux runs need an idle desktop/matching hosts. Harnesses and documented failure modes are already committed.
- **Known non-blocking limits recorded in evidence:** packaged release installer not exercised by the debug-build E2E run; initial per-task token targets need recalibration from real baselines (see `evals/SCOREBOARD.md` caveats); `ox-ctx --doctor`/`--install` don't detect OpenCode (registered through OpenCode CLI instead).
