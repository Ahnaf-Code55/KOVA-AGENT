use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const MAX_VAULT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_VAULT_ENTRIES: usize = 128;
const MAX_SECRET_BYTES: usize = 16 * 1024;

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
pub struct SecretVaultLock(Mutex<()>);

#[derive(Serialize, Deserialize, Clone)]
struct VaultEntry {
    value: String,
    updated_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretMeta {
    pub name: String,
    pub present: bool,
    pub updated_at: u64,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn valid_secret_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 96
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn vault_path() -> Result<PathBuf, String> {
    let base = dirs::config_dir().ok_or_else(|| "Unable to locate config dir".to_string())?;
    Ok(base.join("kova-agent").join("secrets.vault.json"))
}

fn read_vault(path: &PathBuf) -> Result<BTreeMap<String, VaultEntry>, String> {
    if !path.exists() {
        return Ok(BTreeMap::new());
    }
    let file = File::open(path).map_err(|e| format!("Failed opening secret vault: {e}"))?;
    let mut buf = Vec::new();
    file.take(MAX_VAULT_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed reading secret vault: {e}"))?;
    if buf.len() as u64 > MAX_VAULT_BYTES {
        return Err("Secret vault exceeds size limit".to_string());
    }
    serde_json::from_slice(&buf).map_err(|e| format!("Invalid secret vault JSON: {e}"))
}

fn write_vault(path: &PathBuf, map: &BTreeMap<String, VaultEntry>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating config dir: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(parent, fs::Permissions::from_mode(0o700))
                .map_err(|e| format!("Failed securing config dir perms: {e}"))?;
        }
    }
    let serialized =
        serde_json::to_string_pretty(map).map_err(|e| format!("Serialize vault error: {e}"))?;
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("tmp-{}-{seq}", std::process::id()));

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }

    let mut file = opts
        .open(&tmp)
        .map_err(|e| format!("Failed creating secure temp vault: {e}"))?;
    if let Err(e) = file.write_all(serialized.as_bytes()).and_then(|_| file.sync_all()) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Temp vault write failed: {e}"));
    }
    drop(file);

    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Vault atomic rename failed: {e}")
    })
}

/// Rust-only helper to read a secret value without ever exposing it over Tauri IPC.
pub(crate) fn read_secret_internal(name: &str) -> Option<String> {
    if !valid_secret_name(name) {
        return None;
    }
    let path = vault_path().ok()?;
    let map = read_vault(&path).ok()?;
    map.get(name)
        .map(|e| e.value.clone())
        .filter(|v| !v.is_empty())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretBackendInfo {
    pub backend: &'static str,
    pub permissions: &'static str,
    pub returns_values_to_renderer: bool,
    pub os_keychain_planned: bool,
}

#[tauri::command]
pub fn secrets_backend_info() -> SecretBackendInfo {
    SecretBackendInfo {
        backend: "file-vault",
        permissions: "0600 (unix) / user-config-dir",
        returns_values_to_renderer: false,
        os_keychain_planned: true,
    }
}

/// Lists secret metadata only — raw values are never returned to the renderer.
#[tauri::command]
pub fn secrets_list(lock: State<'_, SecretVaultLock>) -> Result<Vec<SecretMeta>, String> {
    let _guard = lock.0.lock().map_err(|_| "vault lock poisoned")?;
    let map = read_vault(&vault_path()?)?;
    Ok(map
        .into_iter()
        .map(|(name, entry)| SecretMeta {
            name,
            present: !entry.value.is_empty(),
            updated_at: entry.updated_at,
        })
        .collect())
}

#[tauri::command]
pub fn secrets_set(
    lock: State<'_, SecretVaultLock>,
    name: String,
    value: String,
) -> Result<SecretMeta, String> {
    if !valid_secret_name(&name) {
        return Err("Invalid secret name (use letters, digits, _, -, .)".to_string());
    }
    if value.is_empty() || value.len() > MAX_SECRET_BYTES {
        return Err("Secret value must be 1-16384 bytes".to_string());
    }
    let _guard = lock.0.lock().map_err(|_| "vault lock poisoned")?;
    let path = vault_path()?;
    let mut map = read_vault(&path)?;
    if !map.contains_key(&name) && map.len() >= MAX_VAULT_ENTRIES {
        return Err("Vault entry limit reached".to_string());
    }
    let ts = now_epoch_ms();
    map.insert(
        name.clone(),
        VaultEntry {
            value,
            updated_at: ts,
        },
    );
    write_vault(&path, &map)?;
    Ok(SecretMeta {
        name,
        present: true,
        updated_at: ts,
    })
}

#[tauri::command]
pub fn secrets_delete(lock: State<'_, SecretVaultLock>, name: String) -> Result<bool, String> {
    if !valid_secret_name(&name) {
        return Err("Invalid secret name".to_string());
    }
    let _guard = lock.0.lock().map_err(|_| "vault lock poisoned")?;
    let path = vault_path()?;
    let mut map = read_vault(&path)?;
    let removed = map.remove(&name).is_some();
    if removed {
        write_vault(&path, &map)?;
    }
    Ok(removed)
}
