# Release Playbook — cutting a KOVA AGENT release in ~10 minutes

> Status: `@Ahnaf-Code55`'s section (Issue #110 backend/release slice) is complete below.
> Teammate sections are ready to merge cleanly with PR #210 (`@hsaif2208-a11y`).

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

## @TRahman2414 — pre-release security checklist (pending owner entries)

Topics assigned in Issue #110: CSP, origin allowlist, `npm audit` = 0, no secrets tracked.

## @rahat010122 — pre-release frontend checklist (pending owner entries)

Topics assigned in Issue #110: `npm --prefix frontend-upgrade run build`,
`npm --prefix frontend-upgrade test`, light/dark visual check.

## @hsaif2208-a11y — post-release smoke (see PR #210)

Post-release smoke checklist lives in PR #210 (`docs/QA-MATRIX.md` + `automations/smoke-check.mjs`).
