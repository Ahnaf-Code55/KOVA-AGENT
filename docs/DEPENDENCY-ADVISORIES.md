# Dependency Advisories (Issue #13 — Retired)

> Final status after legacy Electron retirement: **2026-12-23**.
> Audit counts change over time as upstream advisories are published.

## Current Snapshot

| Scope | Total | Critical | High | Moderate | Low |
| --- | ---: | ---: | ---: | ---: | ---: |
| Root (`npm audit`, `--omit=dev`) | **0** | **0** | **0** | **0** | **0** |
| `frontend-upgrade/` (`npm audit`) | **0** | **0** | **0** | **0** | **0** |
| `relay/` (`npm audit`) | **0** | **0** | **0** | **0** | **0** |

## Resolution

Issue #13 tracked advisories in the legacy Electron application dependency chains (`localtunnel` → `axios`, `tunnelmole` → `toml`, `electron-builder` / `app-builder-lib`, and other build-only packages). Those paths were addressed in stages:

1. The unused `localtunnel` dependency was removed and `toml` was upgraded for both direct and transitive usage (PR #22).
2. The `app-builder-lib` semver override was updated to a fixed version (PR #23).
3. Legacy Electron packaging and root Electron dependencies were retired (PR #38), along with the legacy `src/main/` renderer (PR #36).
4. The last Electron preview dependency and `desktop.cjs` were removed from `frontend-upgrade/`.
5. The relay lockfile was refreshed to `ws` 8.23.4, clearing GHSA-37g9-w4hg-h9qr.

## Ongoing Hygiene

Run `npm audit` and `npm audit --omit=dev` in the repository root, `frontend-upgrade/`, and `relay/` after dependency changes. Keep new frontend dependencies minimal and review them in PRs alongside the CSP/capability checks in `frontend-upgrade/test/security.test.mjs`.
