use crate::util::now_epoch_ms;
use serde::Serialize;
use serde_json::json;
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

static CP_SEQ: AtomicU64 = AtomicU64::new(1);
const REF_PREFIX: &str = "refs/kova-checkpoints/";

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointInfo {
    pub id: String,
    pub commit: String,
    pub label: String,
    pub created_at: u64,
}

fn valid_cp_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn resolve_git_dir(repo_cwd: Option<String>) -> Result<std::path::PathBuf, String> {
    let raw = repo_cwd
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "repo_cwd is required".to_string())?;
    let p = fs::canonicalize(&raw).map_err(|e| format!("invalid repo_cwd: {e}"))?;
    if !p.is_dir() {
        return Err("repo_cwd is not a directory".to_string());
    }
    Ok(p)
}

fn current_head(dir: &Path) -> Result<String, String> {
    let out = Command::new("git")
        .args(["rev-parse", "HEAD"])
        .current_dir(dir)
        .output()
        .map_err(|e| format!("git rev-parse failed: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn resolve_snapshot_commit(stash_out: &std::process::Output, dir: &Path) -> Result<String, String> {
    if !stash_out.status.success() {
        let stderr = String::from_utf8_lossy(&stash_out.stderr).trim().to_string();
        let code = stash_out
            .status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "signal".to_string());
        return if stderr.is_empty() {
            Err(format!("git stash create failed with exit {code}"))
        } else {
            Err(format!("git stash create failed (exit {code}): {stderr}"))
        };
    }
    let s = String::from_utf8_lossy(&stash_out.stdout).trim().to_string();
    if s.is_empty() {
        current_head(dir)
    } else {
        Ok(s)
    }
}

/// Creates a lightweight git snapshot ref under `refs/kova-checkpoints/<id>`
/// without polluting the branch's commit log.
/// Captures staged and unstaged **tracked** changes only; untracked files are
/// not included and are left untouched by `checkpoint_restore`.
#[tauri::command]
pub fn checkpoint_save(label: Option<String>, repo_cwd: Option<String>) -> Result<CheckpointInfo, String> {
    let dir = resolve_git_dir(repo_cwd)?;
    let ts = now_epoch_ms();
    let seq = CP_SEQ.fetch_add(1, Ordering::Relaxed);
    let id = format!("cp-{ts}-{seq}");
    let clean_label: String = label
        .unwrap_or_else(|| "snapshot".to_string())
        .trim()
        .chars()
        .take(80)
        .collect();

    // `git stash create` captures staged + unstaged tracked edits as a dangling commit
    // without modifying the working tree or stash list. Only fall back to HEAD when
    // the command succeeds with empty stdout (clean tracked working tree).
    let stash_out = Command::new("git")
        .args(["stash", "create", &clean_label])
        .current_dir(&dir)
        .output()
        .map_err(|e| format!("git stash create failed: {e}"))?;
    let commit = resolve_snapshot_commit(&stash_out, &dir)?;

    let ref_name = format!("{REF_PREFIX}{id}");
    let upd = Command::new("git")
        .args(["update-ref", &ref_name, &commit])
        .current_dir(&dir)
        .output()
        .map_err(|e| format!("git update-ref failed: {e}"))?;
    if !upd.status.success() {
        return Err(String::from_utf8_lossy(&upd.stderr).trim().to_string());
    }

    crate::audit::record_event(
        "checkpoint",
        "save",
        "system",
        json!({ "id": id, "label": clean_label, "commit": commit }),
    );
    Ok(CheckpointInfo {
        id,
        commit,
        label: clean_label,
        created_at: ts,
    })
}

/// Lists saved checkpoints newest-first.
#[tauri::command]
pub fn checkpoint_list(repo_cwd: Option<String>) -> Result<Vec<CheckpointInfo>, String> {
    let dir = resolve_git_dir(repo_cwd)?;
    let out = Command::new("git")
        .args([
            "for-each-ref",
            "--format=%(refname)|%(objectname)|%(creatordate:unix)|%(contents:subject)",
            REF_PREFIX,
        ])
        .current_dir(&dir)
        .output()
        .map_err(|e| format!("git for-each-ref failed: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let mut items = Vec::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let mut parts = line.splitn(4, '|');
        let ref_short = parts.next().unwrap_or("").trim_start_matches(REF_PREFIX);
        let commit = parts.next().unwrap_or("");
        let unix_s = parts.next().unwrap_or("0").parse::<u64>().unwrap_or(0);
        let subj = parts.next().unwrap_or("snapshot");
        if !ref_short.is_empty() && !commit.is_empty() {
            items.push(CheckpointInfo {
                id: ref_short.to_string(),
                commit: commit.to_string(),
                label: subj.to_string(),
                created_at: unix_s * 1000,
            });
        }
    }
    items.sort_by(|a, b| b.id.cmp(&a.id));
    Ok(items)
}

/// Restores tracked files to the exact state stored in checkpoint `id`.
#[tauri::command]
pub fn checkpoint_restore(id: String, repo_cwd: Option<String>) -> Result<String, String> {
    if !valid_cp_id(&id) {
        return Err("invalid checkpoint id".to_string());
    }
    let dir = resolve_git_dir(repo_cwd)?;
    let ref_name = format!("{REF_PREFIX}{id}");
    let out = Command::new("git")
        .args(["checkout", &ref_name, "--", "."])
        .current_dir(&dir)
        .output()
        .map_err(|e| format!("git checkout restore failed: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    crate::audit::record_event("checkpoint", "restore", "user", json!({ "id": id }));
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_cp_id_blocks_traversal() {
        assert!(valid_cp_id("cp-123-1"));
        assert!(!valid_cp_id("../bad"));
        assert!(!valid_cp_id("a/b"));
        assert!(!valid_cp_id(""));
    }

    #[test]
    fn checkpoint_save_list_and_restore_round_trip() {
        let dir = std::env::temp_dir().join(format!("kova-cp-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("mkdir");
        let run = |args: &[&str]| {
            let status = Command::new("git")
                .args(args)
                .current_dir(&dir)
                .status()
                .expect("git spawn");
            assert!(status.success(), "git {args:?} failed");
        };
        run(&["init", "-q"]);
        run(&["config", "user.email", "test@kova.local"]);
        run(&["config", "user.name", "KOVA Test"]);
        let file = dir.join("note.txt");
        fs::write(&file, "original\n").expect("write original");
        run(&["add", "note.txt"]);
        run(&["commit", "-q", "-m", "initial"]);

        let head = current_head(&dir).expect("head");
        fs::write(&file, "snapshot-state\n").expect("write snapshot");
        let untracked = dir.join("untracked.txt");
        fs::write(&untracked, "keep-me\n").expect("write untracked");

        let cp = checkpoint_save(Some("before-risky".into()), Some(dir.to_string_lossy().to_string()))
            .expect("save checkpoint");
        assert_ne!(cp.commit, head, "modified tracked file must create a snapshot commit");
        let list = checkpoint_list(Some(dir.to_string_lossy().to_string())).expect("list");
        assert!(list.iter().any(|c| c.id == cp.id));

        fs::write(&file, "corrupted\n").expect("overwrite");
        checkpoint_restore(cp.id.clone(), Some(dir.to_string_lossy().to_string())).expect("restore");
        assert_eq!(fs::read_to_string(&file).expect("read restored"), "snapshot-state\n");
        assert_eq!(fs::read_to_string(&untracked).expect("read untracked"), "keep-me\n");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn checkpoint_save_clean_repo_snapshots_head() {
        let dir = std::env::temp_dir().join(format!("kova-cp-clean-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("mkdir");
        let run = |args: &[&str]| {
            let status = Command::new("git")
                .args(args)
                .current_dir(&dir)
                .status()
                .expect("git spawn");
            assert!(status.success(), "git {args:?} failed");
        };
        run(&["init", "-q"]);
        run(&["config", "user.email", "test@kova.local"]);
        run(&["config", "user.name", "KOVA Test"]);
        fs::write(dir.join("clean.txt"), "ok\n").expect("write");
        run(&["add", "clean.txt"]);
        run(&["commit", "-q", "-m", "initial"]);

        let head = current_head(&dir).expect("head");
        let cp = checkpoint_save(Some("clean-snap".into()), Some(dir.to_string_lossy().to_string()))
            .expect("save clean checkpoint");
        assert_eq!(cp.commit, head, "clean repo should fall back to HEAD");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn checkpoint_save_errors_when_git_stash_create_fails() {
        // Non-zero git exit with empty stdout MUST error instead of falling back to HEAD.
        let fake_fail = Command::new("sh")
            .args(["-c", "echo 'index locked' >&2; exit 128"])
            .output()
            .expect("sh spawn");
        let err = resolve_snapshot_commit(&fake_fail, Path::new("."))
            .expect_err("non-zero git stash create must return Err");
        assert!(err.contains("exit 128"), "unexpected error: {err}");
        assert!(err.contains("index locked"), "unexpected error: {err}");

        // Real repository with an invalid/missing git dir fails checkpoint_save directly.
        let dir = std::env::temp_dir().join(format!("kova-cp-fail-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("mkdir");
        let res = checkpoint_save(Some("bad-repo".into()), Some(dir.to_string_lossy().to_string()));
        assert!(res.is_err(), "checkpoint_save outside git repo must fail");
        let _ = fs::remove_dir_all(&dir);
    }
}
