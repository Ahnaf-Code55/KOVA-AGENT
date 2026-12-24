use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "out",
    ".ox-worktrees",
    ".next",
    ".cache",
    "__pycache__",
];

const SOURCE_EXTS: &[&str] = &["rs", "ts", "tsx", "js", "jsx", "py", "toml", "json"];

const DEFAULT_MAX_MAP_BYTES: usize = 12 * 1024;
const MAX_TRIM_INPUT_BYTES: usize = 2 * 1024 * 1024;
const MAX_SLICE_LINES: usize = 400;
const MAX_SLICE_BYTES: usize = 64 * 1024;
const MAX_SEARCH_HITS: usize = 30;
const MAX_SEARCH_QUERY_CHARS: usize = 128;
const MAX_WALK_FILES: usize = 1200;

fn resolve_repo(repo_cwd: Option<String>) -> Result<PathBuf, String> {
    let candidate = if let Some(ref raw) = repo_cwd {
        let p = PathBuf::from(raw.trim());
        if !p.is_dir() {
            return Err("repo_cwd does not exist or is not a directory".to_string());
        }
        p
    } else {
        std::env::current_dir().map_err(|e| format!("cwd error: {e}"))?
    };
    fs::canonicalize(candidate).map_err(|e| format!("canonicalize repo failed: {e}"))
}

fn has_traversal(path: &str) -> bool {
    if path.contains('\0') {
        return true;
    }
    Path::new(path)
        .components()
        .any(|c| matches!(c, Component::ParentDir))
}

