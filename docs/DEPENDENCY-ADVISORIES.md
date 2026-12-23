# Legacy Dependency Advisories (Issue #13)

> Last audited: **2026-12-23** against current lockfiles after PR #10 (`npm audit fix`).  
> Audit counts change over time as upstream advisories are published.

## Current Snapshot

| Scope | Total | Critical | High | Moderate | Low |
| --- | ---: | ---: | ---: | ---: | ---: |
| Root prod (`npm audit --omit=dev`) | **4** | **0** | 4 | 0 | 0 |
| Root full (`npm audit`) | **14** | **0** | 9 | 5 | 0 |
| `frontend-upgrade/` | **0** | **0** | **0** | **0** | **0** |

## Remaining Production Findings (4 high — Legacy Electron Only)

| Chain | Severity | Upstream Fix | Actual Exposure & Mitigation |
| --- | --- | --- | --- |
| `localtunnel` → `axios <=0.32.0` | high | Breaking downgrade (`localtunnel@1.8.3`) | Only used by optional legacy Electron tunnel helper in `src/main/`. **Not** compiled into the Rust/Tauri backend (`src-tauri/`). Mitigation: keep disabled unless explicitly invoked; remove with `src/main/` after #3/#14. |
| `tunnelmole` → `toml <=5.0.0` | high | None available | Only used by optional legacy Electron tunnel helper in `src/main/`. **Not** compiled into the Rust/Tauri backend. Mitigation: never parse untrusted external TOML; remove with `src/main/` after #3/#14. |

## Remaining Dev/Build Findings (10 — 5 high, 5 moderate)

| Chain | Count | Fix Status | Mitigation & Retirement Plan |
| --- | ---: | --- | --- |
| `electron-builder` (`@electron/osx-sign`, `@electron/universal`, `app-builder-lib`, `dmg-builder`, `electron-builder-squirrel-windows`, `minimatch`, `plist`, `semver`) | 9 | Breaking semver-major (`electron-builder@25.1.0`) | Build-time only (legacy Electron packaging). Not shipped at runtime. Retired automatically once Tauri (`src-tauri/`) replaces Electron packaging. |
| `tar` | 1 | Transitive | Build/install-time only; verify after retiring `electron-builder`. |

## Planned Resolution Path

1. Complete **#3 / #11 / #14** so `frontend-upgrade/` runs fully on the Tauri/Rust backend (`src-tauri/`).
2. Retire legacy `src/main/` and remove `localtunnel`, `tunnelmole`, `electron`, and `electron-builder` from root `package.json`.
3. Re-run `npm audit` and `cargo audit` to confirm clean baselines across both runtimes.
