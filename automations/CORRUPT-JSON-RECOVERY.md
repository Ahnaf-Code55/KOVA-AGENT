# Corrupt JSON State Recovery (Issue #141)

Owner: `@hsaif2208-a11y` · Test: [`corrupt-json-test.py`](corrupt-json-test.py) · Evidence: [`evidence/issue141-corrupt-json.json`](evidence/issue141-corrupt-json.json) (**24/24 PASS**, 2026-12-24)

## Question

If a hive JSON state file is truncated or corrupted, does the app **fail loudly with an actionable error**, or does it **silently reset data** to defaults?

## Answer (after this fix)

**It fails loudly and preserves the corrupt file.** Reads surface an actionable error (file path, reason, and recovery instruction: restore from backup or remove the file, then retry). Nothing overwrites or deletes the corrupt file during a failed read, so no silent data wipe happens. The only intentional fallbacks are a *missing* file (fresh install → documented defaults) and, for `budgets.json` only, a present-but-empty `{}` object (no budget data to lose → documented numeric defaults).

### Behavior by corruption type

Tested in a throwaway hive (via `harnessHome` config injection, backed up and restored) against the rebuilt `ox-ctx` MCP binary, which shares the Rust state readers with the Tauri app:

| Corruption | `budgets.json` | `reflections.json` | `breakers.json` |
| --- | --- | --- | --- |
| (a) Empty file (0 bytes) | **Error** — "file is empty (0 bytes); refusing to reset or overwrite it" | **Error** (same) | **Error** (unit-tested parser) |
| (b) Half-written JSON | **Error** — "Invalid JSON … EOF while parsing …; refusing to reset or overwrite it" | **Error** (same) | **Error** (unit-tested parser) |
| (c) Valid JSON, wrong root type (`[]`, `"oops"`, `42`, `null`) | **Error** — "expected object, got array/string/number/null" | **Error** (same) | **Error** (unit-tested parser) |
| (c2) Valid object, missing wrapper key (`{}`) | OK — documented defaults 40 turns / 30 min / $5 (no data lost) | **Error** — missing `"reflections"` field | **Error** — missing `"breakers"` field (unit-tested) |
| (c3) Wrong field types (`{"maxTurns":"many"}`, `{"breakers":[]}`, `{"reflections":{}}`) | **Error** — field must be a number | **Error** — field must be an array of entries | **Error** — field must be a breaker map |
| (d) 20 MB junk blob | **Error** — exceeds the 2 MiB cap, rejected before parsing | **Error** (same) | **Error** (unit-tested parser) |
| Missing file (fresh install) | OK — defaults | OK — empty list | OK — empty map |

In every error case the throwaway test verified the file's SHA-256 was **unchanged** after the failed reads and after a attempted write (`ox_reflect`), i.e. corrupt bytes are preserved for manual recovery instead of being silently replaced.

### Before this fix (what the test exposed)

| Corruption | Before | After |
| --- | --- | --- |
| Empty / half-written | Parse error surfaced for some readers, but budgets via `ox-ctx` returned defaults | Actionable error everywhere, file preserved |
| Valid JSON, wrong root type | **Silent reset** — `Value::get(..)` on a non-object yields `None`, so defaults/empty collections were substituted; a later write would overwrite the file | **Loud error** — root-shape validation (`require_json_object` / `required_json_field`) |
| 20 MB junk | Capped readers errored, but `ox-ctx` budget reader read the whole file unbounded | 2 MiB cap enforced in `ox-ctx` too, before parsing |

## Code changes

- **`src-tauri/src/util.rs`**
  - `read_json_capped`: empty/whitespace-only files, oversized files, and parse errors now return actionable errors that state the file is **not** reset/overwritten and how to recover (restore backup or remove file). Missing file still returns the caller fallback.
  - New `require_json_object` / `required_json_field` / `json_shape_name` helpers: valid JSON with the wrong root type or a missing wrapper field now errors instead of becoming defaults.
  - `hive_root()`: a corrupt `config.json` now propagates its error instead of silently falling back to the default hive (which would read/write the wrong state files). Missing config still means defaults.
- **`src-tauri/src/governor.rs`** — `breakers.json` / `reflections.json` / `budgets.json` parsers (`parse_breakers_value`, `parse_reflections_value`, `parse_budget_values`) validate root shape, wrapper key, entry shapes, and budget field types; unit test `corrupt_json_shapes_fail_loudly_instead_of_resetting`.
- **`src-tauri/src/harness.rs`** — same validation for `leases.json`, `handoffs.json`, `trusted-repos.json`; `harness_budget_read` requires an object and `harness_budget_write` refuses non-object payloads; the routine scheduler logs each distinct `routines.json` corruption once (instead of silently skipping every tick).
- **`src-tauri/src/evals.rs`** — `eval-history.json` requires the `runs` wrapper.
- **`src-tauri/src/features.rs`** — `routines.json` / `replay.json` reads validate object + array field shapes; writes refuse wrong-shape payloads; append preserves the existing loud errors with recovery guidance.
- **`src-tauri/src/bin/ox-ctx.rs`** — `ox_budget_status` now uses the shared `hive_root()` + capped reader (2 MiB) + object check instead of an unbounded whole-file read of a hardcoded path; `src-tauri/src/lib.rs` exposes `util` to the binary crate.
- **Already loud (verified, unchanged):** the OS-keychain/file secret vault (`secrets.rs`) rejects empty/wrong-type/oversized vault JSON with an error and never returns a reset vault as success.

## How to recover a corrupt state file (user-facing)

1. Note the exact error path shown (for example `~/.kova-agent/hive/budgets.json`).
2. **Back up the corrupt file** (rename it aside) so nothing is lost.
3. Either restore a known-good copy, or delete/rename the corrupt file and retry — the app will recreate documented defaults on next use.
4. Do not hand-edit a half-written file into a guessed shape; if you must repair it, validate it parses as JSON and matches the expected wrapper shape (`{"breakers": {...}}`, `{"reflections": [...]}`, `{"maxTurns": …, "maxMinutes": …, "maxCostUsd": …}`).

## Reproduce

```bash
cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx
cargo test --manifest-path src-tauri/Cargo.toml corrupt_json_shapes_fail_loudly_instead_of_resetting read_json_capped required_json_field
python automations/corrupt-json-test.py --report automations/evidence/issue141-corrupt-json.json
# summary: 24/24 pass (budgets + reflections via MCP, unchanged-file checks; breakers via Rust unit tests)
```

The script points `harnessHome` at a throwaway hive through the user's real `config.json` (backed up byte-for-byte and restored in a `finally`, including when the file did not exist before). It never prints the throwaway path into evidence (sanitized to `<throwaway-hive>`).
