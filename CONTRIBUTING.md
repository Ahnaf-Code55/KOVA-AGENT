# Contributing to KOVA AGENT

Thank you for contributing to **KOVA AGENT** (by OQVIAN)!

## Team Lanes

| Lane | Paths |
| --- | --- |
| **Rust Backend & Harness** | `src-tauri/`, `docs/BACKEND-API.md` |
| **Frontend UI** | `frontend-upgrade/` |

## Before Opening a Pull Request

**Rust backend checks:**
```bash
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings
cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
```

**Frontend / links checks:**
```bash
npm run check:links
```

Keep changes focused, stay in your assigned lane, and bump versions by **`+0.0.1`** per release.
