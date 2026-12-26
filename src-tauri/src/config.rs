use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use tauri::State;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

const MAX_CONFIG_BYTES: u64 = 1024 * 1024;
const MAX_RELAY_SENDER_LEN: usize = 64;
const MAX_WORKSPACE_ID_LEN: usize = 64;
const MAX_TURNS_LIMIT: u32 = 200;
const MAX_MINUTES_LIMIT: u32 = 480;
const MAX_COST_USD_LIMIT: f64 = 1000.0;

const FORBIDDEN_SECRET_KEY_SUBSTRINGS: &[&str] = &[
    "apikey",
    "api_key",
    "access_key",
    "secret_key",
    "client_secret",
    "authorization",
    "token",
    "secret",
    "password",
    "credential",
    "privatekey",
    "private_key",
];

// Aligned with bundle.rs (Issue #209); checked lowercase after stripping
// invisible format chars and whitespace. `sk-`/`sk_` use a token-boundary check
// so ordinary words like "task-runner" or "desk-lead" are not rejected.
const FORBIDDEN_SECRET_MARKERS: &[&str] = &[
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "glpat-",
    "nvapi-",
    "xox",
    "aiza",
    "akia",
    "npm_",
    "pypi-",
    "kova_canary_",
    "-----begin",
    "beginprivatekey",
    "beginrsaprivatekey",
    "beginopensshprivatekey",
    "bearer",
];

/// Serializes read-modify-write updates to config.json.
#[derive(Default)]
pub struct ConfigLock(pub Mutex<()>);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[derive(Default)]
pub enum ThemeMode {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[derive(Default)]
pub enum NotificationSeverity {
    Info,
    #[default]
    Warn,
    Critical,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessSettings {
    pub max_turns: u32,
    pub max_minutes: u32,
    pub max_cost_usd: f64,
    pub auto_verify: bool,
    pub worktree_non_force_default: bool,
}

impl Default for HarnessSettings {
    fn default() -> Self {
        Self {
            max_turns: 40,
            max_minutes: 30,
            max_cost_usd: 5.0,
            auto_verify: true,
            worktree_non_force_default: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationSettings {
    pub enabled: bool,
    pub sound: bool,
    pub min_severity: NotificationSeverity,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            sound: false,
            min_severity: NotificationSeverity::Warn,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrivacySettings {
    pub redact_host_paths: bool,
    pub store_usage_metadata_only: bool,
}

impl Default for PrivacySettings {
    fn default() -> Self {
        Self {
            redact_host_paths: true,
            store_usage_metadata_only: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub theme: ThemeMode,
    pub reduced_motion: bool,
    pub sidebar_default_hidden: bool,
    pub show_floating_agent: bool,
    pub default_relay_sender: String,
    pub default_workspace_id: Option<String>,
    pub harness: HarnessSettings,
    pub notifications: NotificationSettings,
    pub privacy: PrivacySettings,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: ThemeMode::System,
            reduced_motion: false,
            sidebar_default_hidden: false,
            show_floating_agent: true,
            default_relay_sender: String::new(),
            default_workspace_id: None,
            harness: HarnessSettings::default(),
            notifications: NotificationSettings::default(),
            privacy: PrivacySettings::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsMeta {
    pub config_path: String,
    pub app_name: &'static str,
    pub app_version: &'static str,
    pub runtime: &'static str,
    pub os: &'static str,
    pub arch: &'static str,
    pub exists: bool,
    pub size_bytes: u64,
    pub updated_at_ms: Option<u64>,
}

/// Returns `<config_dir>/kova-agent/config.json`.
pub fn config_path() -> Result<PathBuf, String> {
    let base = dirs::config_dir().ok_or_else(|| "Unable to locate config directory".to_string())?;
    Ok(base.join("kova-agent").join("config.json"))
}

fn deep_merge(base: &mut Value, patch: &Value) {
    match (base, patch) {
        (Value::Object(b), Value::Object(p)) => {
            for (k, v) in p {
                if let Some(existing) = b.get_mut(k) {
                    if existing.is_object() && v.is_object() {
                        deep_merge(existing, v);
                        continue;
                    }
                }
                b.insert(k.clone(), v.clone());
            }
        }
        (b, p) => *b = p.clone(),
    }
}

fn read_config_from(path: &Path) -> Result<Value, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(json!({})),
        Err(e) => return Err(format!("Failed reading config metadata: {e}")),
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("Refusing to read config.json: expected a regular file".to_string());
    }
    if meta.len() > MAX_CONFIG_BYTES {
        return Err(format!(
            "Refusing to read config.json: file exceeds {MAX_CONFIG_BYTES} bytes"
        ));
    }
    let raw = fs::read_to_string(path).map_err(|e| format!("Failed reading config: {e}"))?;
    let parsed: Value =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid config JSON: {e}"))?;
    if !parsed.is_object() {
        return Err("Invalid config JSON: expected a top-level object".to_string());
    }
    Ok(parsed)
}

fn write_config_atomically(path: &Path, current: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating config dir: {e}"))?;
        let pmeta = fs::symlink_metadata(parent)
            .map_err(|e| format!("Failed reading config dir metadata: {e}"))?;
        if pmeta.file_type().is_symlink() || !pmeta.is_dir() {
            return Err("Refusing to write config.json: parent directory is invalid".to_string());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(parent, fs::Permissions::from_mode(0o700))
                .map_err(|e| format!("Failed securing config dir permissions: {e}"))?;
        }
    }

    let serialized = serde_json::to_string_pretty(current)
        .map_err(|e| format!("Failed serializing config: {e}"))?;
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.tmp-{}-{seq}", std::process::id()));

    {
        use std::io::Write;
        #[cfg(unix)]
        let mut f = {
            use std::os::unix::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&tmp)
                .map_err(|e| format!("Failed creating temp config: {e}"))?
        };
        #[cfg(not(unix))]
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| format!("Failed creating temp config: {e}"))?;

        if let Err(e) = f.write_all(serialized.as_bytes()).and_then(|_| f.sync_all()) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("Failed writing temp config: {e}"));
        }
    }

    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed replacing config: {e}")
    })
}

