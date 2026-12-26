use serde::Serialize;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

/// Hard caps to prevent loading or writing huge files via the WebView.
const MAX_READ_BYTES: u64 = 10 * 1024 * 1024;
const MAX_WRITE_BYTES: usize = 10 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryInfo {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatInfo {
    pub exists: bool,
    pub is_dir: bool,
    pub is_file: bool,
    pub size: u64,
    pub path: String,
}

fn expand_tilde(input: &str) -> PathBuf {
    if let Some(rest) = input.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    } else if input == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    }
    PathBuf::from(input)
}

/// Rejects empty paths, NUL bytes, and literal `..` components.
fn validate_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("invalid path".to_string());
    }
    let expanded = expand_tilde(trimmed);
    if expanded
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("path traversal ('..') is not allowed".to_string());
    }
    Ok(expanded)
}

fn path_within_trusted_roots(target: &Path, trusted: &[String], allow_missing_leaf: bool) -> Result<PathBuf, String> {
    if trusted.is_empty() {
        return Err("repository is not trusted; select or trust a project folder first".to_string());
    }
    let canon = if allow_missing_leaf && !target.exists() {
        let parent = target
            .parent()
            .ok_or_else(|| "cannot access path without parent".to_string())?;
        let leaf = target
            .file_name()
            .ok_or_else(|| "invalid file name".to_string())?;
        fs::canonicalize(parent)
            .map_err(|e| format!("invalid parent directory: {e}"))?
            .join(leaf)
    } else {
        fs::canonicalize(target).map_err(|e| format!("invalid path: {e}"))?
    };
    let ok = trusted
        .iter()
        .filter_map(|r| fs::canonicalize(r).ok())
        .any(|root| canon.starts_with(&root));
    if !ok {
        return Err("path is outside trusted repositories".to_string());
    }
    Ok(canon)
}

fn ensure_trusted_path(target: &Path, allow_missing_leaf: bool) -> Result<PathBuf, String> {
    let trusted = crate::harness::read_trusted_repos()?;
    path_within_trusted_roots(target, &trusted, allow_missing_leaf)
}

#[tauri::command]
pub fn fs_list_dir(dir: String) -> Result<Vec<DirEntryInfo>, String> {
    let expanded = validate_path(&dir)?;
    let target = ensure_trusted_path(&expanded, false)?;
    let entries = fs::read_dir(&target).map_err(|e| format!("read_dir failed for {dir}: {e}"))?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        // Use symlink_metadata so a single broken symlink never aborts the listing.
        let Ok(meta) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        out.push(DirEntryInfo {
            name: entry.file_name().to_string_lossy().to_string(),
            path: entry.path().to_string_lossy().to_string(),
            is_dir: meta.is_dir(),
            size: meta.len(),
        });
    }
    out.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

#[tauri::command]
pub fn fs_read_text(path: String) -> Result<String, String> {
    let expanded = validate_path(&path)?;
    let target = ensure_trusted_path(&expanded, false)?;
    let file = File::open(&target).map_err(|e| format!("open failed for {path}: {e}"))?;
    let meta = file.metadata().map_err(|e| format!("stat failed for {path}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("not a regular file: {path}"));
    }
    let mut buf = Vec::new();
    file.take(MAX_READ_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("read failed for {path}: {e}"))?;
    if buf.len() as u64 > MAX_READ_BYTES {
        return Err("file exceeds 10 MB read limit".to_string());
    }
    String::from_utf8(buf).map_err(|_| format!("file is not valid UTF-8: {path}"))
}

#[tauri::command]
pub fn fs_write_text(path: String, content: String) -> Result<(), String> {
    if content.len() > MAX_WRITE_BYTES {
        return Err("content exceeds 10 MB write limit".to_string());
    }
    let expanded = validate_path(&path)?;
    if let Ok(meta) = fs::symlink_metadata(&expanded) {
        if meta.file_type().is_symlink() {
            return Err("refusing to write through symlink".to_string());
        }
    }
    let target = ensure_trusted_path(&expanded, true)?;
    let parent = target
        .parent()
        .ok_or_else(|| "cannot write to path without parent".to_string())?;
    if !parent.exists() {
        return Err(format!("parent directory does not exist: {}", parent.display()));
    }
    fs::write(&target, content).map_err(|e| format!("write failed for {path}: {e}"))
}

#[tauri::command]
pub fn fs_stat(path: String) -> StatInfo {
    let Ok(expanded) = validate_path(&path) else {
        return StatInfo {
            exists: false,
            is_dir: false,
            is_file: false,
            size: 0,
            path,
        };
    };
    let Ok(target) = ensure_trusted_path(&expanded, false) else {
        return StatInfo {
            exists: false,
            is_dir: false,
            is_file: false,
            size: 0,
            path,
        };
    };
    let shown = target.to_string_lossy().to_string();
    match fs::metadata(&target) {
        Ok(m) => StatInfo {
            exists: true,
            is_dir: m.is_dir(),
            is_file: m.is_file(),
            size: m.len(),
            path: shown,
        },
        Err(_) => StatInfo {
            exists: false,
            is_dir: false,
            is_file: false,
            size: 0,
            path: shown,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_trusted_root_containment() {
        let base = std::env::temp_dir().join(format!("kova-fsops-test-{}", std::process::id()));
        let trusted = base.join("trusted");
        let outside = base.join("outside");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&trusted).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let inside_file = trusted.join("ok.txt");
        let outside_file = outside.join("secret.txt");
        fs::write(&inside_file, "hi").unwrap();
        fs::write(&outside_file, "no").unwrap();

        let roots = vec![trusted.to_string_lossy().to_string()];
        assert!(path_within_trusted_roots(&inside_file, &roots, false).is_ok());
        assert!(path_within_trusted_roots(&trusted.join("new.txt"), &roots, true).is_ok());
        assert!(path_within_trusted_roots(&outside_file, &roots, false).is_err());
        assert!(path_within_trusted_roots(&inside_file, &[], false).is_err());

        let _ = fs::remove_dir_all(&base);
    }
}
