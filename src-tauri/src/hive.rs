use crate::util::{hive_root, write_json_atomic};
use serde_json::Value;
use std::fs::File;
use std::io::Read;
use std::path::PathBuf;

const MAX_BOARD_BYTES: u64 = 2 * 1024 * 1024;
const MAX_TASK_BYTES: u64 = 5 * 1024 * 1024;

fn valid_agent_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn read_capped(path: &PathBuf, limit: u64) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("Failed opening {}: {e}", path.display()))?;
    let mut buf = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed reading {}: {e}", path.display()))?;
    if buf.len() as u64 > limit {
        return Err(format!("File exceeds {} byte limit", limit));
    }
    Ok(String::from_utf8_lossy(&buf).to_string())
}

/// Returns all agent entries from `registry.json` preserving full metadata fields.
#[tauri::command]
pub fn hive_list_agents() -> Result<Vec<Value>, String> {
    let registry_path = hive_root()?.join("registry.json");
    if !registry_path.exists() {
        return Ok(Vec::new());
    }
    let raw = read_capped(&registry_path, MAX_BOARD_BYTES)?;
    let val: Value =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid registry.json: {e}"))?;

    let mut out = Vec::new();
    match val.get("agents") {
        Some(Value::Array(arr)) => {
            for item in arr {
                if item.is_object() {
                    out.push(item.clone());
                }
            }
        }
        Some(Value::Object(map)) => {
            for (key, item) in map {
                if let Some(obj) = item.as_object() {
                    let mut cloned = obj.clone();
                    cloned
                        .entry("id".to_string())
                        .or_insert_with(|| Value::String(key.clone()));
                    out.push(Value::Object(cloned));
                }
            }
        }
        _ => {}
    }
    Ok(out)
}

#[tauri::command]
pub fn hive_board() -> Result<String, String> {
    let board_path = hive_root()?.join("BOARD.md");
    if !board_path.exists() {
        return Ok(String::new());
    }
    read_capped(&board_path, MAX_BOARD_BYTES)
}

/// Reads `<hive>/agents/<id>/memory.md` (and optional `handoff.md`).
#[tauri::command]
pub fn hive_read_memory(agent_id: String) -> Result<String, String> {
    if !valid_agent_id(&agent_id) {
        return Err("invalid agent id".to_string());
    }
    let path = hive_root()?.join("agents").join(&agent_id).join("memory.md");
    if !path.exists() {
        return Ok(String::new());
    }
    read_capped(&path, MAX_BOARD_BYTES)
}

/// Reads `<hive>/tasks.json`, returning `{ tasks: [] }` when missing.
#[tauri::command]
pub fn hive_read_tasks() -> Result<Value, String> {
    let path = hive_root()?.join("tasks.json");
    if !path.exists() {
        return Ok(serde_json::json!({ "tasks": [] }));
    }
    let raw = read_capped(&path, MAX_TASK_BYTES)?;
    serde_json::from_str(&raw).map_err(|e| format!("Invalid tasks.json: {e}"))
}

/// Atomically writes `<hive>/tasks.json`.
#[tauri::command]
pub fn hive_write_tasks(payload: Value) -> Result<Value, String> {
    let path = hive_root()?.join("tasks.json");
    write_json_atomic(&path, &payload, MAX_TASK_BYTES)?;
    Ok(payload)
}

/// Ensures `<hive>` directory tree exists (used by onboarding Finish step).
#[tauri::command]
pub fn ensure_harness_home() -> Result<Value, String> {
    let root = hive_root()?;
    let created = !root.exists();
    let agents_dir = root.join("agents");
    std::fs::create_dir_all(&agents_dir).map_err(|e| {
        format!(
            "failed creating harness home at '{}' ({e}) — check directory permissions or update harnessHome in config.json",
            agents_dir.display()
        )
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700));
    }
    Ok(serde_json::json!({
        "ok": true,
        "path": root.to_string_lossy().to_string(),
        "created": created
    }))
}

#[tauri::command]
pub fn hive_health() -> Value {
    let root = hive_root().ok();
    serde_json::json!({
        "ok": true,
        "backend": "rust",
        "version": env!("CARGO_PKG_VERSION"),
        "hiveRoot": root.map(|p| p.to_string_lossy().to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_agent_id_blocks_traversal() {
        assert!(valid_agent_id("agent-01_core"));
        assert!(!valid_agent_id(""));
        assert!(!valid_agent_id("../secret"));
        assert!(!valid_agent_id("a/b"));
        assert!(!valid_agent_id(&"x".repeat(129)));
    }
}