fn strip_ansi(input: &str) -> String {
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

fn is_symbol_line(trimmed: &str, ext: &str) -> bool {
    match ext {
        "rs" => {
            trimmed.starts_with("pub fn ")
                || trimmed.starts_with("pub async fn ")
                || trimmed.starts_with("pub struct ")
                || trimmed.starts_with("pub enum ")
                || trimmed.starts_with("pub trait ")
                || trimmed.starts_with("fn ")
        }
        "ts" | "tsx" | "js" | "jsx" => {
            trimmed.starts_with("export function ")
                || trimmed.starts_with("export async function ")
                || trimmed.starts_with("export class ")
                || trimmed.starts_with("export interface ")
                || trimmed.starts_with("export type ")
                || trimmed.starts_with("export const ")
        }
        "py" => {
            trimmed.starts_with("def ")
                || trimmed.starts_with("async def ")
                || trimmed.starts_with("class ")
        }
        _ => false,
    }
}

fn collect_source_files(dir: &Path, out: &mut Vec<PathBuf>) {
    if out.len() >= MAX_WALK_FILES {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|x| x.path())).collect();
    // Deterministic ordering keeps the Repo Map byte-stable for prompt caching.
    paths.sort();

    for path in paths {
        if out.len() >= MAX_WALK_FILES {
            return;
        }
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if !SKIP_DIRS.contains(&name) {
                collect_source_files(&path, out);
            }
        } else if meta.is_file() {
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
            if SOURCE_EXTS.contains(&ext) {
                out.push(path);
            }
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RepoMapResult {
    pub files_scanned: usize,
    pub bytes: usize,
    pub truncated: bool,
    #[serde(default)]
    pub cached: bool,
    pub map: String,
}

#[derive(Serialize, Deserialize)]
struct CachedRepoMap {
    fingerprint: String,
    result: RepoMapResult,
}

fn fnv1a_update(mut hash: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn cache_file_path(root: &Path, cap: usize) -> Option<PathBuf> {
    let base = dirs::cache_dir()?;
    let mut h = 0xcbf29ce484222325u64;
    h = fnv1a_update(h, root.to_string_lossy().as_bytes());
    h = fnv1a_update(h, &cap.to_le_bytes());
    Some(base.join("kova-agent").join("ox-ctx").join(format!("map-{h:016x}.json")))
}

fn compute_files_fingerprint(files: &[PathBuf]) -> String {
    let mut h = 0xcbf29ce484222325u64;
    let mut total_bytes: u64 = 0;
    for path in files {
        h = fnv1a_update(h, path.to_string_lossy().as_bytes());
        if let Ok(meta) = fs::metadata(path) {
            let sz = meta.len();
            total_bytes = total_bytes.saturating_add(sz);
            let mtime_ns = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos() as u64)
                .unwrap_or(0);
            h = fnv1a_update(h, &sz.to_le_bytes());
            h = fnv1a_update(h, &mtime_ns.to_le_bytes());
        }
    }
    format!("{}:{total_bytes}:{h:016x}", files.len())
}

fn read_cached_map(cache_path: &Path, fingerprint: &str) -> Option<RepoMapResult> {
    let raw = fs::read_to_string(cache_path).ok()?;
    let entry: CachedRepoMap = serde_json::from_str(&raw).ok()?;
    if entry.fingerprint == fingerprint {
        let mut res = entry.result;
        res.cached = true;
        return Some(res);
    }
    None
}

fn write_cached_map(cache_path: &Path, fingerprint: &str, result: &RepoMapResult) {
    let Some(parent) = cache_path.parent() else { return };
    if fs::create_dir_all(parent).is_err() {
        return;
    }
    let entry = CachedRepoMap {
        fingerprint: fingerprint.to_string(),
        result: result.clone(),
    };
    let Ok(bytes) = serde_json::to_vec(&entry) else { return };
    let tmp = cache_path.with_extension(format!("tmp-{}", std::process::id()));
    if let Ok(mut f) = File::create(&tmp) {
        if f.write_all(&bytes).is_ok() {
            drop(f);
            let _ = fs::rename(&tmp, cache_path);
            return;
        }
    }
    let _ = fs::remove_file(&tmp);
}

fn build_repo_map_uncached(root: &Path, files: &[PathBuf], cap: usize) -> RepoMapResult {
    let mut out = String::new();
    let mut truncated = false;

    for path in files {
        let rel = path
            .strip_prefix(root)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/");
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");

        let mut section = format!("{rel}\n");
        if matches!(ext, "rs" | "ts" | "tsx" | "js" | "jsx" | "py") {
            if let Ok(file) = File::open(path) {
                let reader = BufReader::new(file);
                let mut sym_count = 0usize;
                for (idx, line) in reader.lines().enumerate() {
                    let Ok(line) = line else { break };
                    let trimmed = line.trim();
                    if is_symbol_line(trimmed, ext) {
                        let sig: String = trimmed.chars().take(90).collect();
                        section.push_str(&format!("  L{}: {sig}\n", idx + 1));
                        sym_count += 1;
                        if sym_count >= 12 {
                            break;
                        }
                    }
                }
            }
        }

        if out.len() + section.len() > cap {
            truncated = true;
            break;
        }
        out.push_str(&section);
    }

    RepoMapResult {
        files_scanned: files.len(),
        bytes: out.len(),
        truncated,
        cached: false,
        map: out,
    }
}

/// Generates a deterministic, byte-stable Repo Map (files + top-level symbols)
/// ideal as a cacheable prompt prefix for Claude Code / Codex / Gemini.
/// Uses a persistent fingerprint-keyed disk cache under `<cache_dir>/kova-agent/ox-ctx/`.
#[tauri::command]
pub fn ox_repo_map(
    repo_cwd: Option<String>,
    max_bytes: Option<usize>,
) -> Result<RepoMapResult, String> {
    let root = resolve_repo(repo_cwd)?;
    let cap = max_bytes.unwrap_or(DEFAULT_MAX_MAP_BYTES).clamp(512, 64 * 1024);

    let mut files = Vec::new();
    collect_source_files(&root, &mut files);
    files.sort();

    let fingerprint = compute_files_fingerprint(&files);
    let cache_path = cache_file_path(&root, cap);
    if let Some(ref cp) = cache_path {
        if let Some(hit) = read_cached_map(cp, &fingerprint) {
            return Ok(hit);
        }
    }

    let result = build_repo_map_uncached(&root, &files, cap);
    if let Some(ref cp) = cache_path {
        write_cached_map(cp, &fingerprint, &result);
    }
    Ok(result)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimResult {
    pub original_bytes: usize,
    pub trimmed_bytes: usize,
    pub saved_pct: f32,
    pub output: String,
}

/// Strips ANSI noise, collapses duplicate lines, and prioritizes error/warning
/// lines while keeping a small head + tail summary.
#[tauri::command]
pub fn ox_trim_output(raw: String, max_lines: Option<usize>) -> TrimResult {
    let original_bytes = raw.len();
    let bounded = if raw.len() > MAX_TRIM_INPUT_BYTES {
        &raw[..raw.floor_char_boundary(MAX_TRIM_INPUT_BYTES)]
    } else {
        &raw
    };
    let limit = max_lines.unwrap_or(60).clamp(10, 400);
    let clean = strip_ansi(bounded);

    let mut deduped: Vec<String> = Vec::new();
    let mut last = String::new();
    let mut repeat_count = 0usize;

    for line in clean.lines() {
        let t = line.trim_end();
        if t.is_empty() {
            continue;
        }
        if t == last {
            repeat_count += 1;
            continue;
        }
        if repeat_count > 0 {
            deduped.push(format!("  … (repeated {repeat_count} more times)"));
            repeat_count = 0;
        }
        last = t.to_string();
        deduped.push(t.to_string());
    }
    if repeat_count > 0 {
        deduped.push(format!("  … (repeated {repeat_count} more times)"));
    }

    let final_lines: Vec<String> = if deduped.len() <= limit {
        deduped
    } else {
        let mut important = Vec::new();
        for l in &deduped {
            let low = l.to_ascii_lowercase();
            if low.contains("error")
                || low.contains("fail")
                || low.contains("panic")
                || low.contains("warning")
                || low.contains("--> ")
            {
                important.push(l.clone());
            }
        }
        let head = limit / 4;
        let tail = limit / 4;
        let mut merged: Vec<String> = Vec::new();
        merged.extend(deduped.iter().take(head).cloned());
        if !important.is_empty() {
            merged.push(format!("--- {} diagnostic line(s) ---", important.len()));
            merged.extend(important.into_iter().take(limit / 2));
        } else {
            merged.push(format!(
                "… ({} lines omitted) …",
                deduped.len().saturating_sub(head + tail)
            ));
        }
        merged.extend(deduped.iter().rev().take(tail).rev().cloned());
        merged
    };

    let output = final_lines.join("\n");
    let trimmed_bytes = output.len();
    let saved_pct = if original_bytes == 0 {
        0.0
    } else {
        ((original_bytes.saturating_sub(trimmed_bytes)) as f32 / original_bytes as f32) * 100.0
    };

    TrimResult {
        original_bytes,
        trimmed_bytes,
        saved_pct,
        output,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SliceResult {
    pub path: String,
    pub start_line: usize,
    pub end_line: usize,
    pub total_lines: usize,
    pub content: String,
}

/// Safe line-numbered file slice reader scoped strictly inside `repo_cwd`.
/// Blocks `..` traversal, absolute escapes, and symlinks pointing outside the repo.
#[tauri::command]
pub fn ox_read_slice(
    path: String,
    start_line: usize,
    end_line: usize,
    repo_cwd: Option<String>,
) -> Result<SliceResult, String> {
    if has_traversal(&path) {
        return Err("path traversal rejected".to_string());
    }
    let root = resolve_repo(repo_cwd)?;
    let raw_target = Path::new(&path);
    let candidate = if raw_target.is_absolute() {
        raw_target.to_path_buf()
    } else {
        root.join(raw_target)
    };
    let canonical = fs::canonicalize(&candidate).map_err(|e| format!("failed resolving {path}: {e}"))?;
    if !canonical.starts_with(&root) {
        return Err("path escapes repository root".to_string());
    }
    if !canonical.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err("target is not a regular file".to_string());
    }

    let start = start_line.max(1);
    let end = end_line.max(start).min(start + MAX_SLICE_LINES - 1);
    let file = File::open(&canonical).map_err(|e| format!("failed opening {path}: {e}"))?;
    let reader = BufReader::new(file);

    let mut total = 0usize;
    let mut out = String::new();
    for line in reader.lines() {
        let line = line.map_err(|e| format!("read error: {e}"))?;
        total += 1;
        if total >= start && total <= end {
            let formatted = format!("{total}: {line}\n");
            if out.len() + formatted.len() > MAX_SLICE_BYTES {
                break;
            }
            out.push_str(&formatted);
        }
        if total > end {
            break;
        }
    }

    Ok(SliceResult {
        path,
        start_line: start,
        end_line: end.min(total.max(start)),
        total_lines: total,
        content: out,
    })
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SymbolHit {
    pub file: String,
    pub line: usize,
    pub signature: String,
}

#[derive(Serialize, Deserialize)]
struct CachedSymbolIndex {
    fingerprint: String,
    symbols: Vec<SymbolHit>,
}

fn sym_cache_file_path(root: &Path) -> Option<PathBuf> {
    let base = dirs::cache_dir()?;
    let mut h = 0xcbf29ce484222325u64;
    h = fnv1a_update(h, root.to_string_lossy().as_bytes());
    Some(base.join("kova-agent").join("ox-ctx").join(format!("sym-{h:016x}.json")))
}

fn load_or_build_symbol_index(root: &Path, files: &[PathBuf]) -> Vec<SymbolHit> {
    let fingerprint = compute_files_fingerprint(files);
    let cache_path = sym_cache_file_path(root);
    if let Some(ref cp) = cache_path {
        if let Ok(raw) = fs::read_to_string(cp) {
            if let Ok(entry) = serde_json::from_str::<CachedSymbolIndex>(&raw) {
                if entry.fingerprint == fingerprint {
                    return entry.symbols;
                }
            }
        }
    }

    let mut symbols = Vec::new();
    for path in files {
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if !matches!(ext, "rs" | "ts" | "tsx" | "js" | "jsx" | "py") {
            continue;
        }
        let Ok(file) = File::open(path) else { continue };
        let rel = path
            .strip_prefix(root)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/");
        for (idx, line) in BufReader::new(file).lines().enumerate() {
            let Ok(line) = line else { break };
            let trimmed = line.trim();
            if is_symbol_line(trimmed, ext) {
                symbols.push(SymbolHit {
                    file: rel.clone(),
                    line: idx + 1,
                    signature: trimmed.chars().take(120).collect(),
                });
            }
        }
    }

    if let Some(ref cp) = cache_path {
        if let Some(parent) = cp.parent() {
            if fs::create_dir_all(parent).is_ok() {
                let entry = CachedSymbolIndex {
                    fingerprint,
                    symbols: symbols.clone(),
                };
                if let Ok(bytes) = serde_json::to_vec(&entry) {
                    let tmp = cp.with_extension(format!("sym-tmp-{}", std::process::id()));
                    if let Ok(mut f) = File::create(&tmp) {
                        if f.write_all(&bytes).is_ok() {
                            drop(f);
                            let _ = fs::rename(&tmp, cp);
                        } else {
                            let _ = fs::remove_file(&tmp);
                        }
                    }
                }
            }
        }
    }
    symbols
}

/// Bounded symbol search returning compact `{ file, line, signature }` hits.
/// Uses a persistent fingerprint-keyed disk index under `<cache_dir>/kova-agent/ox-ctx/`.
#[tauri::command]
pub fn ox_symbol_search(
    query: String,
    repo_cwd: Option<String>,
) -> Result<Vec<SymbolHit>, String> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    if q.chars().count() > MAX_SEARCH_QUERY_CHARS {
        return Err("query exceeds maximum length".to_string());
    }
    let root = resolve_repo(repo_cwd)?;
    let mut files = Vec::new();
    collect_source_files(&root, &mut files);
    files.sort();

    let index = load_or_build_symbol_index(&root, &files);
    Ok(index
        .into_iter()
        .filter(|sym| sym.signature.to_ascii_lowercase().contains(&q))
        .take(MAX_SEARCH_HITS)
        .collect())
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub cache_dir: String,
    pub files: usize,
    pub bytes: u64,
}

fn cache_dir_path() -> Option<PathBuf> {
    dirs::cache_dir().map(|c| c.join("kova-agent").join("ox-ctx"))
}

/// Returns current disk usage of `<cache_dir>/kova-agent/ox-ctx/`.
#[tauri::command]
pub fn ox_cache_stats() -> CacheStats {
    let Some(dir) = cache_dir_path() else {
        return CacheStats {
            cache_dir: String::new(),
            files: 0,
            bytes: 0,
        };
    };
    let (files, bytes) = fs::read_dir(&dir)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok())
        .fold((0usize, 0u64), |(c, b), e| {
            let sz = e.metadata().map(|m| m.len()).unwrap_or(0);
            (c + 1, b + sz)
        });
    CacheStats {
        cache_dir: dir.to_string_lossy().to_string(),
        files,
        bytes,
    }
}

/// Removes all cached repo-map and symbol-index JSON files under `<cache_dir>/kova-agent/ox-ctx/`.
#[tauri::command]
pub fn ox_cache_clear() -> Result<CacheStats, String> {
    let Some(dir) = cache_dir_path() else {
        return Ok(CacheStats {
            cache_dir: String::new(),
            files: 0,
            bytes: 0,
        });
    };
    let mut removed_files = 0usize;
    let mut removed_bytes = 0u64;
    if dir.is_dir() {
        for entry in fs::read_dir(&dir).map_err(|e| format!("read cache dir failed: {e}"))? {
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("json") {
                let sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
                if fs::remove_file(&path).is_ok() {
                    removed_files += 1;
                    removed_bytes += sz;
                }
            }
        }
    }
    Ok(CacheStats {
        cache_dir: dir.to_string_lossy().to_string(),
        files: removed_files,
        bytes: removed_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trim_output_strips_ansi_and_dedups() {
        let raw = "\x1b[31merror\x1b[0m: boom\n".repeat(40);
        let res = ox_trim_output(raw, Some(20));
        assert!(!res.output.contains("\x1b["));
        assert!(res.trimmed_bytes < res.original_bytes);
        assert!(res.saved_pct > 50.0);
    }

    #[test]
    fn read_slice_rejects_parent_traversal() {
        assert!(ox_read_slice("../secret.txt".to_string(), 1, 10, None).is_err());
    }

    #[test]
    fn read_slice_blocks_absolute_escape() {
        let res = ox_read_slice("/etc/passwd".to_string(), 1, 5, None);
        assert!(res.is_err());
    }

    #[test]
    fn symbol_matcher_detects_rust_and_ts() {
        assert!(is_symbol_line("pub fn ox_repo_map() {}", "rs"));
        assert!(is_symbol_line("export interface Foo {", "ts"));
        assert!(!is_symbol_line("const local = 1;", "ts"));
    }

    #[test]
    fn repo_map_cache_hits_and_invalidates_on_change() {
        let dir = std::env::temp_dir().join(format!("kova-ctx-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("mkdir");
        let file = dir.join("sample.rs");
        fs::write(&file, "pub fn alpha() {}\n").expect("write");

        let first = ox_repo_map(Some(dir.to_string_lossy().to_string()), Some(4096)).expect("first");
        assert!(!first.cached);
        assert!(first.map.contains("pub fn alpha()"));

        let second = ox_repo_map(Some(dir.to_string_lossy().to_string()), Some(4096)).expect("second");
        assert!(second.cached);
        assert_eq!(second.map, first.map);

        fs::write(&file, "pub fn alpha() {}\npub fn beta() {}\n").expect("rewrite");
        let third = ox_repo_map(Some(dir.to_string_lossy().to_string()), Some(4096)).expect("third");
        assert!(!third.cached);
        assert!(third.map.contains("pub fn beta()"));

        if let Some(cp) = cache_file_path(&fs::canonicalize(&dir).unwrap(), 4096) {
            let _ = fs::remove_file(cp);
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn symbol_index_cache_hits_and_invalidates() {
        let dir = std::env::temp_dir().join(format!("kova-sym-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("mkdir");
        let file = dir.join("mod.rs");
        fs::write(&file, "pub fn first_sym() {}\n").expect("write");

        let hits1 = ox_symbol_search("first_sym".to_string(), Some(dir.to_string_lossy().to_string()))
            .expect("first search");
        assert_eq!(hits1.len(), 1);
        assert!(sym_cache_file_path(&fs::canonicalize(&dir).unwrap()).unwrap().exists());

        fs::write(&file, "pub fn first_sym() {}\npub fn second_sym() {}\n").expect("rewrite");
        let hits2 = ox_symbol_search("second_sym".to_string(), Some(dir.to_string_lossy().to_string()))
            .expect("second search");
        assert_eq!(hits2.len(), 1);

        if let Some(cp) = sym_cache_file_path(&fs::canonicalize(&dir).unwrap()) {
            let _ = fs::remove_file(cp);
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn trim_output_handles_100k_repeated_csi_sequences() {
        let raw = "\x1b[31m".repeat(100_000);
        let start = std::time::Instant::now();
        let res = ox_trim_output(raw, None);
        let elapsed = start.elapsed();
        assert!(
            elapsed < std::time::Duration::from_secs(1),
            "too slow: {elapsed:?}"
        );
        assert!(!res.output.contains('\x1b'), "raw ESC leaked");
        assert!(
            res.output.len() <= 64,
            "output not bounded: {} bytes",
            res.output.len()
        );
    }

    #[test]
    fn trim_output_handles_nested_and_malformed_escapes() {
        let inputs = [
            "\x1b[\x1b[1;32m\x1b]0;title\x07",
            "\x1b[31",
            "\x1b[",
            "\x1b",
            "\x1b]0;title\x07",
            "abc\x1b",
            "abc\x1b[31",
            "abc\x1b[1;32m",
        ];
        for input in inputs {
            let res = ox_trim_output(input.to_string(), None);
            assert_eq!(res.original_bytes, input.len());
        }
    }

    #[test]
    fn trim_output_keeps_nul_bytes_within_lines() {
        let raw = "a\x00b\nc\nd\x00e\n".to_string();
        let res = ox_trim_output(raw, None);
        assert!(res.output.contains("a\x00b"));
        assert!(res.output.contains("d\x00e"));
    }

    #[test]
    fn trim_output_handles_bidi_override_chars() {
        let raw = "a\u{202E}b\u{202B}c\nd\n".to_string();
        let res = ox_trim_output(raw, None);
        assert!(res.output.contains('\u{202E}'));
        assert!(res.output.contains('\u{202B}'));
    }

    #[test]
    fn trim_output_handles_utf8_cut_at_max_input_bytes() {
        let s = "€".repeat(700_000);
        assert!(s.len() > MAX_TRIM_INPUT_BYTES);
        let res = ox_trim_output(s, None);
        assert_eq!(res.original_bytes, 2_100_000);
        assert!(
            res.output.len() <= MAX_TRIM_INPUT_BYTES,
            "boundary slicing not bounded"
        );
        assert!(std::str::from_utf8(res.output.as_bytes()).is_ok());
    }

    #[test]
    fn trim_output_utf8_cut_lands_mid_character() {
        let mut s = "a".repeat(MAX_TRIM_INPUT_BYTES - 1);
        s.push('€');
        assert!(s.len() > MAX_TRIM_INPUT_BYTES);
        let res = ox_trim_output(s, None);
        assert!(
            res.output.len() < MAX_TRIM_INPUT_BYTES,
            "partial trailing char not floored"
        );
        assert!(!res.output.contains('€'), "cut char leaked into output");
    }

    #[test]
    fn trim_output_handles_1mb_single_line_without_newline() {
        let raw = "x".repeat(1_000_000);
        let res = ox_trim_output(raw, None);
        assert_eq!(res.original_bytes, 1_000_000);
        assert_eq!(res.output.len(), 1_000_000);
        assert!(res.output.contains('x'));
    }
}
