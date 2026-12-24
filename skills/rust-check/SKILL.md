---
name: rust-check
description: Verify KOVA AGENT Rust/Tauri changes with cargo test, clippy, and ox-ctx checks before opening or merging a PR. Use when editing src-tauri/, Rust modules, Tauri IPC commands, or Cargo files.
---

# Rust Check

A fixed verification pass for backend/Tauri changes in `src-tauri/`.

## Inputs

- Repo root with `src-tauri/Cargo.toml`.
- The Rust files or IPC commands changed.

## Workflow

### 1. Compile and run tests

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

- Fix failures before moving on; do not claim a pass you did not run on the final diff.
- For parser/HTTP command tests, run the focused module first:

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib relay
cargo test --manifest-path src-tauri/Cargo.toml --lib webhooks
cargo test --manifest-path src-tauri/Cargo.toml --lib events
```

### 2. Clippy with warnings denied

```bash
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-deps -- -D warnings
```

Treat every warning as a failure.

### 3. Build the `ox-ctx` binary when context tools changed

```bash
cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
```

### 4. Check IPC registration

If a new Tauri command was added, confirm it is registered in `src-tauri/src/lib.rs` and documented in `docs/BACKEND-API.md`.

## Done When

- `cargo test`, `cargo clippy --all-targets --no-deps -- -D warnings`, and (when relevant) `cargo build --bin ox-ctx` exit 0.
- The PR body lists the exact commands run and their results.

## Safety

- Never edit `src-tauri/` files owned by another lane without coordinating in the issue/PR.
- Do not use `cargo fix` or `--allow-dirty` as a shortcut; commit deliberate changes.
