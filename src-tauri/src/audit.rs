use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const MAX_EXPORT_BYTES: usize = 5 * 1024 * 1024;
const MAX_FIELD_BYTES: usize = 4096;
static AUDIT_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
pub struct AuditLock(Mutex<()>);

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn audit_path() -> Result<PathBuf, String> {
    let base = dirs::data_local_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| "Unable to locate data directory".to_string())?;
    let dir = base.join("kova-agent");
    fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    Ok(dir.join("audit.jsonl"))
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry {
    pub id: String,
    pub timestamp_ms: u64,
    pub category: String,
    pub action: String,
    pub actor: String,
    pub detail: Value,
}

fn truncate_jsonl_tail(raw: &str, max_bytes: usize) -> &str {
    if raw.len() <= max_bytes {
        return raw;
    }
    let min_start = raw.ceil_char_boundary(raw.len() - max_bytes);
    if min_start == 0 || raw.as_bytes()[min_start - 1] == b'\n' {
        return &raw[min_start..];
    }
    match raw[min_start..].find('\n') {
        Some(pos) => &raw[min_start + pos + 1..],
        None => "",
    }
}

fn truncate_str(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        s.to_string()
    } else {
        s[..s.floor_char_boundary(max_bytes)].to_string()
    }
}

/// Rust-only helper so any backend module can append an audit record.
pub(crate) fn record_event(category: &str, action: &str, actor: &str, detail: Value) {
    let Ok(path) = audit_path() else { return };
    let seq = AUDIT_SEQ.fetch_add(1, Ordering::Relaxed);
    let entry = AuditEntry {
        id: format!("aud-{}-{seq}", now_epoch_ms()),
        timestamp_ms: now_epoch_ms(),
        category: truncate_str(category, 64),
        action: truncate_str(action, 128),
        actor: truncate_str(actor, 64),
        detail,
    };
    let Ok(line) = serde_json::to_string(&entry) else {
        return;
    };
    let mut opts = OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    if let Ok(mut f) = opts.open(path) {
        let _ = writeln!(f, "{line}");
    }
}

#[tauri::command]
pub fn audit_append(
    lock: State<'_, AuditLock>,
    category: String,
    action: String,
    actor: Option<String>,
    detail: Option<Value>,
) -> Result<AuditEntry, String> {
    let cat = category.trim();
    let act = action.trim();
    if cat.is_empty() || act.is_empty() {
        return Err("category and action are required".to_string());
    }
    let detail_val = detail.unwrap_or_else(|| json!({}));
    let detail_str = serde_json::to_string(&detail_val).map_err(|e| e.to_string())?;
    if detail_str.len() > MAX_FIELD_BYTES {
        return Err("audit detail exceeds 4 KB limit".to_string());
    }
    let _g = lock.0.lock().map_err(|_| "audit lock poisoned")?;
    let seq = AUDIT_SEQ.fetch_add(1, Ordering::Relaxed);
    let entry = AuditEntry {
        id: format!("aud-{}-{seq}", now_epoch_ms()),
        timestamp_ms: now_epoch_ms(),
        category: truncate_str(cat, 64),
        action: truncate_str(act, 128),
        actor: truncate_str(actor.as_deref().unwrap_or("system"), 64),
        detail: detail_val,
    };
    let path = audit_path()?;
    let line = serde_json::to_string(&entry).map_err(|e| e.to_string())?;
    let mut opts = OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path).map_err(|e| format!("audit open failed: {e}"))?;
    writeln!(f, "{line}").map_err(|e| format!("audit write failed: {e}"))?;
    Ok(entry)
}

#[tauri::command]
pub fn audit_list(
    lock: State<'_, AuditLock>,
    limit: Option<usize>,
    category: Option<String>,
) -> Result<Vec<AuditEntry>, String> {
    let _g = lock.0.lock().map_err(|_| "audit lock poisoned")?;
    let path = audit_path()?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let lim = limit.unwrap_or(100).clamp(1, 500);
    let filter_cat = category.map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());

    let file = File::open(path).map_err(|e| format!("audit open failed: {e}"))?;
    let mut items: Vec<AuditEntry> = Vec::new();
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if let Ok(entry) = serde_json::from_str::<AuditEntry>(&line) {
            if let Some(ref cat) = filter_cat {
                if entry.category.to_ascii_lowercase() != *cat {
                    continue;
                }
            }
            items.push(entry);
        }
    }
    items.reverse();
    items.truncate(lim);
    Ok(items)
}

