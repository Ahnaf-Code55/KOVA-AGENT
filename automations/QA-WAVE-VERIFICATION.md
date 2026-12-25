# Wave 2/3 live QA verification — Issues #194, #199, #186, #181 (+ #112/#115 Saif slices)

**Result: 52/54 PASS** (2026-12-25, Windows, v0.8.14 @ `5e3747c` + this branch's LSP fixes).
Raw evidence: `automations/evidence/issue194-199-186-181-qa-wave.json`.
Rerun: `node automations/qa-wave-verification.mjs automations/evidence/issue194-199-186-181-qa-wave.json`
(requires Vite on 127.0.0.1:5173 + debug app with `--remote-debugging-port=9222`;
the app process PATH must include cargo + node for the LSP rows).

## Matrix (live CDP IPC against the running app)

| Area | Result | Checks |
| --- | --- | --- |
| Scheduler parse (#194) | PASS 14/14 | intervals (15m/2h/1d, case-insensitive), daily/weekdays/weekly kinds; rejects empty, >80 chars, 0, 366d, 25:00, bad weekday |
| Scheduler next-run/due (#199) | PASS | `weekdays at 08:30` from Fri 2026-12-25 -> Mon 2026-12-28 08:30 UTC; weekly Wednesday 10:00, exact-boundary due advances +7d; daily +1d, only due+unpaused returned. QA missions paused after (no delete API) |
| BM25 reflections (#194) | PASS | rare token `refname` outranks repeated generic terms; domain filter excludes other domains; substring fallback returns cleanly |
| Webhook -> jobs (#194) | PASS | unlabeled -> null; `kova-auto` -> priority 80; `kova-auto`+`bug` -> 20; `allowed_labels` override excludes kova-auto. Jobs cancelled in cleanup |
| LSP diagnostics (#186) | PASS after fix | rustc E0308 at `src/main.rs:2:18`; tsc TS2322 at `broken.ts:1:7`; file+severity filter narrows to rust errors. Python skipped (no ruff/pyright on this host) — recorded, not hidden |
| Bundles (#186 / Saif slice of #117) | PASS | export keys exactly `schemaVersion, exportedAt, budgets, reflections, routerConfig`; no `relay_token`/secret-like values; 6/6 tamper shapes rejected in dry-run (unknown key, `sk-` value, `KOVA_CANARY` lesson, wrong schemaVersion, >2MB, non-object root); valid self-export dry-run imports (preview only, live hive untouched) |
| Self-writing skills (#181) | PASS | draft for seeded domain (3 wins) is agentskills-shaped (`---\nname: kova-...` + description, deduped lessons); writes to `skills/auto/<slug>/SKILL.md`; second write refused (`os error 80`) |
| Outline/graph caches (#199/#181) | PASS | 2nd `ox_outline` cached on 5/5 files; savings context.rs 94.3%, relay.rs 94.4%, governor.rs 94.4%, router.rs 91.9%, RelayChat.tsx 97.7%; `ox_related_files` returns import graph; `evals_benchmark_context`: 194 files, repoMap 12215 B, first ~151-177ms, cached ~79-97ms, trim 90.54% |
| Offline -> reconnect (#112 Saif slice) | PASS 2/3 | dashboard loads; SSE stop leaves no stuck blank/spinner; SSE restart recovers without app restart. **FAIL: no explicit error/retry/alert surfaces on dashboard when SSE stops** — Rahat's #112 slice (role="alert" copy), tracked below |
| Palette keyboard (#115 Saif slice) | PASS 2/3 | Ctrl+K focuses search input; type "Eval" + ArrowDown + Enter navigates keyboard-only. **FAIL: palette has no quick actions yet** (navigation only) — Turjo/Rahat/Ahnaf slices of #115, feature not built |

## Bugs found & fixed in this PR (`src-tauri/src/lsp_diag.rs`)

1. **Windows verbatim path breaks tsc** — `fs::canonicalize` returns `\\?\C:\...`;
   node dies (`EISDIR ... lstat 'C:'`) so `harness_lsp_diagnostics` silently returned
   zero TS diagnostics. Fix: strip the `\\?\` prefix (handle `\\?\UNC\` too) before
   spawning cargo/node/python.
2. **`npx` shim cannot be spawned on Windows** — `Command::new("npx")` fails because
   npx is a `.cmd`/`.ps1` shim. Fix: run the project's local
   `node_modules/typescript/bin/tsc` via `node` first, fall back to `npx.cmd`, then `npx`.

Both reproduced live before/after (probe: tsc recorded 0 diagnostics before, TS2322 at
`broken.ts:1:7` after). This pair is the **#103 bug-bash "most creative bug"** candidate:
two independent Windows-only failures stacking into one silent empty result.

## Not covered / blocked

- Python LSP rows: no `ruff`/`pyright` installed on this host (tool recorded as skipped).
- #118 wizard fresh-profile test: wizard UI is Rahat's slice and is not in the tree yet.
- #113 Activity Center event check: UI is Rahat's slice and is not in the tree yet.
- Linux/macOS rows of `docs/QA-MATRIX.md`: no host available in this lane.
- Epics #100/#101/#102/#104: Saif's slices are downstream verification of other owners'
  backend/frontend work; nothing to execute until those land.

## Gates

- `cargo test`: 142 passed + 3 (ox-ctx), 0 failed.
- `cargo clippy --all-targets --no-deps -- -D warnings`: clean.
- Note: local Windows `cargo test`/build needs the space-free `subst X:` drive and a
  temporary `crate-type = ["rlib"]` (MinGW cdylib ordinal limit) — see
  `docs/TROUBLESHOOTING.md` entries 3-4. Neither workaround is committed.
