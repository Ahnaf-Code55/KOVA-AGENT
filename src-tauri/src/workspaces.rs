use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const MAX_WORKSPACES: usize = 32;
static WS_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
pub struct WorkspaceLock(Mutex<()>);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceKind {
    Company,
    Personal,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub kind: WorkspaceKind,
    pub hive_dir: String,
    pub created_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct WorkspaceStore {
    active_id: String,
    workspaces: Vec<Workspace>,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn valid_ws_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn store_path() -> Result<PathBuf, String> {
    let base = dirs::config_dir().ok_or_else(|| "Unable to locate config dir".to_string())?;
    Ok(base.join("kova-agent").join("workspaces.json"))
}

fn default_hive_dir_for(id: &str) -> Result<PathBuf, String> {
    let base = dirs::home_dir().ok_or_else(|| "Unable to locate home dir".to_string())?;
    Ok(base.join(".kova-agent").join("workspaces").join(id).join("hive"))
}

fn default_store() -> Result<WorkspaceStore, String> {
    let ts = now_epoch_ms();
    let company_dir = default_hive_dir_for("company")?;
    let personal_dir = default_hive_dir_for("personal")?;
    Ok(WorkspaceStore {
        active_id: "company".to_string(),
        workspaces: vec![
            Workspace {
                id: "company".to_string(),
                name: "Company".to_string(),
                kind: WorkspaceKind::Company,
                hive_dir: company_dir.to_string_lossy().to_string(),
                created_at: ts,
            },
            Workspace {
                id: "personal".to_string(),
                name: "Personal".to_string(),
                kind: WorkspaceKind::Personal,
                hive_dir: personal_dir.to_string_lossy().to_string(),
                created_at: ts,
            },
        ],
    })
}

fn read_store() -> Result<WorkspaceStore, String> {
    let path = store_path()?;
    if !path.exists() {
        return default_store();
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("Failed reading workspaces: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Invalid workspaces.json: {e}"))
}

fn write_store(store: &WorkspaceStore) -> Result<(), String> {
    let path = store_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }
    let raw =
        serde_json::to_string_pretty(store).map_err(|e| format!("serialize failed: {e}"))?;
    let seq = WS_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.tmp-{}-{seq}", std::process::id()));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp).map_err(|e| format!("temp open failed: {e}"))?;
    if let Err(e) = file.write_all(raw.as_bytes()).and_then(|_| file.sync_all()) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("temp write failed: {e}"));
    }
    drop(file);
    fs::rename(&tmp, &path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("rename failed: {e}")
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub active_id: String,
    pub active: Workspace,
    pub workspaces: Vec<Workspace>,
}

fn to_snapshot(store: WorkspaceStore) -> Result<WorkspaceSnapshot, String> {
    let active = store
        .workspaces
        .iter()
        .find(|w| w.id == store.active_id)
        .or_else(|| store.workspaces.first())
        .cloned()
        .ok_or_else(|| "workspaces store is empty".to_string())?;
    Ok(WorkspaceSnapshot {
        active_id: active.id.clone(),
        active,
        workspaces: store.workspaces,
    })
}

#[tauri::command]
pub fn workspace_list(lock: State<'_, WorkspaceLock>) -> Result<WorkspaceSnapshot, String> {
    let _g = lock.0.lock().map_err(|_| "workspace lock poisoned")?;
    to_snapshot(read_store()?)
}

#[tauri::command]
pub fn workspace_switch(
    lock: State<'_, WorkspaceLock>,
    id: String,
) -> Result<WorkspaceSnapshot, String> {
    if !valid_ws_id(&id) {
        return Err("invalid workspace id".to_string());
    }
    let _g = lock.0.lock().map_err(|_| "workspace lock poisoned")?;
    let mut store = read_store()?;
    if !store.workspaces.iter().any(|w| w.id == id) {
        return Err(format!("workspace not found: {id}"));
    }
    store.active_id = id;
    write_store(&store)?;
    to_snapshot(store)
}

#[tauri::command]
pub fn workspace_create(
    lock: State<'_, WorkspaceLock>,
    id: String,
    name: String,
    kind: WorkspaceKind,
) -> Result<WorkspaceSnapshot, String> {
    if !valid_ws_id(&id) {
        return Err("invalid workspace id (use letters, digits, -, _)".to_string());
    }
    let clean_name = name.trim();
    if clean_name.is_empty() || clean_name.chars().count() > 64 {
        return Err("workspace name must be 1-64 chars".to_string());
    }
    let _g = lock.0.lock().map_err(|_| "workspace lock poisoned")?;
    let mut store = read_store()?;
    if store.workspaces.len() >= MAX_WORKSPACES {
        return Err("workspace limit reached".to_string());
    }
    if store.workspaces.iter().any(|w| w.id == id) {
        return Err(format!("workspace already exists: {id}"));
    }
    let hive_dir = default_hive_dir_for(&id)?;
    fs::create_dir_all(&hive_dir).map_err(|e| format!("Failed creating workspace dir: {e}"))?;
    store.workspaces.push(Workspace {
        id: id.clone(),
        name: clean_name.to_string(),
        kind,
        hive_dir: hive_dir.to_string_lossy().to_string(),
        created_at: now_epoch_ms(),
    });
    store.active_id = id;
    write_store(&store)?;
    to_snapshot(store)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_workspaces_are_isolated() {
        let store = default_store().expect("default store");
        assert_eq!(store.workspaces.len(), 2);
        assert_ne!(store.workspaces[0].hive_dir, store.workspaces[1].hive_dir);
        assert_eq!(store.workspaces[0].kind, WorkspaceKind::Company);
        assert_eq!(store.workspaces[1].kind, WorkspaceKind::Personal);
    }

    #[test]
    fn workspace_id_validation_blocks_traversal() {
        assert!(valid_ws_id("company"));
        assert!(valid_ws_id("oqvian-hq_1"));
        assert!(!valid_ws_id("../escape"));
        assert!(!valid_ws_id("a/b"));
        assert!(!valid_ws_id(""));
    }
}
