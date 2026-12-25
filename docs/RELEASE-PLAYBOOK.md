# Release Playbook — cutting a KOVA AGENT release in ~10 minutes

> Status: `@Ahnaf-Code55`'s section (Issue #110 backend/release slice) is complete below.
> `@Ahnaf-Code55` (#110) and `@hsaif2208-a11y` (post-release smoke, PR #210) sections are complete below.

## @Ahnaf-Code55 — version bump, verification & tagging

### Versioning rule
- Always bump **+0.0.1** per release (e.g. `v0.8.14` → `v0.8.15`). Never skip to `v0.9.0`/`v1.0.0` until explicitly approved.
- Include a **Numbers + Words** summary box in every release (`RELEASE.md` + GitHub Release notes) listing exact measured counts (tests, warnings, byte savings, npm vulns, live HTTP 200 installer checks) alongside plain-word explanations and clearly footnoted estimates.

### Ordered steps
1. **Sync `main` and confirm green gates**
   ```bash
   git fetch origin && git checkout main && git pull --ff-only origin main
   cargo test --manifest-path src-tauri/Cargo.toml
   cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings
   cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
   npm run check:links
   ```
2. **Bump version consistently (+0.0.1)** across:
   - `package.json`
   - `src-tauri/Cargo.toml`
   - `src-tauri/tauri.conf.json`
   - `docs/llms.txt`
   - `README.md`
   - `docs/kova-banner*.svg` (when version label is displayed)
   - `RELEASE.md` (add the new release section using the template below)
3. **Commit, push, and tag `v*`**
   ```bash
   git add package.json src-tauri/Cargo.toml src-tauri/tauri.conf.json docs/llms.txt README.md RELEASE.md
   git commit -m "chore(release): prepare vX.Y.Z"
   git push origin main
   git tag -a vX.Y.Z -m "KOVA AGENT vX.Y.Z"
   git push origin vX.Y.Z
   ```
4. **Monitor `.github/workflows/release.yml`**
   ```bash
   gh run list --workflow=release.yml --limit 5
   gh run watch <run-id>
   ```
   Wait for all native installer builds (Linux AppImage/`.deb`/`.rpm`, Windows `.exe`/`.msi`, macOS `.dmg`) to finish green before announcing.
5. **Verify live download links**
   ```bash
   npm run check:links -- --live
   ```
   Every release asset URL must return **`HTTP 200`** before calling the release live.

### Changelog template (Numbers + Words)
```markdown
## vX.Y.Z — <short theme>

| Metric | Result | What Improved |
| --- | --- | --- |
| Tests & lint | X/X passing, 0 clippy warnings | <plain words> |
| Context / Cache | <bytes or ms measured> | <plain words> |
| Security & Deps | 0 npm vulns | <plain words> |
| Live installers | 6/6 HTTP 200 | Verified via `npm run check:links -- --live` |

### Highlights
- **Engine / Harness:** ...
- **Frontend UI:** ...
- **Security:** ...
- **QA / Evals:** ...
```

## @TRahman2414 — pre-release security checklist

Run before cutting any release tag:

1. **CSP & capabilities** — verify `frontend-upgrade/test/security.test.mjs` passes (`default-src 'self'`, `script-src 'self'`, `connect-src` limited to `'self'` and `http://127.0.0.1:48125` / `http://localhost:48125`, no forbidden HTML/eval sinks).
2. **Origin & loopback auth** — confirm `events.rs`, `relay.rs`, and `webhooks.rs` reject spoofed `Host` / `Origin` headers and `relay_token` stays vault-only (`cargo test --lib events relay webhooks secrets`).
3. **Dependency audits = 0 vulns** — run `npm audit` across root, `frontend-upgrade/`, and `relay/` (zero critical/high/moderate/low vulnerabilities).
4. **Bundle & router write boundaries** — verify `cargo test --lib bundle router` passes (strict `secretName` shape #189, case-insensitive marker scanner #209, scoped high-entropy budget check #215).
5. **No tracked secrets** — verify `git status` and recent commits carry zero API keys, tokens, or plaintext `.env` files.

## @rahat010122 — pre-release frontend checklist

Run before cutting any release tag:

1. **Automated frontend gates**
   ```bash
   npm --prefix frontend-upgrade test
   npm --prefix frontend-upgrade run build
   ```
   All tests must pass and `tsc --noEmit && vite build` must succeed with zero errors.
2. **Dark / light visual check** — spot-check `Live dashboard`, `Governor`, `Swarm graph`, `Relay chat`, `Activity Center`, and `Context explorer` in both themes at desktop width and `768px` narrow width.
3. **Zero broken navigation / alerts** — verify SSE-stopped alert (`role="alert"` + Retry) renders cleanly on `Live dashboard`, and no console errors appear on page switch.
4. **Evidence attached** — attach `### Before` and `### After` screenshots for any UI-changing release PR.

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

### Full Playbook Dry-Run Log (2026-12-25, base `626f61c86`, `v0.9.0` NOT released / held)

Executed on Linux against branch `feat/epics-completion-100-110` while keeping package version pinned at **`v0.8.14`** (no version bump, no tag pushed).

| Step | Checklist Owner | Result | Measured Evidence / Notes |
| --- | --- | --- | --- |
| Sync & Rust tests | `@Ahnaf-Code55` | **PASS** | `cargo test`: `156 passed; 0 failed` (lib) + `3 passed; 0 failed` (`ox-ctx`). |
| Rust lint | `@Ahnaf-Code55` | **PASS** | `cargo clippy --all-targets --no-deps -- -D warnings`: `0` warnings. |
| Release link consistency | `@Ahnaf-Code55` | **PASS** | `npm run check:links`: `✓ release links consistent at v0.8.14`. |
| Version bump / tag / push | `@Ahnaf-Code55` | **SKIPPED (held)** | Intentionally held per release rule — **`v0.9.0` is NOT released or tagged.** |
| Dependency security audit | `@TRahman2414` | **PASS** | `npm audit`: `0` total vulns in root, `frontend-upgrade/`, and `relay/`. |
| CSP / origin / relay gate tests | `@TRahman2414` | **PASS** | `security.test.mjs` inside `183/183` frontend tests; `events`, `relay` (incl. `envelope_gate_*`), `webhooks`, `secrets`, `bundle`, `router` tests inside `156/156` Rust lib tests. |
| Frontend tests & production build | `@rahat010122` | **PASS** | `npm --prefix frontend-upgrade test`: `183/183` passed; `vite build`: `✓ built in 5.24s`. |
| Live dark/light & narrow-width visual check | `@rahat010122` | **NOT RUN** | Requires live browser/app screenshots; PR body must attach `### Before`/`### After` or `no-visual-change`. |
| Evals self-check & parity suites | `@hsaif2208-a11y` | **PASS** | `run_evals.py self-check`: `6/6`; `verify_usage_traces.py`: `2/2`; `run_reflection_benchmark.py`: `10/10` (`100.0%` vs `0/10` baseline). |
| Post-release live app smoke | `@hsaif2208-a11y` | **NOT RUN** | `node automations/smoke-check.mjs`: `0 pass, 0 fail, 6 skip` (app not launched during CLI dry-run; earlier Windows live wave `52/54` recorded above). |
| QA-MATRIX sign-off row | `@hsaif2208-a11y` | **PASS** | Recorded under `Epic completion verification — Linux` in `docs/QA-MATRIX.md`. |