fn is_format_or_bidi_char(c: char) -> bool {
    matches!(
        c,
        '\u{200B}'..='\u{200F}'
            | '\u{2028}'..='\u{202F}'
            | '\u{2060}'..='\u{206F}'
            | '\u{FEFF}'
    )
}

fn normalize_for_secret_scan(value: &str) -> String {
    value
        .chars()
        .filter(|c| !is_format_or_bidi_char(*c) && !c.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect()
}

fn has_sk_prefix_token(value: &str) -> bool {
    let cleaned: String = value
        .chars()
        .filter(|c| !is_format_or_bidi_char(*c))
        .flat_map(char::to_lowercase)
        .collect();
    let bytes = cleaned.as_bytes();
    for (idx, _) in cleaned.match_indices("sk") {
        let prev_ok = idx == 0 || !bytes[idx - 1].is_ascii_alphanumeric();
        if !prev_ok {
            continue;
        }
        let rest = cleaned[idx + 2..].trim_start_matches(char::is_whitespace);
        if rest.starts_with('-') || rest.starts_with('_') {
            return true;
        }
    }
    false
}

fn looks_like_jwt_token(value: &str) -> bool {
    let cleaned: String = value
        .chars()
        .filter(|c| !is_format_or_bidi_char(*c))
        .collect();
    for tok in cleaned.split(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '-' | '_' | '.')) {
        if tok.len() >= 20 && tok.to_ascii_lowercase().starts_with("eyj") && tok.contains('.') {
            return true;
        }
    }
    false
}

fn contains_secret_marker(value: &str) -> bool {
    let compact = normalize_for_secret_scan(value);
    let lower_raw: String = value
        .chars()
        .filter(|c| !is_format_or_bidi_char(*c))
        .flat_map(char::to_lowercase)
        .collect();

    if has_sk_prefix_token(value) || looks_like_jwt_token(value) {
        return true;
    }
    for marker in FORBIDDEN_SECRET_MARKERS {
        if *marker == "bearer" {
            // Match "bearer <token>" with ASCII/Unicode whitespace separator.
            if lower_raw.split_whitespace().any(|tok| tok == "bearer")
                && lower_raw.split_whitespace().count() >= 2
            {
                return true;
            }
        } else if compact.contains(marker) {
            return true;
        }
    }
    false
}

