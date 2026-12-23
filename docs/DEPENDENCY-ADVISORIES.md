# Legacy Dependency Advisories (Issue #13)

> Last audited: **2026-12-23** against the updated lockfiles.
> Audit counts change over time as upstream advisories are published.

## Current Snapshot

| Scope | Total | Critical | High | Moderate | Low |
| --- | ---: | ---: | ---: | ---: | ---: |
| Root prod (`npm audit --omit=dev`) | **0** | **0** | 0 | 0 | 0 |
| Root full (`npm audit`) | **10** | **0** | 5 | 5 | 0 |
| `frontend-upgrade/` | **0** | **0** | **0** | **0** | **0** |

## Production findings addressed

The unused `localtunnel` dependency and its type declarations were removed. The application uses `tunnelmole` for its legacy tunnel features. `toml` was updated to 5.0.1 for both the direct dependency and the `tunnelmole` override. The direct dependency is also used by the Codex project trust configuration parser. The update addresses the four TOML advisories that affected versions through 5.0.0.

## Remaining Dev/Build Findings (10 — 5 high, 5 moderate)

| Chain | Count | Fix Status | Mitigation & Retirement Plan |
| --- | ---: | --- | --- |
| `electron-builder` (`@electron/osx-sign`, `@electron/universal`, `app-builder-lib`, `dmg-builder`, `electron-builder-squirrel-windows`, `minimatch`, `plist`, `semver`) | 9 | Breaking semver-major (`electron-builder@25.1.0`) | Build-time only (legacy Electron packaging). Not shipped at runtime. Retired automatically once Tauri (`src-tauri/`) replaces Electron packaging. |
| `tar` | 1 | Transitive | Build/install-time only; verify after retiring `electron-builder`. |

## Planned Resolution Path

1. Complete **#3 / #11 / #14** so `frontend-upgrade/` runs fully on the Tauri/Rust backend (`src-tauri/`).
2. Retire legacy `src/main/` and remove `tunnelmole`, `electron`, and `electron-builder` from root `package.json`.
3. Re-run `npm audit` and `cargo audit` to confirm clean baselines across both runtimes.
