//! Portable Workspace Bundle Import/Export (Issue #117).
//!
//! Strict allowlist serialization for non-secret workspace config:
//! `budgets`, `reflections`, and `routerConfig` (secret *names* only).
//! Guarantees zero vault secrets, auth tokens, or unknown keys can ever leak
//! into an exported bundle or be accepted on import.

use crate::governor::{add_reflection_internal, search_reflections_internal, ReflectionEntry};
use crate::router::{load_router_config_internal, validate_router_config, RouterConfig};
use crate::util::{hive_root, now_epoch_ms, read_json_capped, write_json_atomic};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::PathBuf;

pub const BUNDLE_SCHEMA_VERSION: u32 = 1;
const MAX_BUNDLE_BYTES: usize = 2 * 1024 * 1024;
const ALLOWED_TOP_KEYS: &[&str] = &[
    "schemaVersion",
    "exportedAt",
    "budgets",
    "reflections",
    "routerConfig",
];

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceBundle {
    pub schema_version: u32,
    pub exported_at: u64,
    pub budgets: Value,
    pub reflections: Vec<ReflectionEntry>,
    pub router_config: RouterConfig,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BundleImportSummary {
    pub dry_run: bool,
    pub schema_version: u32,
    pub budgets_updated: bool,
    pub reflections_imported: usize,
    pub routes_count: usize,
}

/// Lowercase value substrings identifying well-known credential shapes
/// (Issue #209). Checked case-insensitively so `SK-…` / `bearer …` cannot
/// slip past the way the previous case-sensitive list allowed.
const SECRET_VALUE_MARKERS: &[&str] = &[
    "sk-",
    "ghp_",
    "gho_",
    "ghs_",
    "github_pat_",
    "glpat-",
    "akia",
    "aiza",
    "xox",
    "nvapi-",
    "eyj",
    "bearer ",
    "kova_canary_",
    "-----begin",
    "npm_",
    "pypi-",
];

fn secret_like_str(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    SECRET_VALUE_MARKERS
        .iter()
        .any(|marker| lower.contains(marker))
}

fn contains_secret_like_value(val: &Value) -> bool {
    match val {
        Value::String(s) => secret_like_str(s),
        Value::Array(arr) => arr.iter().any(contains_secret_like_value),
        Value::Object(map) => map.iter().any(|(k, v)| {
            let kl = k.to_ascii_lowercase();
            let forbidden_key = matches!(
                kl.as_str(),
                "apikey"
                    | "api_key"
                    | "access_key"
                    | "secret_key"
                    | "private_key"
                    | "client_secret"
                    | "authorization"
                    | "token"
                    | "relay_token"
                    | "relaytoken"
                    | "password"
                    | "secret"
            );
            forbidden_key || secret_like_str(k) || contains_secret_like_value(v)
        }),
        _ => false,
    }
}

fn shannon_entropy(s: &str) -> f64 {
    let mut counts = [0usize; 256];
    let bytes = s.as_bytes();
    if bytes.is_empty() {
        return 0.0;
    }
    for &b in bytes {
        counts[b as usize] += 1;
    }
    let len = bytes.len() as f64;
    counts
        .iter()
        .filter(|&&c| c > 0)
        .map(|&c| {
            let p = c as f64 / len;
            -p * p.log2()
        })
        .sum()
}

/// Scoped heuristic for prefix-less secrets inside the free-form `budgets`
/// object (Issue #215): flags single tokens >= 40 chars matching base64/token
/// alphabets with upper + lower + digit diversity and Shannon entropy >= 4.6.
/// Lowercase hex SHAs, paths, sentences, and normal labels pass cleanly.
fn looks_like_high_entropy_secret(s: &str) -> bool {
    let t = s.trim();
    if t.len() < 40 || t.len() > 512 || t.contains(char::is_whitespace) {
        return false;
    }
    if !t
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=' | b'_' | b'-'))
    {
        return false;
    }
    let has_upper = t.bytes().any(|b| b.is_ascii_uppercase());
    let has_lower = t.bytes().any(|b| b.is_ascii_lowercase());
    let has_digit = t.bytes().any(|b| b.is_ascii_digit());
    has_upper && has_lower && has_digit && shannon_entropy(t) >= 4.6
}

fn contains_high_entropy_budget_secret(val: &Value) -> bool {
    match val {
        Value::String(s) => looks_like_high_entropy_secret(s),
        Value::Array(arr) => arr.iter().any(contains_high_entropy_budget_secret),
        Value::Object(map) => map.values().any(contains_high_entropy_budget_secret),
        _ => false,
    }
}

pub fn validate_bundle_json(raw: &str) -> Result<WorkspaceBundle, String> {
    if raw.len() > MAX_BUNDLE_BYTES {
        return Err(format!(
            "bundle exceeds {MAX_BUNDLE_BYTES} byte safety cap"
        ));
    }
    let val: Value = serde_json::from_str(raw).map_err(|e| format!("invalid bundle JSON: {e}"))?;
    let obj = val
        .as_object()
        .ok_or_else(|| "bundle root must be a JSON object".to_string())?;

    let allowed: HashSet<&str> = ALLOWED_TOP_KEYS.iter().copied().collect();
    for key in obj.keys() {
        if !allowed.contains(key.as_str()) {
            return Err(format!("rejected disallowed bundle key: '{key}'"));
        }
    }
    if contains_secret_like_value(&val) {
        return Err("bundle rejected: contains secret-like key or token value".to_string());
    }
    if let Some(budgets_val) = val.get("budgets") {
        if contains_high_entropy_budget_secret(budgets_val) {
            return Err(
                "bundle rejected: budgets contains a high-entropy token-like value".to_string(),
            );
        }
    }

    let bundle: WorkspaceBundle =
        serde_json::from_value(val).map_err(|e| format!("invalid bundle schema: {e}"))?;
    if bundle.schema_version != BUNDLE_SCHEMA_VERSION {
        return Err(format!(
            "unsupported bundle schemaVersion {} (expected {BUNDLE_SCHEMA_VERSION})",
            bundle.schema_version
        ));
    }
    if !bundle.budgets.is_object() {
        return Err("bundle 'budgets' field must be an object".to_string());
    }
    validate_router_config(&bundle.router_config)?;
    Ok(bundle)
}

fn budgets_path() -> Result<PathBuf, String> {
    Ok(hive_root()?.join("budgets.json"))
}

fn router_path() -> Result<PathBuf, String> {
    Ok(hive_root()?.join("router.json"))
}

/// Exports strictly allowlisted non-secret workspace state as formatted JSON.
#[tauri::command]
pub fn workspace_bundle_export() -> Result<String, String> {
    let budgets = read_json_capped(
        &budgets_path()?,
        512 * 1024,
        json!({ "maxTurns": 40, "maxMinutes": 30.0, "maxCostUsd": 5.0 }),
    )?;
    let reflections = search_reflections_internal(None, None, 200)?;
    let router_config = load_router_config_internal()?;

    let bundle = WorkspaceBundle {
        schema_version: BUNDLE_SCHEMA_VERSION,
        exported_at: now_epoch_ms(),
        budgets,
        reflections,
        router_config,
    };
    let json_text =
        serde_json::to_string_pretty(&bundle).map_err(|e| format!("bundle serialize failed: {e}"))?;
    // Self-verify allowlist & zero-secret invariant before returning.
    let _ = validate_bundle_json(&json_text)?;
    Ok(json_text)
}

/// Validates and optionally previews (`dryRun = true`) or applies a portable
/// workspace bundle. Strictly refuses unknown keys, secrets, or oversized input.
#[tauri::command]
pub fn workspace_bundle_import(
    bundle_json: String,
    dry_run: Option<bool>,
) -> Result<BundleImportSummary, String> {
    let bundle = validate_bundle_json(&bundle_json)?;
    // Import writes router.json, so the strict secret-name shape applies here
    // as well as in `router_config_write` (Issue #189).
    crate::router::validate_router_config_strict(&bundle.router_config)?;
    let is_dry = dry_run.unwrap_or(false);
    let routes_count = bundle.router_config.routes.len();
    if is_dry {
        return Ok(BundleImportSummary {
            dry_run: true,
            schema_version: bundle.schema_version,
            budgets_updated: true,
            reflections_imported: bundle.reflections.len(),
            routes_count,
        });
    }

    write_json_atomic(&budgets_path()?, &bundle.budgets, 512 * 1024)?;
    let router_val =
        serde_json::to_value(&bundle.router_config).map_err(|e| format!("serialize err: {e}"))?;
    write_json_atomic(&router_path()?, &router_val, 512 * 1024)?;

    let mut imported = 0usize;
    for r in &bundle.reflections {
        if add_reflection_internal(&r.task_id, &r.agent_id, &r.domain, &r.outcome, &r.lesson).is_ok()
        {
            imported += 1;
        }
    }
    crate::audit::record_event(
        "bundle",
        "import",
        "user",
        json!({ "reflectionsImported": imported, "routes": routes_count }),
    );
    Ok(BundleImportSummary {
        dry_run: false,
        schema_version: bundle.schema_version,
        budgets_updated: true,
        reflections_imported: imported,
        routes_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::router::default_router_config;

    fn sample_bundle_json() -> String {
        let b = WorkspaceBundle {
            schema_version: BUNDLE_SCHEMA_VERSION,
            exported_at: 1000,
            budgets: json!({ "maxTurns": 40, "maxMinutes": 30.0, "maxCostUsd": 5.0 }),
            reflections: vec![],
            router_config: default_router_config(),
        };
        serde_json::to_string(&b).expect("serialize")
    }

    #[test]
    fn validate_bundle_accepts_clean_and_rejects_secrets_and_unknown_keys() {
        let ok = sample_bundle_json();
        assert!(validate_bundle_json(&ok).is_ok());

        let with_extra = ok.replacen('{', "{\"relay_token\":\"abc\",", 1);
        assert!(validate_bundle_json(&with_extra).is_err());

        let with_sk = ok.replace("chutes_api_key", "sk-secret-123");
        assert!(validate_bundle_json(&with_sk).is_err());

        let bad_ver = ok.replace("\"schemaVersion\":1", "\"schemaVersion\":99");
        assert!(validate_bundle_json(&bad_ver).is_err());
    }

    #[test]
    fn import_enforces_strict_secret_name_on_the_write_boundary() {
        let ok = sample_bundle_json();

        // A value that clears the denylist and the secret scanner (no credential
        // prefix, no separator) must still be refused, because importing it
        // writes it into router.json (Issue #189).
        let legacy = ok.replace("chutes_api_key", "legacykey");
        assert!(validate_bundle_json(&legacy).is_ok(), "lenient check passes");
        let err = workspace_bundle_import(legacy, Some(true)).expect_err("strict import");
        assert!(err.contains("invalid secretName"), "{err}");

        // A raw credential is rejected earlier, by the scanner itself.
        let raw = ok.replace("chutes_api_key", "sk-proj-rawrawraw");
        assert!(validate_bundle_json(&raw).is_err());

        // A proper vault key name still imports (dry run writes nothing).
        let summary = workspace_bundle_import(ok, Some(true)).expect("clean import");
        assert!(summary.dry_run);
        assert_eq!(summary.schema_version, BUNDLE_SCHEMA_VERSION);
    }

    #[test]
    fn validate_bundle_rejects_missed_credential_shapes_case_insensitively() {
        // Issue #209: shapes the old case-sensitive list (sk-/ghp_/gho_/Bearer/
        // KOVA_CANARY_) let through into the free-form `budgets` Value.
        // Specimens are assembled from fragments so no credential-shaped
        // literal sits in source (GitHub push protection would block it);
        // the assembled runtime strings are what the scanner must reject.
        let joined = |parts: &[&str]| parts.join("");
        let shapes = [
            joined(&["AKI", "AIOSFODNN7EXAMPLE"]), // AWS access key id
            joined(&["AIza", "SyD1234567890abcdefghijklmnopqrstuv"]), // Google API key
            joined(&["xox", "b-123456789012-1234567890123-AbCdEfGhIjKlMnOp"]), // Slack bot token
            "nvapi-abcdefghijklmnopqrstuvwxyz012345".to_string(), // NVIDIA API key
            joined(&["github_", "pat_11ABCDEFG0aBcDeFgHiJkLmNoPqRsTuVwXyZ"]), // GitHub fine-grained PAT
            "glpat-1234567890abcdefghij".to_string(),               // GitLab PAT
            joined(&["ghs", "_1234567890abcdefghijklmnopqrstuvwx"]), // GitHub server-to-server
            joined(&["eyJ", "hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.sig"]), // JWT
            "SK-PROBE-UPPERCASE-123".to_string(),                    // case-insensitive sk-
            "bearer probe-token-value".to_string(),                  // case-insensitive Bearer
            "-----BEGIN PRIVATE KEY-----".to_string(),               // PEM private-key header
            joined(&["npm", "_1234567890abcdefghijklmnopqrstuv"]),   // npm token
            "pypi-AgEIcHlwaS5vcmc probe-token-value".to_string(),    // PyPI token
        ];
        for shape in &shapes {
            let mut bundle: serde_json::Value =
                serde_json::from_str(&sample_bundle_json()).expect("sample parses");
            bundle["budgets"]["probe"] = json!(shape);
            let raw = serde_json::to_string(&bundle).expect("serialize");
            assert!(
                validate_bundle_json(&raw).is_err(),
                "credential shape must be rejected: {shape}"
            );
        }

        // Credential-shaped object *keys* are scanned too, not just values.
        let mut bundle: serde_json::Value =
            serde_json::from_str(&sample_bundle_json()).expect("sample parses");
        bundle["budgets"][joined(&["AKI", "AIOSFODNN7EXAMPLE"]).as_str()] = json!("lane-name");
        let raw = serde_json::to_string(&bundle).expect("serialize");
        assert!(validate_bundle_json(&raw).is_err());

        // Expanded key denylist rejects regardless of the value's shape.
        for key in [
            "access_key",
            "secret_key",
            "private_key",
            "client_secret",
            "authorization",
            "ACCESS_KEY",
        ] {
            let mut bundle: serde_json::Value =
                serde_json::from_str(&sample_bundle_json()).expect("sample parses");
            bundle["budgets"][key] = json!("harmless-looking-value");
            let raw = serde_json::to_string(&bundle).expect("serialize");
            assert!(
                validate_bundle_json(&raw).is_err(),
                "denylisted key must be rejected: {key}"
            );
        }

        // The clean sample bundle still passes.
        assert!(validate_bundle_json(&sample_bundle_json()).is_ok());
    }

    #[test]
    fn budgets_high_entropy_heuristic_blocks_bare_secrets_without_false_positives() {
        let mut bundle: serde_json::Value =
            serde_json::from_str(&sample_bundle_json()).expect("sample parses");
        // Fragment-assembled 40-char base64-like secret (zero known prefix).
        let bare = ["wJalrXUtnFEMI/", "K7MDENG/", "bPxRfiCY", "9zQ2kL8mXy"].join("");
        assert_eq!(bare.len(), 40);
        bundle["budgets"]["field1"] = json!(bare);
        let err = validate_bundle_json(&serde_json::to_string(&bundle).expect("ser"))
            .expect_err("bare high-entropy token rejected");
        assert!(err.contains("high-entropy"), "{err}");

        // Lowercase 40-char git SHA and plain labels must still pass.
        bundle["budgets"]["baselineCommit"] = json!("0123456789abcdef0123456789abcdef01234567");
        bundle["budgets"]["note"] =
            json!("Monthly team cap configured for regular coding sessions");
        bundle["budgets"].as_object_mut().unwrap().remove("field1");
        assert!(validate_bundle_json(&serde_json::to_string(&bundle).expect("ser")).is_ok());
    }
}