fn is_forbidden_secret_key(key: &str) -> bool {
    let lower = normalize_for_secret_scan(key);
    FORBIDDEN_SECRET_KEY_SUBSTRINGS
        .iter()
        .any(|bad| lower.contains(bad))
}

pub(crate) fn guard_no_secrets(value: &Value) -> Result<(), String> {
    match value {
        Value::Object(map) => {
            for (key, item) in map {
                if is_forbidden_secret_key(key) {
                    return Err(
                        "Refusing to store a credential-named key in config.json. Save credentials in the Vault instead."
                            .to_string(),
                    );
                }
                guard_no_secrets(item)?;
            }
            Ok(())
        }
        Value::Array(items) => {
            for item in items {
                guard_no_secrets(item)?;
            }
            Ok(())
        }
        Value::String(s) => {
            if contains_secret_marker(s) {
                return Err(
                    "Refusing to store a value that looks like a secret or API key in config.json. Save credentials in the Vault instead."
                        .to_string(),
                );
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn valid_workspace_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_WORKSPACE_ID_LEN
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn expect_bool(key: &str, value: &Value) -> Result<bool, String> {
    value
        .as_bool()
        .ok_or_else(|| format!("{key} must be a boolean"))
}

fn expect_u32_range(key: &str, value: &Value, min: u32, max: u32) -> Result<u32, String> {
    let n = value
        .as_u64()
        .ok_or_else(|| format!("{key} must be an integer between {min} and {max}"))?;
    if n < u64::from(min) || n > u64::from(max) {
        return Err(format!("{key} must be between {min} and {max}"));
    }
    Ok(n as u32)
}

fn expect_f64_range(key: &str, value: &Value, min: f64, max: f64) -> Result<f64, String> {
    let n = value
        .as_f64()
        .ok_or_else(|| format!("{key} must be a number between {min} and {max}"))?;
    if !n.is_finite() || n < min || n > max {
        return Err(format!("{key} must be a finite number between {min} and {max}"));
    }
    let rounded = (n * 100.0).round() / 100.0;
    Ok(if rounded == 0.0 { 0.0 } else { rounded })
}

fn expect_object<'a>(key: &str, value: &'a Value) -> Result<&'a Map<String, Value>, String> {
    value
        .as_object()
        .ok_or_else(|| format!("{key} must be a JSON object"))
}

fn validate_settings(settings: &mut AppSettings) -> Result<(), String> {
    let sender = settings.default_relay_sender.trim().to_string();
    if sender.chars().count() > MAX_RELAY_SENDER_LEN {
        return Err(format!(
            "defaultRelaySender must be {MAX_RELAY_SENDER_LEN} characters or fewer"
        ));
    }
    if sender.chars().any(|c| c.is_control() || is_format_or_bidi_char(c)) {
        return Err("defaultRelaySender must not contain control or invisible format characters".to_string());
    }
    if contains_secret_marker(&sender) {
        return Err(
            "defaultRelaySender cannot contain a secret or API key marker".to_string(),
        );
    }
    settings.default_relay_sender = sender;

    if let Some(ref ws) = settings.default_workspace_id {
        let trimmed = ws.trim();
        if trimmed.is_empty() {
            settings.default_workspace_id = None;
        } else if !valid_workspace_id(trimmed) {
            return Err("defaultWorkspaceId must use 1-64 letters, digits, '-' or '_'".to_string());
        } else if contains_secret_marker(trimmed) {
            return Err("defaultWorkspaceId cannot contain a secret marker".to_string());
        } else {
            settings.default_workspace_id = Some(trimmed.to_string());
        }
    }

    if !(1..=MAX_TURNS_LIMIT).contains(&settings.harness.max_turns) {
        return Err(format!(
            "harness.maxTurns must be between 1 and {MAX_TURNS_LIMIT}"
        ));
    }
    if !(1..=MAX_MINUTES_LIMIT).contains(&settings.harness.max_minutes) {
        return Err(format!(
            "harness.maxMinutes must be between 1 and {MAX_MINUTES_LIMIT}"
        ));
    }
    if !settings.harness.max_cost_usd.is_finite()
        || settings.harness.max_cost_usd < 0.0
        || settings.harness.max_cost_usd > MAX_COST_USD_LIMIT
    {
        return Err(format!(
            "harness.maxCostUsd must be between 0 and {MAX_COST_USD_LIMIT}"
        ));
    }
    let rounded_cost = (settings.harness.max_cost_usd * 100.0).round() / 100.0;
    settings.harness.max_cost_usd = if rounded_cost == 0.0 { 0.0 } else { rounded_cost };
    Ok(())
}

fn parse_settings_from_root(root: &Value) -> Result<AppSettings, String> {
    let mut settings = match root.get("settings") {
        None | Some(Value::Null) => AppSettings::default(),
        Some(raw) => serde_json::from_value::<AppSettings>(raw.clone())
            .map_err(|e| format!("Invalid settings section in config.json: {e}"))?,
    };
    validate_settings(&mut settings)?;
    Ok(settings)
}

fn apply_settings_patch(current: &mut AppSettings, patch: &Value) -> Result<(), String> {
    let obj = expect_object("settings_update patch", patch)?;
    guard_no_secrets(patch)?;

    for (key, value) in obj {
        match key.as_str() {
            "theme" => {
                let s = value
                    .as_str()
                    .ok_or_else(|| "theme must be 'system', 'light', or 'dark'".to_string())?;
                current.theme = match s {
                    "system" => ThemeMode::System,
                    "light" => ThemeMode::Light,
                    "dark" => ThemeMode::Dark,
                    _ => return Err("theme must be 'system', 'light', or 'dark'".to_string()),
                };
            }
            "reducedMotion" => {
                current.reduced_motion = expect_bool("reducedMotion", value)?;
            }
            "sidebarDefaultHidden" => {
                current.sidebar_default_hidden = expect_bool("sidebarDefaultHidden", value)?;
            }
            "showFloatingAgent" => {
                current.show_floating_agent = expect_bool("showFloatingAgent", value)?;
            }
            "defaultRelaySender" => {
                let s = value
                    .as_str()
                    .ok_or_else(|| "defaultRelaySender must be a string".to_string())?;
                current.default_relay_sender = s.to_string();
            }
            "defaultWorkspaceId" => match value {
                Value::Null => current.default_workspace_id = None,
                Value::String(s) => {
                    let trimmed = s.trim();
                    current.default_workspace_id = if trimmed.is_empty() {
                        None
                    } else {
                        Some(trimmed.to_string())
                    };
                }
                _ => return Err("defaultWorkspaceId must be a string or null".to_string()),
            },
            "harness" => {
                let sub = expect_object("harness", value)?;
                for (hk, hv) in sub {
                    match hk.as_str() {
                        "maxTurns" => {
                            current.harness.max_turns =
                                expect_u32_range("harness.maxTurns", hv, 1, MAX_TURNS_LIMIT)?;
                        }
                        "maxMinutes" => {
                            current.harness.max_minutes =
                                expect_u32_range("harness.maxMinutes", hv, 1, MAX_MINUTES_LIMIT)?;
                        }
                        "maxCostUsd" => {
                            current.harness.max_cost_usd =
                                expect_f64_range("harness.maxCostUsd", hv, 0.0, MAX_COST_USD_LIMIT)?;
                        }
                        "autoVerify" => {
                            current.harness.auto_verify = expect_bool("harness.autoVerify", hv)?;
                        }
                        "worktreeNonForceDefault" => {
                            current.harness.worktree_non_force_default =
                                expect_bool("harness.worktreeNonForceDefault", hv)?;
                        }
                        other => {
                            let _ = other;
                            return Err("Unknown harness setting".to_string());
                        }
                    }
                }
            }
            "notifications" => {
                let sub = expect_object("notifications", value)?;
                for (nk, nv) in sub {
                    match nk.as_str() {
                        "enabled" => {
                            current.notifications.enabled =
                                expect_bool("notifications.enabled", nv)?;
                        }
                        "sound" => {
                            current.notifications.sound = expect_bool("notifications.sound", nv)?;
                        }
                        "minSeverity" => {
                            let s = nv.as_str().ok_or_else(|| {
                                "notifications.minSeverity must be 'info', 'warn', or 'critical'"
                                    .to_string()
                            })?;
                            current.notifications.min_severity = match s {
                                "info" => NotificationSeverity::Info,
                                "warn" => NotificationSeverity::Warn,
                                "critical" => NotificationSeverity::Critical,
                                _ => {
                                    return Err(
                                        "notifications.minSeverity must be 'info', 'warn', or 'critical'"
                                            .to_string(),
                                    )
                                }
                            };
                        }
                        other => {
                            let _ = other;
                            return Err("Unknown notification setting".to_string());
                        }
                    }
                }
            }
            "privacy" => {
                let sub = expect_object("privacy", value)?;
                for (pk, pv) in sub {
                    match pk.as_str() {
                        "redactHostPaths" => {
                            current.privacy.redact_host_paths =
                                expect_bool("privacy.redactHostPaths", pv)?;
                        }
                        "storeUsageMetadataOnly" => {
                            current.privacy.store_usage_metadata_only =
                                expect_bool("privacy.storeUsageMetadataOnly", pv)?;
                        }
                        other => {
                            let _ = other;
                            return Err("Unknown privacy setting".to_string());
                        }
                    }
                }
            }
            other => {
                let _ = other;
                return Err("Unknown setting field".to_string());
            }
        }
    }

    validate_settings(current)
}

fn get_settings_from(path: &Path) -> Result<AppSettings, String> {
    let root = read_config_from(path)?;
    parse_settings_from_root(&root)
}

fn update_settings_at(path: &Path, patch: &Value) -> Result<AppSettings, String> {
    let mut root = read_config_from(path)?;
    let mut settings = parse_settings_from_root(&root)?;
    apply_settings_patch(&mut settings, patch)?;
    let serialized = serde_json::to_value(&settings)
        .map_err(|e| format!("Failed serializing settings: {e}"))?;
    if let Some(obj) = root.as_object_mut() {
        obj.insert("settings".to_string(), serialized);
    }
    write_config_atomically(path, &root)?;
    Ok(settings)
}

fn reset_settings_at(path: &Path, section: Option<&str>) -> Result<AppSettings, String> {
    let mut root = read_config_from(path)?;
    let defaults = serde_json::to_value(AppSettings::default())
        .map_err(|e| format!("Failed serializing default settings: {e}"))?;
    let target = section.unwrap_or("all");

    let next_settings = if target == "all" {
        AppSettings::default()
    } else {
        // Patch the raw settings JSON before validating so a corrupted field in
        // the targeted section can always be reset back to defaults.
        let mut raw_settings = match root.get("settings") {
            Some(Value::Object(map)) => Value::Object(map.clone()),
            _ => defaults.clone(),
        };
        if let (Some(dst), Some(def)) = (raw_settings.as_object_mut(), defaults.as_object()) {
            match target {
                "general" => {
                    dst.insert("showFloatingAgent".to_string(), def["showFloatingAgent"].clone());
                    dst.insert("defaultRelaySender".to_string(), def["defaultRelaySender"].clone());
                }
                "appearance" => {
                    dst.insert("theme".to_string(), def["theme"].clone());
                    dst.insert("reducedMotion".to_string(), def["reducedMotion"].clone());
                    dst.insert(
                        "sidebarDefaultHidden".to_string(),
                        def["sidebarDefaultHidden"].clone(),
                    );
                }
                "workspaces" => {
                    dst.insert(
                        "defaultWorkspaceId".to_string(),
                        def["defaultWorkspaceId"].clone(),
                    );
                }
                "harness" => {
                    dst.insert("harness".to_string(), def["harness"].clone());
                }
                "notifications" => {
                    dst.insert("notifications".to_string(), def["notifications"].clone());
                }
                "privacy" => {
                    dst.insert("privacy".to_string(), def["privacy"].clone());
                }
                _ => {
                    return Err(
                        "Unknown settings section. Expected all, general, appearance, workspaces, harness, notifications, or privacy."
                            .to_string(),
                    );
                }
            }
        }
        let mut parsed: AppSettings = serde_json::from_value(raw_settings)
            .map_err(|e| format!("Invalid remaining settings in config.json: {e}"))?;
        validate_settings(&mut parsed)?;
        parsed
    };

    let serialized = serde_json::to_value(&next_settings)
        .map_err(|e| format!("Failed serializing settings: {e}"))?;
    if let Some(obj) = root.as_object_mut() {
        obj.insert("settings".to_string(), serialized);
    }
    write_config_atomically(path, &root)?;
    Ok(next_settings)
}

fn meta_from_path(path: &Path) -> SettingsMeta {
    let metadata = fs::symlink_metadata(path)
        .ok()
        .filter(|m| !m.file_type().is_symlink() && m.is_file());
    let exists = metadata.is_some();
    let size_bytes = metadata.as_ref().map(|m| m.len()).unwrap_or(0);
    let updated_at_ms = metadata
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);
    SettingsMeta {
        config_path: path.to_string_lossy().to_string(),
        app_name: "KOVA AGENT",
        app_version: env!("CARGO_PKG_VERSION"),
        runtime: "rust-tauri-v2",
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        exists,
        size_bytes,
        updated_at_ms,
    }
}

fn write_raw_config_at(path: &Path, patch: &Value) -> Result<Value, String> {
    let obj = expect_object("config_write patch", patch)?;
    if obj.contains_key("settings") {
        return Err(
            "Use settings_update or settings_reset to modify the typed settings section."
                .to_string(),
        );
    }
    guard_no_secrets(patch)?;
    let mut current = read_config_from(path)?;
    deep_merge(&mut current, patch);
    write_config_atomically(path, &current)?;
    Ok(current)
}

/// Reads KOVA AGENT config JSON, returning `{}` only if the file does not exist.
/// Parse or I/O errors are propagated so a corrupted file is never silently wiped.
#[tauri::command]
pub fn config_read() -> Result<Value, String> {
    let path = config_path()?;
    read_config_from(&path)
}

/// Atomically deep-merges `patch` into config.json via a unique temp file + sync + rename
/// under `ConfigLock`, with 0o700 dir / 0o600 file permissions on Unix.
#[tauri::command]
pub fn config_write(lock: State<'_, ConfigLock>, patch: Value) -> Result<Value, String> {
    let _guard = lock.0.lock().map_err(|_| "config lock poisoned")?;
    let path = config_path()?;
    write_raw_config_at(&path, &patch)
}

/// Returns validated typed settings merged with defaults.
#[tauri::command]
pub fn settings_get() -> Result<AppSettings, String> {
    let path = config_path()?;
    get_settings_from(&path)
}

/// Validates and atomically persists a partial update to typed app settings.
#[tauri::command]
pub fn settings_update(lock: State<'_, ConfigLock>, patch: Value) -> Result<AppSettings, String> {
    let _guard = lock.0.lock().map_err(|_| "config lock poisoned")?;
    let path = config_path()?;
    update_settings_at(&path, &patch)
}

/// Resets one settings section (or all typed settings) to defaults while preserving unrelated config keys.
#[tauri::command]
pub fn settings_reset(
    lock: State<'_, ConfigLock>,
    section: Option<String>,
) -> Result<AppSettings, String> {
    let _guard = lock.0.lock().map_err(|_| "config lock poisoned")?;
    let path = config_path()?;
    reset_settings_at(&path, section.as_deref())
}

/// Returns non-sensitive runtime and config-storage metadata for the Settings screen.
#[tauri::command]
pub fn settings_meta() -> Result<SettingsMeta, String> {
    let path = config_path()?;
    Ok(meta_from_path(&path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_config_path(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir()
            .join(format!("kova-config-test-{label}-{}-{nanos}-{seq}", std::process::id()))
            .join("config.json")
    }

    fn cleanup(path: &Path) {
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn deep_merge_preserves_siblings_and_overrides_leaves() {
        let mut base = json!({
            "theme": "dark",
            "harness": { "maxTurns": 40, "autoVerify": true }
        });
        let patch = json!({
            "harness": { "maxTurns": 20, "worktrees": true },
            "newKey": "ok"
        });
        deep_merge(&mut base, &patch);
        assert_eq!(base["theme"], "dark");
        assert_eq!(base["harness"]["maxTurns"], 20);
        assert_eq!(base["harness"]["autoVerify"], true);
        assert_eq!(base["harness"]["worktrees"], true);
        assert_eq!(base["newKey"], "ok");
    }

    #[test]
    fn settings_defaults_and_partial_patch_preserve_unrelated_keys() {
        let path = temp_config_path("partial");
        write_config_atomically(&path, &json!({ "customFlag": "keep-me" })).unwrap();

        let initial = get_settings_from(&path).unwrap();
        assert_eq!(initial, AppSettings::default());

        let updated = update_settings_at(
            &path,
            &json!({
                "theme": "dark",
                "defaultRelaySender": "  Ahnaf  ",
                "harness": { "maxTurns": 80, "maxCostUsd": 12.345 }
            }),
        )
        .unwrap();
        assert_eq!(updated.theme, ThemeMode::Dark);
        assert_eq!(updated.default_relay_sender, "Ahnaf");
        assert_eq!(updated.harness.max_turns, 80);
        assert_eq!(updated.harness.max_minutes, 30);
        assert!((updated.harness.max_cost_usd - 12.35).abs() < f64::EPSILON);

        let raw = read_config_from(&path).unwrap();
        assert_eq!(raw["customFlag"], "keep-me");
        assert_eq!(raw["settings"]["theme"], "dark");

        cleanup(&path);
    }

    #[test]
    fn settings_rejects_invalid_enums_bounds_unknown_fields_and_secrets() {
        let path = temp_config_path("invalid");
        assert!(update_settings_at(&path, &json!({ "theme": "neon" })).is_err());
        assert!(update_settings_at(&path, &json!({ "harness": { "maxTurns": 0 } })).is_err());
        assert!(update_settings_at(&path, &json!({ "harness": { "maxTurns": 201 } })).is_err());
        assert!(update_settings_at(&path, &json!({ "harness": { "maxCostUsd": 9999 } })).is_err());
        assert!(update_settings_at(&path, &json!({ "defaultWorkspaceId": "../escape" })).is_err());
        assert!(update_settings_at(&path, &json!({ "unknownField": true })).is_err());
        assert!(update_settings_at(&path, &json!({ "harness": { "bogus": 1 } })).is_err());
        assert!(update_settings_at(&path, &json!({ "apiKey": "plain-secret" })).is_err());
        assert!(update_settings_at(&path, &json!({ "defaultRelaySender": "sk-proj-123456" })).is_err());
        assert!(update_settings_at(&path, &json!({ "defaultRelaySender": "ghp_abcdef" })).is_err());
        assert!(update_settings_at(&path, &json!({ "defaultRelaySender": "line1\nline2" })).is_err());
        assert!(!path.exists());
        cleanup(&path);
    }

    #[test]
    fn settings_reset_supports_single_section_and_all() {
        let path = temp_config_path("reset");
        write_config_atomically(&path, &json!({ "keepTopLevel": 42 })).unwrap();

        update_settings_at(
            &path,
            &json!({
                "theme": "light",
                "showFloatingAgent": false,
                "harness": { "maxTurns": 15, "autoVerify": false },
                "notifications": { "sound": true, "minSeverity": "critical" }
            }),
        )
        .unwrap();

        let after_harness = reset_settings_at(&path, Some("harness")).unwrap();
        assert_eq!(after_harness.harness, HarnessSettings::default());
        assert_eq!(after_harness.theme, ThemeMode::Light);
        assert!(after_harness.notifications.sound);

        assert!(reset_settings_at(&path, Some("nonexistent")).is_err());

        let after_all = reset_settings_at(&path, None).unwrap();
        assert_eq!(after_all, AppSettings::default());
        let raw = read_config_from(&path).unwrap();
        assert_eq!(raw["keepTopLevel"], 42);
        cleanup(&path);
    }

    #[test]
    fn corrupt_config_json_returns_error_without_wiping() {
        let path = temp_config_path("corrupt");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "{not-valid-json").unwrap();

        assert!(get_settings_from(&path).is_err());
        assert!(update_settings_at(&path, &json!({ "theme": "dark" })).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{not-valid-json");
        cleanup(&path);
    }

    #[test]
    fn meta_reports_missing_and_existing_file() {
        let path = temp_config_path("meta");
        let missing = meta_from_path(&path);
        assert!(!missing.exists);
        assert_eq!(missing.size_bytes, 0);
        assert_eq!(missing.updated_at_ms, None);

        update_settings_at(&path, &json!({ "reducedMotion": true })).unwrap();
        let present = meta_from_path(&path);
        assert!(present.exists);
        assert!(present.size_bytes > 0);
        assert!(present.updated_at_ms.is_some());
        assert_eq!(present.runtime, "rust-tauri-v2");
        cleanup(&path);
    }

    #[cfg(unix)]
    #[test]
    fn saved_config_uses_private_file_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let path = temp_config_path("perms");
        update_settings_at(&path, &json!({ "theme": "dark" })).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        cleanup(&path);
    }

    #[test]
    fn secret_guard_blocks_case_bidi_and_raw_config_write_bypasses() {
        let path = temp_config_path("guard");
        // Benign words containing "sk-" must NOT be falsely rejected.
        let ok = update_settings_at(&path, &json!({ "defaultRelaySender": "task-runner" })).unwrap();
        assert_eq!(ok.default_relay_sender, "task-runner");
        let ok2 = update_settings_at(&path, &json!({ "defaultRelaySender": "desk-lead" })).unwrap();
        assert_eq!(ok2.default_relay_sender, "desk-lead");

        // Secret shapes with case/bidi/whitespace bypass attempts must be rejected.
        for bad in [
            "SK-proj-123456",
            "sk\u{200b}-proj-123",
            "sk -proj-123",
            "bearer abc123",
            "github_pat_abc",
            "glpat-abc",
            "nvapi-abc",
            "npm_abc",
            "pypi-abc",
            "-----BEGIN PRIVATE KEY-----",
            "name\u{202e}spoof",
        ] {
            assert!(
                update_settings_at(&path, &json!({ "defaultRelaySender": bad })).is_err(),
                "expected rejection for {bad:?}"
            );
        }

        // Raw config_write cannot bypass typed settings or sneak secrets.
        assert!(write_raw_config_at(&path, &json!({ "settings": { "theme": "neon" } })).is_err());
        assert!(write_raw_config_at(&path, &json!({ "client_secret": "x" })).is_err());
        assert!(write_raw_config_at(&path, &json!({ "nested": { "token": "abc" } })).is_err());
        let saved_raw = write_raw_config_at(&path, &json!({ "customFlag": "safe" })).unwrap();
        assert_eq!(saved_raw["customFlag"], "safe");

        // -0.0 normalizes cleanly to 0.0.
        let zero = update_settings_at(&path, &json!({ "harness": { "maxCostUsd": -0.0 } })).unwrap();
        assert!(zero.harness.max_cost_usd.is_sign_positive());

        // Real JWT tokens are rejected while ordinary text like "hey john" passes.
        assert!(contains_secret_marker("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig"));
        assert!(!contains_secret_marker("hey john"));
        assert!(guard_no_secrets(&json!({ "note": "hey john" })).is_ok());

        cleanup(&path);
    }

    #[test]
    fn section_reset_recovers_corrupted_targeted_section() {
        let path = temp_config_path("recover");
        write_config_atomically(
            &path,
            &json!({
                "keep": true,
                "settings": {
                    "theme": "dark",
                    "defaultRelaySender": "bad\nvalue"
                }
            }),
        )
        .unwrap();
        let recovered = reset_settings_at(&path, Some("general")).unwrap();
        assert_eq!(recovered.default_relay_sender, "");
        assert_eq!(recovered.theme, ThemeMode::Dark);
        let raw = read_config_from(&path).unwrap();
        assert_eq!(raw["keep"], true);
        cleanup(&path);
    }
}
