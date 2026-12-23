# Legacy Dependency Advisories (Issue #13)

> Last audited: **2026-12-23** against the updated lockfiles.
> Audit counts change over time as upstream advisories are published.

## Current Snapshot

| Scope | Total | Critical | High | Moderate | Low |
| --- | ---: | ---: | ---: | ---: | ---: |
| Root prod (`npm audit --omit=dev`) | **0** | **0** | 0 | 0 | 0 |
| Root full (`npm audit`) | **9** | **0** | 5 | 4 | 0 |
| `frontend-upgrade/` | **0** | **0** | **0** | **0** | **0** |

## Production findings addressed

The unused `localtunnel` dependency and its type declarations were removed. The application uses `tunnelmole` for its legacy tunnel features. `toml` was updated to 5.0.1 for both the direct dependency and the `tunnelmole` override. The direct dependency is also used by the Codex project trust configuration parser. The update addresses the four TOML advisories that affected versions through 5.0.0.

The `app-builder-lib` override uses `semver` 7.8.6 to address its range-parsing advisory.

## Remaining Dev/Build Findings (9 — 5 high, 4 moderate)

| Chain | Count | Fix Status | Mitigation & Retirement Plan |
| --- | ---: | --- | --- |
| `electron-builder` (`@electron/osx-sign`, `@electron/universal`, `app-builder-lib`, `dmg-builder`, `electron-builder-squirrel-windows`, `minimatch`, `plist`) | 8 | Breaking semver-major (`electron-builder@25.1.0`) | Build-time only (legacy Electron packaging). Not shipped at runtime. Remove these dependencies when legacy Electron packaging is retired. |
| `tar` | 1 | Transitive | Build/install-time only. `node-gyp` also brings this through `@electron/rebuild`; review both paths when retiring the legacy build. |

## Planned Resolution Path

1. Complete **#3 / #11 / #14** so `frontend-upgrade/` runs fully on the Tauri/Rust backend (`src-tauri/`).
2. Retire legacy `src/main/` and review `tunnelmole`, `electron`, `electron-builder`, `@electron/rebuild`, and their scripts for removal from root `package.json`.
3. Re-run `npm audit` and `cargo audit` to confirm clean baselines across both runtimes.