#[tauri::command]
pub fn audit_export(lock: State<'_, AuditLock>) -> Result<String, String> {
    let _g = lock.0.lock().map_err(|_| "audit lock poisoned")?;
    let path = audit_path()?;
    if !path.exists() {
        return Ok(String::new());
    }
    let raw = fs::read_to_string(path).map_err(|e| format!("audit read failed: {e}"))?;
    Ok(truncate_jsonl_tail(&raw, MAX_EXPORT_BYTES).to_string())
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AuditStats {
    pub total_events: usize,
    pub earliest_ms: Option<u64>,
    pub latest_ms: Option<u64>,
    pub by_category: BTreeMap<String, usize>,
}

fn summarize_entries(entries: &[AuditEntry]) -> AuditStats {
    let mut by_category: BTreeMap<String, usize> = BTreeMap::new();
    let mut earliest: Option<u64> = None;
    let mut latest: Option<u64> = None;
    for e in entries {
        *by_category.entry(e.category.clone()).or_insert(0) += 1;
        earliest = Some(earliest.map_or(e.timestamp_ms, |m| m.min(e.timestamp_ms)));
        latest = Some(latest.map_or(e.timestamp_ms, |m| m.max(e.timestamp_ms)));
    }
    AuditStats {
        total_events: entries.len(),
        earliest_ms: earliest,
        latest_ms: latest,
        by_category,
    }
}

#[tauri::command]
pub fn audit_stats(lock: State<'_, AuditLock>) -> Result<AuditStats, String> {
    let _g = lock.0.lock().map_err(|_| "audit lock poisoned")?;
    let path = audit_path()?;
    if !path.exists() {
        return Ok(summarize_entries(&[]));
    }
    let file = File::open(path).map_err(|e| format!("audit open failed: {e}"))?;
    let mut entries = Vec::new();
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if let Ok(entry) = serde_json::from_str::<AuditEntry>(&line) {
            entries.push(entry);
        }
    }
    Ok(summarize_entries(&entries))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn summarize_entries_counts_categories_and_bounds() {
        let entries = vec![
            AuditEntry {
                id: "1".into(),
                timestamp_ms: 100,
                category: "harness".into(),
                action: "lease_claim".into(),
                actor: "a".into(),
                detail: json!({}),
            },
            AuditEntry {
                id: "2".into(),
                timestamp_ms: 250,
                category: "harness".into(),
                action: "handoff".into(),
                actor: "a".into(),
                detail: json!({}),
            },
            AuditEntry {
                id: "3".into(),
                timestamp_ms: 175,
                category: "runner".into(),
                action: "start".into(),
                actor: "b".into(),
                detail: json!({}),
            },
        ];
        let stats = summarize_entries(&entries);
        assert_eq!(stats.total_events, 3);
        assert_eq!(stats.earliest_ms, Some(100));
        assert_eq!(stats.latest_ms, Some(250));
        assert_eq!(stats.by_category.get("harness"), Some(&2));
        assert_eq!(stats.by_category.get("runner"), Some(&1));
    }

    #[test]
    fn truncate_str_respects_utf8_boundaries() {
        let s = "hello 🚀 world";
        let t = truncate_str(s, 8);
        assert!(t.len() <= 8);
        assert!(s.starts_with(&t));
    }

    #[test]
    fn truncate_jsonl_tail_no_truncation_preserves_first_record() {
        let raw = "{\"a\":1}\n{\"b\":2}\n";
        let out = truncate_jsonl_tail(raw, raw.len());
        assert_eq!(out, raw);
        let out_larger = truncate_jsonl_tail(raw, 1024);
        assert_eq!(out_larger, raw);
    }

    #[test]
    fn truncate_jsonl_tail_exact_boundary_keeps_record() {
        let r1 = "{\"a\":1}\n"; // 8 bytes
        let r2 = "{\"b\":2}\n"; // 8 bytes
        let r3 = "{\"c\":3}\n"; // 8 bytes
        let raw = format!("{r1}{r2}{r3}"); // 24 bytes
        // max_bytes = 16 => min_start = 8 (exact start of r2); r2 must NOT be dropped.
        let out = truncate_jsonl_tail(&raw, r2.len() + r3.len());
        assert_eq!(out, format!("{r2}{r3}"));
        for line in out.lines() {
            serde_json::from_str::<Value>(line).expect("valid JSONL line");
        }
    }

    #[test]
    fn truncate_jsonl_tail_mid_record_skips_to_next_line() {
        let r1 = "{\"a\":111}\n"; // 10 bytes
        let r2 = "{\"b\":222}\n"; // 10 bytes
        let r3 = "{\"c\":333}\n"; // 10 bytes
        let raw = format!("{r1}{r2}{r3}"); // 30 bytes
        // max_bytes = 24 => min_start = 6 (inside r1); must skip r1 and return r2 + r3.
        let out = truncate_jsonl_tail(&raw, 24);
        assert_eq!(out, format!("{r2}{r3}"));
        assert!(out.len() <= 24);
        for line in out.lines() {
            serde_json::from_str::<Value>(line).expect("valid JSONL line");
        }
    }

    #[test]
    fn truncate_jsonl_tail_lands_on_newline_byte() {
        let r1 = "{\"a\":1}\n"; // 8 bytes (newline at index 7)
        let r2 = "{\"b\":2}\n"; // 8 bytes
        let raw = format!("{r1}{r2}"); // 16 bytes
        // max_bytes = 9 => min_start = 7 (the '\n' at the end of r1).
        let out = truncate_jsonl_tail(&raw, 9);
        assert_eq!(out, r2);
        assert!(out.len() <= 9);
        serde_json::from_str::<Value>(out.trim()).expect("valid JSONL line");
    }

    #[test]
    fn truncate_jsonl_tail_utf8_valid() {
        let r1 = "{\"x\":\"🚀\"}\n"; // multi-byte 4-byte emoji
        let r2 = "{\"y\":\"café\"}\n"; // multi-byte 2-byte char
        let r3 = "{\"z\":1}\n";
        let raw = format!("{r1}{r2}{r3}");
        // Try cutting right inside the 4-byte emoji and inside 'é'.
        for max_bytes in 1..raw.len() {
            let out = truncate_jsonl_tail(&raw, max_bytes);
            assert!(out.len() <= max_bytes, "exceeded limit at max_bytes={max_bytes}");
            for line in out.lines() {
                serde_json::from_str::<Value>(line)
                    .unwrap_or_else(|e| panic!("invalid JSON at max_bytes={max_bytes}: {line:?}: {e}"));
            }
        }
        // Cutting strictly inside r1/r2 yields r3 cleanly.
        assert_eq!(truncate_jsonl_tail(&raw, r3.len() + 2), r3);
    }

    #[test]
    fn truncate_jsonl_tail_single_long_record_returns_empty() {
        let raw = "{\"huge\":\"aaaaaaaaaaaaaaaa\"}\n";
        let out = truncate_jsonl_tail(raw, 5);
        assert_eq!(out, "");
    }

    #[test]
    fn truncate_jsonl_tail_50mb_single_line_no_panic() {
        // Build a single ~50 MB JSONL record (no trailing newline) plus normal records
        let normal = r#"{"category":"test","action":"record","actor":"user","detail":{}}"#;
        let normal_line = format!("{normal}\n");

        let huge_part = "x".repeat(50_000_000);
        let single_line = format!("{{\"huge\":\"{huge_part}\"}}");

        let full = format!("{single_line}{normal_line}{normal_line}");

        let start = Instant::now();
        let out = truncate_jsonl_tail(&full, MAX_EXPORT_BYTES);
        let dur = start.elapsed();

        assert!(
            out.len() <= MAX_EXPORT_BYTES,
            "truncated output {} bytes exceeds 5 MB cap",
            out.len()
        );

        // Every emitted line must be valid JSONL
        for line in out.lines() {
            serde_json::from_str::<serde_json::Value>(line)
                .unwrap_or_else(|e| panic!("invalid JSONL line in output: {line:?}: {e}"));
        }

        eprintln!("50MB truncation duration: {dur:?}");
        assert!(dur.as_secs() < 5, "truncation took {dur:?}, expected < 5s");
    }

    #[test]
    fn audit_export_5mb_cap_respected_with_50mb_input() {
        // Build a 50MB single-line record plus normal records
        let normal = r#"{"category":"test","action":"record","actor":"user","detail":{}}"#;
        let normal_line = format!("{}\n", normal);

        let huge_part = "x".repeat(50_000_000);
        let single_line = format!("{{\"huge\":\"{}\"}}", huge_part);

        let full = format!("{}\n{}\n{}", single_line, normal_line, normal_line);

        // Call audit_export through the truncate_jsonl_tail logic
        let start = Instant::now();
        let out = truncate_jsonl_tail(&full, MAX_EXPORT_BYTES);
        let dur = start.elapsed();

        // Output must respect the 5 MB cap
        assert!(
            out.len() <= MAX_EXPORT_BYTES,
            "output {} bytes exceeds 5 MB cap ({})",
            out.len(),
            MAX_EXPORT_BYTES
        );

        // All lines in output must be valid JSONL (skip empty separator lines)
        assert!(!out.starts_with('\n'), "export must not start with a newline");
        for line in out.lines() {
            if line.is_empty() {
                continue;
            }
            let _: serde_json::Value = serde_json::from_str(line).unwrap_or_else(|e| {
                panic!("invalid JSONL line in export output: {line:?}: {e}")
            });
        }

        eprintln!("audit_export 50MB test duration: {:?}", dur);
        eprintln!("export head: {:?}", &out[..out.len().min(80)]);
        assert!(
            dur.as_secs() < 5,
            "truncation took {:?}, expected < 5s",
            dur
        );
    }
}
