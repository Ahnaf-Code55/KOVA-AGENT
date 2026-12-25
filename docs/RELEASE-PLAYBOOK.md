# Release Playbook — cutting a KOVA AGENT release in ~10 minutes

> Status: Saif's section (#110 owner slice: post-release smoke) is complete below.
> The other owners' sections are stubbed with their assigned topics from Issue #110 —
> each teammate should replace their stub during the next dry-run so the playbook
> meets its done-when bar (all 4 sign off in #110 comments).

## @Ahnaf-Code55 — version bump & tagging (pending owner entries)

Topics assigned in Issue #110: version bump (`+0.0.1`), `npm run check:links`, git tag `v*`,
monitoring `.github/workflows/release.yml`, changelog template.
_Stub — please fill in during your dry-run walkthrough of the next release._

## @TRahman2414 — pre-release security checklist (pending owner entries)

Topics assigned in Issue #110: CSP, origin allowlist, `npm audit` = 0, no secrets tracked.
_Stub — please fill in during your dry-run walkthrough of the next release._

## @rahat010122 — pre-release frontend checklist (pending owner entries)

Topics assigned in Issue #110: `npm --prefix frontend-upgrade run build`,
`npm --prefix frontend-upgrade test`, light/dark visual check.
_Stub — please fill in during your dry-run walkthrough of the next release._

## @hsaif2208-a11y — post-release smoke (10 minutes, in order)

Run immediately after the release artifacts publish. Every step links its evidence;
any FAIL blocks the "released" announcement until fixed or explicitly accepted.

1. **Install/launch smoke (2 min)** — install the new build on a clean-ish profile,
   launch, confirm the shell renders (no blank/`about:blank` page). If launching the
   debug binary, remember it needs the Vite dev server (`build.devUrl` 127.0.0.1:5173);
   release binaries must not.
2. **E2E live smoke (3 min)** — `node automations/smoke-check.mjs` against the release
   app (relay auth 401/200, SQLite persistence across restart, SSE health on 48125).
   Expected: 6 pass / 0 fail / 0 skip, as recorded in
   `automations/E2E-SMOKE-CHECKLIST.md`.
3. **Wave QA spot-check (3 min)** — `node automations/qa-wave-verification.mjs <report.json>`
   (requires WebView2 debugging on 9222; see `automations/QA-WAVE-VERIFICATION.md` for the
   launch recipe). Scheduler/BM25/webhook/bundle/skills/outline rows must PASS; the two
   known labelled FAILs (#112 alert UI, #115 palette actions) stay tracked on their issues.
4. **Evals gate (1 min)** — `python evals/run_evals.py self-check` must be 6/6.
5. **QA-MATRIX sign-off (1 min)** — add the release row to `docs/QA-MATRIX.md` with OS,
   commit, matrix result, and evidence paths; link it from the release notes.
6. **Rollback note** — if any P0 appears within the first hour: revert the tag, publish the
   previous `v*` artifacts as latest, and file the regression with `automations/` evidence
   attached (corrupt-JSON and relay-auth recipes in `docs/TROUBLESHOOTING.md`).

### Mock dry-run note (v0.8.12 walkthrough, retroactive)

Steps 2–4 were executed against v0.8.13/v0.8.14 during the #194/#199/#186/#181 QA wave
(52/54, evidence in `automations/evidence/issue194-199-186-181-qa-wave.json`); step 1's
debug-binary `about:blank` gotcha is documented in `docs/TROUBLESHOOTING.md` entry 6.
Open playbook gaps found: no committed `check:links` result for the tag, and no Linux/macOS
host in the Saif lane (rows stay NOT RUN in `docs/QA-MATRIX.md` until a host appears).
