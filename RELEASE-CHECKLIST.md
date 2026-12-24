# KOVA AGENT release checklist (Tauri v2)

KOVA AGENT ships native Tauri v2 desktop installers through
[`.github/workflows/release.yml`](.github/workflows/release.yml). Pushing a
`v*` tag builds Linux, Windows, and macOS installers and publishes them to the
tag's GitHub Release at:
`https://github.com/Ahnaf-Code55/KOVA-AGENT/releases/tag/vX.Y.Z`.

## 1. Bump the version on `main`

Use the next `+0.0.1` patch version (`v0.8.13` → `v0.8.14`).

- [ ] Update the version in:
  - `package.json` and `package-lock.json`
  - `src-tauri/Cargo.toml` and the `kova-agent` entry in `src-tauri/Cargo.lock`
  - `src-tauri/tauri.conf.json`
  - `RELEASE.md` heading + `Current release` line, and add the release notes
  - `README.md` badge/version references and other version banners called out by
    `grep -rn '<previous-version>' --exclude-dir=node_modules --exclude-dir=target .`
  - `docs/llms.txt` (`Current version:`), `docs/TEAM-ONBOARDING.md`,
    `src-tauri/README.md`, and `docs/kova-banner*.svg`
- [ ] `RELEASE.md` links `https://github.com/Ahnaf-Code55/KOVA-AGENT` and any
  `KOVA.AGENT` installer names it mentions carry the new version.
- [ ] No legacy Electron/Munder-Difflin artifacts or release URLs remain in
  `RELEASE.md`.

## 2. Run local gates

- [ ] `npm run check:links` passes **before** tagging. It checks `RELEASE.md`
  matches the `package.json` version, uses the KOVA repo URL, has no legacy
  Munder-Difflin references, and that any `KOVA.AGENT` asset names carry the
  current version; it also checks `docs/llms.txt`.
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml`
- [ ] `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings`
- [ ] `cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx`
- [ ] `npm --prefix frontend-upgrade test`
- [ ] `npm --prefix frontend-upgrade run build`
- [ ] Optional smoke pass on the desktop app: follow
  [`automations/E2E-SMOKE-CHECKLIST.md`](automations/E2E-SMOKE-CHECKLIST.md) and
  run `node automations/smoke-check.mjs`.
- [ ] Complete the cross-OS manual QA pass in
  [`docs/QA-MATRIX.md`](docs/QA-MATRIX.md) (Linux, Windows, macOS) and attach
  real pass/fail notes for the release tag.
- [ ] Commit the version bump, push `main`, and confirm CI is green on that
  commit.

## 3. Tag and publish installers

- [ ] Create an annotated tag on the release commit and push it:

  ```bash
  git tag -a vX.Y.Z -m "KOVA AGENT vX.Y.Z"
  git push origin vX.Y.Z
  ```

- [ ] Watch **Release Installers** on the tag (`gh run list --workflow release.yml`,
  then `gh run watch <run-id>`). Both `build-tauri` jobs (Linux, Windows, macOS)
  and `publish-release` must finish green.
- [ ] Confirm the release at
  `https://github.com/Ahnaf-Code55/KOVA-AGENT/releases/tag/vX.Y.Z` has all six
  installer types:
  - Linux: `.AppImage`, `.deb`, `.rpm`
  - Windows: `-setup.exe`, `.msi`
  - macOS: `.dmg`
- [ ] Confirm no `linuxdeploy*` helper files were uploaded as release assets.

## 4. Verify the live release

- [ ] `npm run check:links -- --live` passes **after** publishing. It fetches the
  GitHub release for `vX.Y.Z`, checks the release URL, requires the Linux/
  Windows/macOS installer types above, rejects stray `linuxdeploy*` assets, and
  HEADs every asset download URL for HTTP 200.
- [ ] Record the Release Installers run ID and asset list in the release notes
  or issue verification comment.

## Notes

- The Release Installers workflow runs on `v*` tags and uploads assets with
  `contents: write`; local builds use `cargo tauri build` after
  `npm --prefix frontend-upgrade ci && npm --prefix frontend-upgrade run build`.
- There is no Electron auto-updater in KOVA AGENT; users download the new
  installers from the GitHub Release.
