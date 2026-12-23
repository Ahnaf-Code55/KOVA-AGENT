use serde_json::Value;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

pub fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn now_epoch_ms_i64() -> i64 {
    now_epoch_ms() as i64
}

pub fn expand_tilde(input: &str) -> PathBuf {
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

pub fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Failed creating {}: {e}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("Failed securing {}: {e}", dir.display()))?;
    }
    Ok(())
}

pub fn hive_root() -> Result<PathBuf, String> {
    let cfg = crate::config::config_read().unwrap_or_else(|_| serde_json::json!({}));
    if let Some(home) = cfg.get("harnessHome").and_then(|v| v.as_str()) {
        let p = expand_tilde(home.trim());
        if p.is_absolute() {
            return Ok(p.join("hive"));
        }
    }
    let base = dirs::home_dir().ok_or_else(|| "Unable to locate home directory".to_string())?;
    Ok(base.join(".kova-agent").join("hive"))
}

pub fn read_json_capped(path: &Path, limit: u64, fallback: Value) -> Result<Value, String> {
    if !path.exists() {
        return Ok(fallback);
    }
    let file = File::open(path).map_err(|e| format!("Failed opening {}: {e}", path.display()))?;
    let mut buf = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed reading {}: {e}", path.display()))?;
    if buf.len() as u64 > limit {
        return Err(format!("{} exceeds {} byte limit", path.display(), limit));
    }
    serde_json::from_slice(&buf).map_err(|e| format!("Invalid JSON in {}: {e}", path.display()))
}

pub fn write_json_atomic(path: &Path, value: &Value, max_bytes: u64) -> Result<(), String> {
    let serialized =
        serde_json::to_string_pretty(value).map_err(|e| format!("Serialize error: {e}"))?;
    if serialized.len() as u64 > max_bytes {
        return Err(format!("JSON payload exceeds {} byte limit", max_bytes));
    }
    if let Some(parent) = path.parent() {
        ensure_private_dir(parent)?;
    }
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.tmp-{}-{seq}", std::process::id()));

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(&tmp)
        .map_err(|e| format!("Failed creating temp file: {e}"))?;
    if let Err(e) = file
        .write_all(serialized.as_bytes())
        .and_then(|_| file.sync_all())
    {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Temp write failed: {e}"));
    }
    drop(file);

    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Atomic rename failed: {e}")
    })
}

pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' && chars.peek() == Some(&'[') {
            chars.next();
            for ch in chars.by_ref() {
                if ('@'..='~').contains(&ch) {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_ansi_removes_escape_sequences() {
        assert_eq!(strip_ansi("\x1b[32mok\x1b[0m"), "ok");
    }

    #[test]
    fn now_epoch_ms_is_nonzero() {
        assert!(now_epoch_ms() > 0);
        assert!(now_epoch_ms_i64() > 0);
    }
}
