use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::State;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Serializes read-modify-write updates to config.json.
#[derive(Default)]
pub struct ConfigLock(pub Mutex<()>);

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

/// Reads KOVA AGENT config JSON, returning `{}` only if the file does not exist.
/// Parse or I/O errors are propagated so a corrupted file is never silently wiped.
#[tauri::command]
pub fn config_read() -> Result<Value, String> {
    let path = config_path()?;
    if !path.exists() {
        return Ok(serde_json::json!({}));
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("Failed reading config: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Invalid config JSON: {e}"))
}

/// Atomically deep-merges `patch` into config.json via a unique temp file + sync + rename
/// under `ConfigLock`, with 0o700 dir / 0o600 file permissions on Unix.
#[tauri::command]
pub fn config_write(lock: State<'_, ConfigLock>, patch: Value) -> Result<Value, String> {
    let _guard = lock.0.lock().map_err(|_| "config lock poisoned")?;
    if !patch.is_object() {
        return Err("config_write expects a JSON object patch".to_string());
    }
    let path = config_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating config dir: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }

    let mut current = config_read()?;
    deep_merge(&mut current, &patch);

    let serialized = serde_json::to_string_pretty(&current)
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

    fs::rename(&tmp, &path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed replacing config: {e}")
    })?;

    Ok(current)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
}
