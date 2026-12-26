use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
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
const MAX_RELATED_FILES: usize = 30;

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

/// Computes PageRank-like centrality scores (Aider-style) over the repo's
/// import graph so the most referenced files appear first inside the byte-capped map.
fn rank_files_by_import_centrality(root: &Path, files: &[PathBuf]) -> Vec<PathBuf> {
    let n = files.len();
    if n <= 1 {
        return files.to_vec();
    }
    let rel_files: Vec<String> = files
        .iter()
        .map(|f| {
            f.strip_prefix(root)
                .unwrap_or(f)
                .to_string_lossy()
                .replace('\\', "/")
        })
        .collect();
    let idx_by_rel: std::collections::HashMap<&str, usize> = rel_files
        .iter()
        .enumerate()
        .map(|(i, s)| (s.as_str(), i))
        .collect();
    let known: std::collections::HashSet<String> = rel_files.iter().cloned().collect();

    let mut out_edges: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (i, (abs, rel)) in files.iter().zip(rel_files.iter()).enumerate() {
        let ext = abs
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(ext.as_str(), "rs" | "ts" | "tsx" | "js" | "jsx" | "py") {
            continue;
        }
        let Ok(content) = fs::read_to_string(abs) else {
            continue;
        };
        let mut seen = std::collections::HashSet::new();
        for spec in extract_raw_imports(&content, &ext) {
            if let Some(dest) = resolve_import_spec(rel, &spec, &known) {
                if let Some(&j) = idx_by_rel.get(dest.as_str()) {
                    if j != i && seen.insert(j) {
                        out_edges[i].push(j);
                    }
                }
            }
        }
    }

    // 12 power-iteration steps with damping 0.85 (converges cleanly, < 1ms on typical repos).
    let d = 0.85_f64;
    let base = (1.0 - d) / n as f64;
    let mut scores = vec![1.0 / n as f64; n];
    for _ in 0..12 {
        let mut next = vec![base; n];
        let mut sink_mass = 0.0_f64;
        for (i, edges) in out_edges.iter().enumerate() {
            if edges.is_empty() {
                sink_mass += scores[i];
            } else {
                let share = d * scores[i] / edges.len() as f64;
                for &j in edges {
                    next[j] += share;
                }
            }
        }
        let sink_share = d * sink_mass / n as f64;
        for s in &mut next {
            *s += sink_share;
        }
        scores = next;
    }

    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| {
        scores[b]
            .partial_cmp(&scores[a])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| rel_files[a].cmp(&rel_files[b]))
    });
    order.into_iter().map(|i| files[i].clone()).collect()
}

fn build_repo_map_uncached(root: &Path, files: &[PathBuf], cap: usize) -> RepoMapResult {
    let ranked = rank_files_by_import_centrality(root, files);
    let mut out = String::new();
    let mut truncated = false;

    for path in &ranked {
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

// ---------------------------------------------------------------------------
// AST-lite Import / Dependency Graph (`ox_related_files`)
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RelatedFilesResult {
    pub target: String,
    pub imports: Vec<String>,
    pub imported_by: Vec<String>,
    pub transitive: Vec<String>,
}

fn extract_quoted_specifier(line: &str) -> Option<&str> {
    for quote in ['\'', '"'] {
        if let Some(start) = line.find(quote) {
            let rest = &line[start + 1..];
            if let Some(end) = rest.find(quote) {
                return Some(&rest[..end]);
            }
        }
    }
    None
}

fn extract_raw_imports(content: &str, ext: &str) -> Vec<String> {
    let mut specs = Vec::new();
    for line in content.lines().take(400) {
        let trimmed = line.trim();
        match ext {
            "rs" => {
                if let Some(rest) = trimmed
                    .strip_prefix("mod ")
                    .or_else(|| trimmed.strip_prefix("pub mod "))
                    .or_else(|| trimmed.strip_prefix("pub(crate) mod "))
                {
                    if let Some(name) = rest.strip_suffix(';') {
                        let ident = name.trim();
                        if !ident.is_empty()
                            && ident
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'_')
                        {
                            specs.push(format!("rs-mod:{ident}"));
                        }
                    }
                } else if let Some(rest) = trimmed
                    .strip_prefix("use crate::")
                    .or_else(|| trimmed.strip_prefix("pub use crate::"))
                {
                    if let Some(seg) = rest.split("::").next() {
                        let ident = seg.trim_end_matches(';').trim();
                        if !ident.is_empty()
                            && ident
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'_')
                        {
                            specs.push(format!("rs-crate:{ident}"));
                        }
                    }
                } else if let Some(rest) = trimmed.strip_prefix("use super::") {
                    if let Some(seg) = rest.split("::").next() {
                        let ident = seg.trim_end_matches(';').trim();
                        if !ident.is_empty()
                            && ident
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'_')
                        {
                            specs.push(format!("rs-mod:{ident}"));
                        }
                    }
                }
            }
            "ts" | "tsx" | "js" | "jsx" => {
                let is_import_export = (trimmed.starts_with("import ")
                    || trimmed.starts_with("export "))
                    && trimmed.contains(" from ");
                if is_import_export || trimmed.starts_with("import ") {
                    if let Some(spec) = extract_quoted_specifier(trimmed) {
                        if spec.starts_with('.') {
                            specs.push(spec.to_string());
                        }
                    }
                } else if let Some(idx) = trimmed.find("require(") {
                    if let Some(spec) = extract_quoted_specifier(&trimmed[idx + 8..]) {
                        if spec.starts_with('.') {
                            specs.push(spec.to_string());
                        }
                    }
                }
            }
            "py" => {
                if let Some(rest) = trimmed.strip_prefix("from ") {
                    if let Some((module, _)) = rest.split_once(" import ") {
                        let mod_clean = module.trim();
                        if !mod_clean.is_empty() {
                            specs.push(format!("py:{mod_clean}"));
                        }
                    }
                } else if let Some(rest) = trimmed.strip_prefix("import ") {
                    if let Some(first) = rest.split(',').next() {
                        let mod_clean = first
                            .split_whitespace()
                            .next()
                            .unwrap_or("")
                            .trim();
                        if !mod_clean.is_empty() {
                            specs.push(format!("py:{mod_clean}"));
                        }
                    }
                }
            }
            _ => {}
        }
    }
    specs
}

fn normalize_rel(path: &Path) -> String {
    let mut parts: Vec<String> = Vec::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop();
            }
            Component::Normal(s) => parts.push(s.to_string_lossy().into_owned()),
            _ => {}
        }
    }
    parts.join("/")
}

fn resolve_import_spec(
    from_rel: &str,
    spec: &str,
    known_files: &std::collections::HashSet<String>,
) -> Option<String> {
    let parent = Path::new(from_rel).parent().unwrap_or_else(|| Path::new(""));
    if let Some(mod_name) = spec.strip_prefix("rs-mod:") {
        for cand in [
            parent.join(format!("{mod_name}.rs")),
            parent.join(mod_name).join("mod.rs"),
        ] {
            let rel = normalize_rel(&cand);
            if known_files.contains(&rel) {
                return Some(rel);
            }
        }
        return None;
    }
    if let Some(mod_name) = spec.strip_prefix("rs-crate:") {
        // Find the crate `src/` ancestor for `from_rel` (works for both `src/...` and `src-tauri/src/...`).
        let mut cur = Some(parent);
        while let Some(dir) = cur {
            if dir.file_name().and_then(|n| n.to_str()) == Some("src") {
                for cand in [
                    dir.join(format!("{mod_name}.rs")),
                    dir.join(mod_name).join("mod.rs"),
                ] {
                    let rel = normalize_rel(&cand);
                    if known_files.contains(&rel) {
                        return Some(rel);
                    }
                }
                break;
            }
            cur = dir.parent();
        }
        return None;
    }
    if let Some(py_mod) = spec.strip_prefix("py:") {
        let stripped = py_mod.trim_start_matches('.');
        let dot_count = py_mod.len() - stripped.len();
        let mut base = parent.to_path_buf();
        if dot_count > 1 {
            for _ in 0..(dot_count - 1) {
                base = base.parent().unwrap_or_else(|| Path::new("")).to_path_buf();
            }
        }
        let mod_path = stripped.replace('.', "/");
        if mod_path.is_empty() {
            return None;
        }
        let root_base = if dot_count > 0 { base } else { PathBuf::new() };
        for cand in [
            root_base.join(format!("{mod_path}.py")),
            root_base.join(&mod_path).join("__init__.py"),
        ] {
            let rel = normalize_rel(&cand);
            if known_files.contains(&rel) {
                return Some(rel);
            }
        }
        return None;
    }
    // JS/TS relative specifier.
    let joined = parent.join(spec);
    let candidates = [
        joined.clone(),
        joined.with_extension("ts"),
        joined.with_extension("tsx"),
        joined.with_extension("js"),
        joined.with_extension("jsx"),
        joined.join("index.ts"),
        joined.join("index.tsx"),
        joined.join("index.js"),
        joined.join("index.jsx"),
    ];
    for cand in candidates {
        let rel = normalize_rel(&cand);
        if known_files.contains(&rel) {
            return Some(rel);
        }
    }
    None
}

#[derive(Serialize, Deserialize)]
struct CachedImportGraph {
    fingerprint: String,
    forward: std::collections::HashMap<String, std::collections::BTreeSet<String>>,
    reverse: std::collections::HashMap<String, std::collections::BTreeSet<String>>,
}

type ImportGraphMaps = (
    std::collections::HashMap<String, std::collections::BTreeSet<String>>,
    std::collections::HashMap<String, std::collections::BTreeSet<String>>,
);

fn graph_cache_file_path(root: &Path) -> Option<PathBuf> {
    let base = dirs::cache_dir()?;
    let mut h = 0xcbf29ce484222325u64;
    h = fnv1a_update(h, root.to_string_lossy().as_bytes());
    Some(
        base.join("kova-agent")
            .join("ox-ctx")
            .join(format!("graph-{h:016x}.json")),
    )
}

fn load_or_build_import_graph(root: &Path, files: &[PathBuf]) -> ImportGraphMaps {
    let fingerprint = compute_files_fingerprint(files);
    let cache_path = graph_cache_file_path(root);
    if let Some(ref cp) = cache_path {
        if let Ok(raw) = fs::read_to_string(cp) {
            if let Ok(entry) = serde_json::from_str::<CachedImportGraph>(&raw) {
                if entry.fingerprint == fingerprint {
                    return (entry.forward, entry.reverse);
                }
            }
        }
    }

    let rel_files: Vec<String> = files
        .iter()
        .filter_map(|f| {
            f.strip_prefix(root)
                .ok()
                .map(|p| p.to_string_lossy().replace('\\', "/"))
        })
        .collect();
    let known: std::collections::HashSet<String> = rel_files.iter().cloned().collect();
    let mut forward: std::collections::HashMap<String, std::collections::BTreeSet<String>> =
        std::collections::HashMap::new();
    let mut reverse: std::collections::HashMap<String, std::collections::BTreeSet<String>> =
        std::collections::HashMap::new();

    for (abs, rel) in files.iter().zip(rel_files.iter()) {
        let ext = abs
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(ext.as_str(), "rs" | "ts" | "tsx" | "js" | "jsx" | "py") {
            continue;
        }
        let Ok(content) = fs::read_to_string(abs) else {
            continue;
        };
        for spec in extract_raw_imports(&content, &ext) {
            if let Some(dest) = resolve_import_spec(rel, &spec, &known) {
                if dest != *rel {
                    forward.entry(rel.clone()).or_default().insert(dest.clone());
                    reverse.entry(dest).or_default().insert(rel.clone());
                }
            }
        }
    }

    if let Some(ref cp) = cache_path {
        if let Some(parent) = cp.parent() {
            if fs::create_dir_all(parent).is_ok() {
                let entry = CachedImportGraph {
                    fingerprint,
                    forward: forward.clone(),
                    reverse: reverse.clone(),
                };
                if let Ok(bytes) = serde_json::to_vec(&entry) {
                    let tmp = cp.with_extension(format!("graph-tmp-{}", std::process::id()));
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
    (forward, reverse)
}

/// Computes direct imports, reverse callers (`importedBy`), and bounded transitive
/// neighbors for a source file inside `repo_cwd`. Blocks path traversal and
/// symlink escapes outside the repository root.
#[tauri::command]
pub fn ox_related_files(
    path: String,
    repo_cwd: Option<String>,
    max_depth: Option<usize>,
) -> Result<RelatedFilesResult, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || has_traversal(trimmed) || Path::new(trimmed).is_absolute() {
        return Err("invalid relative path".to_string());
    }
    let root = resolve_repo(repo_cwd)?;
    let target_abs = fs::canonicalize(root.join(trimmed))
        .map_err(|e| format!("target file not found: {e}"))?;
    if !target_abs.starts_with(&root) || !target_abs.is_file() {
        return Err("target path escapes repository root".to_string());
    }
    let target_rel = target_abs
        .strip_prefix(&root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .map_err(|_| "failed computing relative target path".to_string())?;

    let mut files = Vec::new();
    collect_source_files(&root, &mut files);
    files.sort();

    let (forward, reverse) = load_or_build_import_graph(&root, &files);

    let direct_imports: Vec<String> = forward
        .get(&target_rel)
        .map(|s| s.iter().take(MAX_RELATED_FILES).cloned().collect())
        .unwrap_or_default();
    let direct_importers: Vec<String> = reverse
        .get(&target_rel)
        .map(|s| s.iter().take(MAX_RELATED_FILES).cloned().collect())
        .unwrap_or_default();

    let depth_limit = max_depth.unwrap_or(2).clamp(1, 3);
    let mut visited: std::collections::HashSet<String> = std::collections::HashSet::new();
    visited.insert(target_rel.clone());
    for p in direct_imports.iter().chain(direct_importers.iter()) {
        visited.insert(p.clone());
    }

    let mut frontier: Vec<String> = direct_imports
        .iter()
        .chain(direct_importers.iter())
        .cloned()
        .collect();
    let mut transitive = std::collections::BTreeSet::new();
    for _ in 1..depth_limit {
        let mut next = Vec::new();
        for node in frontier {
            let neighbors = forward
                .get(&node)
                .into_iter()
                .flatten()
                .chain(reverse.get(&node).into_iter().flatten());
            for n in neighbors {
                if visited.insert(n.clone()) {
                    transitive.insert(n.clone());
                    next.push(n.clone());
                }
            }
        }
        frontier = next;
        if frontier.is_empty() || transitive.len() >= MAX_RELATED_FILES {
            break;
        }
    }

    Ok(RelatedFilesResult {
        target: target_rel,
        imports: direct_imports,
        imported_by: direct_importers,
        transitive: transitive.into_iter().take(MAX_RELATED_FILES).collect(),
    })
}

const MAX_FUNCTION_EDGES: usize = 64;

// ---------------------------------------------------------------------------
// Function-level Code Graph (`ox_function_edges`)
// ---------------------------------------------------------------------------
// Tracks caller -> callee edges inside a single file so the agent can answer
// change-impact questions ("if I edit scheduler.rs, which functions break?")
// and scope skill suggestions by graph proximity (#257, #231).
// Disk-cached under <cache_dir>/kova-agent/ox-ctx/keyed by file fingerprint.

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FunctionEdge {
    pub caller: String,
    pub callee: String,
    pub file: String,
    pub line: usize,
}

#[derive(Serialize, Deserialize)]
struct CachedFunctionGraph {
    fingerprint: String,
    edges: Vec<FunctionEdge>,
}

fn function_graph_cache_file_path(abs_path: &Path) -> Option<PathBuf> {
    let base = dirs::cache_dir()?;
    let mut h = 0xcbf29ce484222325u64;
    h = fnv1a_update(h, abs_path.to_string_lossy().as_bytes());
    Some(
        base.join("kova-agent")
            .join("ox-ctx")
            .join(format!("func-{h:016x}.json")),
    )
}

fn compute_file_fingerprint(abs_path: &Path) -> String {
    let mut h = 0xcbf29ce484222325u64;
    if let Ok(meta) = fs::metadata(abs_path) {
        if let Ok(ts) = meta.modified() {
            h = fnv1a_update(h, &ts.elapsed().unwrap_or_default().as_nanos().to_le_bytes());
        }
        h = fnv1a_update(h, &meta.len().to_le_bytes());
    }
    if let Ok(content) = fs::read(abs_path) {
        h = fnv1a_update(h, &content);
    }
    format!("{h:016x}")
}

/// Extracts function definitions and call sites from Rust source.
/// Heuristic: `fn <name>` defines a function; `<ident>(` at statement start
/// or after `.` indicates a call. Not a full parser — good enough for graph
/// edges used in change-impact scoping.
fn extract_function_edges(rel_path: &str, content: &str) -> Vec<FunctionEdge> {
    let mut edges: Vec<FunctionEdge> = Vec::new();
    let mut current_fn: Option<String> = None;

    for (line_no, line) in content.lines().enumerate() {
        let trimmed = line.trim();

        // Function definition: `fn name(...)` or `async fn name(...)`
        if let Some(rest) = trimmed.strip_prefix("pub fn ")
            .or_else(|| trimmed.strip_prefix("fn "))
            .or_else(|| trimmed.strip_prefix("pub(crate) fn "))
            .or_else(|| trimmed.strip_prefix("pub(async) fn "))
            .or_else(|| trimmed.strip_prefix("async fn "))
        {
            let name: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            if !name.is_empty() {
                current_fn = Some(name.clone());
                edges.push(FunctionEdge {
                    caller: name.clone(),
                    callee: format!("{name}::definition"),
                    file: rel_path.to_string(),
                    line: line_no + 1,
                });
            }
            continue;
        }

        // Impl block: `impl Name {` or `impl Trait for Name {`
        if trimmed.starts_with("impl ") {
            let name: String = trimmed
                .split_whitespace()
                .nth(1)
                .unwrap_or("")
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            if !name.is_empty() {
                current_fn = Some(format!("impl {name}"));
            }
            continue;
        }

        // Close of impl/fn scope: reset current context at `}` at column 0
        if trimmed == "}" {
            current_fn = None;
            continue;
        }

        // Call site: `<ident>(` or `.<ident>(` — only when inside a function
        if let Some(ref caller) = current_fn {
            let callers = if let Some(dot) = trimmed.rfind('.') {
                let after_dot = &trimmed[dot + 1..];
                let name: String = after_dot
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                    .collect();
                if !name.is_empty() && after_dot.starts_with(&name) {
                    Some(name)
                } else {
                    None
                }
            } else {
                // `<ident>(` at start of a statement
                let name: String = trimmed
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                    .collect();
                if !name.is_empty()
                    && trimmed.len() > name.len()
                    && trimmed.as_bytes()[name.len()] == b'('
                    && !["if", "while", "for", "loop", "match", "unsafe", "async"]
                        .contains(&name.as_str())
                {
                    Some(name)
                } else {
                    None
                }
            };
            if let Some(callee) = callers {
                if callee.as_str() != caller.as_str() {
                    edges.push(FunctionEdge {
                        caller: caller.clone(),
                        callee,
                        file: rel_path.to_string(),
                        line: line_no + 1,
                    });
                }
            }
        }
    }

    edges
}

fn load_or_build_function_graph(abs_path: &Path, rel_path: &str) -> Vec<FunctionEdge> {
    let cache_path = function_graph_cache_file_path(abs_path);
    if let Some(ref cp) = cache_path {
        let fingerprint = compute_file_fingerprint(abs_path);
        if let Ok(raw) = fs::read_to_string(cp) {
            if let Ok(entry) = serde_json::from_str::<CachedFunctionGraph>(&raw) {
                if entry.fingerprint == fingerprint {
                    return entry.edges;
                }
            }
        }
    }

    let Ok(content) = fs::read_to_string(abs_path) else {
        return Vec::new();
    };
    let edges = extract_function_edges(rel_path, &content);

    if let Some(ref cp) = cache_path {
        if let Some(parent) = cp.parent() {
            if fs::create_dir_all(parent).is_ok() {
                let entry = CachedFunctionGraph {
                    fingerprint: compute_file_fingerprint(abs_path),
                    edges: edges.clone(),
                };
                if let Ok(bytes) = serde_json::to_vec(&entry) {
                    let tmp = cp.with_extension(format!("func-tmp-{}", std::process::id()));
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
    edges
}

/// Returns function-level caller -> callee edges for a single source file.
/// Used for change-impact scoping and skill-suggestion proximity (#257).
#[tauri::command]
pub fn ox_function_edges(
    path: String,
    repo_cwd: Option<String>,
) -> Result<Vec<FunctionEdge>, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || has_traversal(trimmed) || Path::new(trimmed).is_absolute() {
        return Err("invalid relative path".to_string());
    }
    let root = resolve_repo(repo_cwd)?;
    let target_abs = fs::canonicalize(root.join(trimmed))
        .map_err(|e| format!("target file not found: {e}"))?;
    if !target_abs.starts_with(&root) || !target_abs.is_file() {
        return Err("target path escapes repository root".to_string());
    }
    let target_rel = target_abs
        .strip_prefix(&root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .map_err(|_| "failed computing relative target path".to_string())?;

    let ext = target_abs
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "rs" {
        return Err("function graph currently supports Rust (.rs) files only".to_string());
    }

    let mut edges = load_or_build_function_graph(&target_abs, &target_rel);
    edges.truncate(MAX_FUNCTION_EDGES);
    Ok(edges)
}

// ---------------------------------------------------------------------------
// Structural File Outline (`ox_outline`, inspired by Zed)
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OutlineResult {
    pub path: String,
    pub total_lines: usize,
    pub outline_lines: usize,
    pub original_bytes: usize,
    pub outline_bytes: usize,
    pub saved_pct: f32,
    pub outline: String,
    #[serde(default)]
    pub cached: bool,
}

#[derive(Serialize, Deserialize)]
struct CachedOutline {
    fingerprint: String,
    result: OutlineResult,
}

fn outline_cache_file_path(abs_path: &Path) -> Option<PathBuf> {
    let base = dirs::cache_dir()?;
    let mut h = 0xcbf29ce484222325u64;
    h = fnv1a_update(h, abs_path.to_string_lossy().as_bytes());
    Some(
        base.join("kova-agent")
            .join("ox-ctx")
            .join(format!("outline-{h:016x}.json")),
    )
}

fn is_outline_line(trimmed: &str, ext: &str) -> bool {
    if is_symbol_line(trimmed, ext) {
        return true;
    }
    match ext {
        "rs" => {
            trimmed.starts_with("impl ")
                || trimmed.starts_with("impl<")
                || trimmed.starts_with("pub(crate) fn ")
                || trimmed.starts_with("async fn ")
                || trimmed.starts_with("pub(crate) struct ")
                || trimmed.starts_with("struct ")
                || trimmed.starts_with("enum ")
                || trimmed.starts_with("trait ")
                || trimmed.starts_with("pub mod ")
        }
        "ts" | "tsx" | "js" | "jsx" => {
            trimmed.starts_with("function ")
                || trimmed.starts_with("async function ")
                || trimmed.starts_with("class ")
                || trimmed.starts_with("interface ")
                || trimmed.starts_with("type ")
        }
        "md" => trimmed.starts_with('#'),
        _ => false,
    }
}

/// Returns a compact, line-numbered structural outline (signatures & headings
/// only, function bodies collapsed) for a file strictly inside `repo_cwd`.
#[tauri::command]
pub fn ox_outline(path: String, repo_cwd: Option<String>) -> Result<OutlineResult, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || has_traversal(trimmed) || Path::new(trimmed).is_absolute() {
        return Err("invalid relative path".to_string());
    }
    let root = resolve_repo(repo_cwd)?;
    let abs = fs::canonicalize(root.join(trimmed))
        .map_err(|e| format!("outline target not found: {e}"))?;
    if !abs.starts_with(&root) || !abs.is_file() {
        return Err("outline path escapes repository root".to_string());
    }
    let fingerprint = compute_files_fingerprint(std::slice::from_ref(&abs));
    let cache_path = outline_cache_file_path(&abs);
    if let Some(ref cp) = cache_path {
        if let Ok(raw_cache) = fs::read_to_string(cp) {
            if let Ok(entry) = serde_json::from_str::<CachedOutline>(&raw_cache) {
                if entry.fingerprint == fingerprint {
                    let mut hit = entry.result;
                    hit.cached = true;
                    return Ok(hit);
                }
            }
        }
    }
    let raw = fs::read_to_string(&abs).map_err(|e| format!("outline read failed: {e}"))?;
    let ext = abs
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let original_bytes = raw.len();
    let mut total_lines = 0usize;
    let mut out_lines = Vec::new();
    for (idx, line) in raw.lines().enumerate() {
        total_lines += 1;
        let t = line.trim();
        if is_outline_line(t, &ext) {
            let sig: String = t.chars().take(120).collect();
            out_lines.push(format!("L{}: {sig}", idx + 1));
            if out_lines.len() >= 200 {
                break;
            }
        }
    }
    let outline = out_lines.join("\n");
    let outline_bytes = outline.len();
    let saved_pct = if original_bytes > 0 {
        ((1.0 - (outline_bytes as f32 / original_bytes as f32)) * 100.0).clamp(0.0, 100.0)
    } else {
        0.0
    };
    let result = OutlineResult {
        path: trimmed.replace('\\', "/"),
        total_lines,
        outline_lines: out_lines.len(),
        original_bytes,
        outline_bytes,
        saved_pct,
        outline,
        cached: false,
    };
    if let Some(ref cp) = cache_path {
        if let Some(parent) = cp.parent() {
            if fs::create_dir_all(parent).is_ok() {
                let entry = CachedOutline {
                    fingerprint,
                    result: result.clone(),
                };
                if let Ok(bytes) = serde_json::to_vec(&entry) {
                    let tmp = cp.with_extension(format!("outline-tmp-{}", std::process::id()));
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
    Ok(result)
}

// ---------------------------------------------------------------------------
// ACI Pre-Write Syntax Gate (`ox_syntax_check`, inspired by SWE-agent)
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyntaxIssue {
    pub line: usize,
    pub message: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyntaxCheckResult {
    pub ok: bool,
    pub language: String,
    pub errors: Vec<SyntaxIssue>,
}

/// Fast zero-dependency pre-write syntax gate (JSON strict parse + balanced
/// delimiter/quote check for Rust/TS/JS/Python) returning line-numbered issues.
#[tauri::command]
pub fn ox_syntax_check(content: String, extension: String) -> SyntaxCheckResult {
    let ext = extension.trim().trim_start_matches('.').to_ascii_lowercase();
    if ext == "json" {
        return match serde_json::from_str::<serde_json::Value>(&content) {
            Ok(_) => SyntaxCheckResult {
                ok: true,
                language: "json".to_string(),
                errors: Vec::new(),
            },
            Err(e) => SyntaxCheckResult {
                ok: false,
                language: "json".to_string(),
                errors: vec![SyntaxIssue {
                    line: e.line(),
                    message: e.to_string(),
                }],
            },
        };
    }

    let mut errors = Vec::new();
    let mut stack: Vec<(char, usize)> = Vec::new();
    let mut in_string: Option<(char, usize)> = None;
    let mut in_block_comment = false;
    let is_py = ext == "py";

    for (idx, line) in content.lines().enumerate() {
        let ln = idx + 1;
        let chars: Vec<char> = line.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            let next = chars.get(i + 1).copied();

            if in_block_comment {
                if c == '*' && next == Some('/') {
                    in_block_comment = false;
                    i += 2;
                    continue;
                }
                i += 1;
                continue;
            }

            if let Some((q, _)) = in_string {
                if c == '\\' {
                    i += 2;
                    continue;
                }
                if c == q {
                    in_string = None;
                }
                i += 1;
                continue;
            }

            // Skip line/block comments outside strings.
            if is_py && c == '#' {
                break;
            }
            if !is_py && c == '/' && next == Some('/') {
                break;
            }
            if !is_py && c == '/' && next == Some('*') {
                in_block_comment = true;
                i += 2;
                continue;
            }

            // Rust lifetimes like `'a` aren't unclosed char literals.
            if c == '\'' && ext == "rs" {
                let is_char_lit = chars.get(i + 2) == Some(&'\'')
                    || (chars.get(i + 1) == Some(&'\\') && chars.get(i + 3) == Some(&'\''));
                if !is_char_lit {
                    i += 1;
                    continue;
                }
            }

            if matches!(c, '"' | '\'') {
                in_string = Some((c, ln));
                i += 1;
                continue;
            }

            match c {
                '(' | '{' | '[' => stack.push((c, ln)),
                ')' | '}' | ']' => {
                    let expected = match c {
                        ')' => '(',
                        '}' => '{',
                        _ => '[',
                    };
                    match stack.pop() {
                        Some((open, _)) if open == expected => {}
                        Some((open, open_ln)) => errors.push(SyntaxIssue {
                            line: ln,
                            message: format!(
                                "mismatched closing '{c}'; expected match for '{open}' opened at line {open_ln}"
                            ),
                        }),
                        None => errors.push(SyntaxIssue {
                            line: ln,
                            message: format!("unexpected closing '{c}' with no matching opener"),
                        }),
                    }
                }
                _ => {}
            }
            i += 1;
        }
    }

    if let Some((q, ln)) = in_string {
        errors.push(SyntaxIssue {
            line: ln,
            message: format!("unclosed string literal ({q})"),
        });
    }
    if in_block_comment {
        errors.push(SyntaxIssue {
            line: content.lines().count().max(1),
            message: "unclosed block comment /*".to_string(),
        });
    }
    for (open, ln) in stack {
        errors.push(SyntaxIssue {
            line: ln,
            message: format!("unclosed delimiter '{open}'"),
        });
    }

    SyntaxCheckResult {
        ok: errors.is_empty(),
        language: ext,
        errors,
    }
}

// ---------------------------------------------------------------------------
// Project Context Auto-Discovery & `@file` / `@diff` Expansion (vs Hermes)
// ---------------------------------------------------------------------------

const CONTEXT_CANDIDATES: &[&str] = &[
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
    ".hermes.md",
    ".cursorrules",
    "SOUL.md",
    "OPENCODE_HANDOFF.md",
];
const MAX_DISCOVER_BYTES: usize = 24 * 1024;
const MAX_EXPAND_REF_BYTES: usize = 12 * 1024;

fn read_text_prefix(path: &Path, limit: usize) -> std::io::Result<(String, bool)> {
    let mut bytes = Vec::new();
    File::open(path)?.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    let truncated = bytes.len() > limit;
    bytes.truncate(limit);
    match String::from_utf8(bytes) {
        Ok(text) => Ok((text, truncated)),
        Err(e) if truncated && e.utf8_error().error_len().is_none() => {
            let valid = e.utf8_error().valid_up_to();
            let mut bytes = e.into_bytes();
            bytes.truncate(valid);
            Ok((String::from_utf8(bytes).expect("validated UTF-8 prefix"), true))
        }
        Err(e) => Err(std::io::Error::new(std::io::ErrorKind::InvalidData, e)),
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredContextFile {
    pub path: String,
    pub bytes: usize,
    pub truncated: bool,
    pub content: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverContextResult {
    pub repo_cwd: String,
    pub total_bytes: usize,
    pub files: Vec<DiscoveredContextFile>,
}

/// Automatically discovers project instruction files (`AGENTS.md`, `CLAUDE.md`,
/// `GEMINI.md`, `.hermes.md`, `.cursorrules`, `SOUL.md`, `OPENCODE_HANDOFF.md`)
/// strictly inside `repo_cwd` with a bounded total byte budget.
#[tauri::command]
pub fn ox_discover_context(repo_cwd: Option<String>) -> Result<DiscoverContextResult, String> {
    let root = resolve_repo(repo_cwd)?;
    let mut files = Vec::new();
    let mut total_bytes = 0usize;

    for name in CONTEXT_CANDIDATES {
        if total_bytes >= MAX_DISCOVER_BYTES {
            break;
        }
        let candidate = root.join(name);
        if !candidate.is_file() {
            continue;
        }
        let Ok(canon) = fs::canonicalize(&candidate) else {
            continue;
        };
        if !canon.starts_with(&root) {
            continue;
        }
        let remaining = MAX_DISCOVER_BYTES.saturating_sub(total_bytes);
        let Ok((content, truncated)) = read_text_prefix(&canon, remaining) else {
            continue;
        };
        total_bytes += content.len();
        files.push(DiscoveredContextFile {
            path: (*name).to_string(),
            bytes: content.len(),
            truncated,
            content,
        });
    }

    Ok(DiscoverContextResult {
        repo_cwd: root.to_string_lossy().to_string(),
        total_bytes,
        files,
    })
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExpandedRef {
    pub token: String,
    pub ok: bool,
    pub bytes: usize,
    pub content: String,
}

/// Safely expands inline `@path/to/file` and `@diff` tokens inside a prompt.
/// Blocks traversal (`../`), absolute paths, and symlink escapes outside `repo_cwd`.
#[tauri::command]
pub fn ox_expand_refs(text: String, repo_cwd: Option<String>) -> Result<Vec<ExpandedRef>, String> {
    let root = resolve_repo(repo_cwd)?;
    let mut seen = std::collections::HashSet::new();
    let mut results = Vec::new();

    for raw_tok in text.split_whitespace() {
        let Some(after_at) = raw_tok.strip_prefix('@') else {
            continue;
        };
        let cleaned = after_at
            .trim_matches(|c: char| matches!(c, ',' | ';' | ')' | ']' | '"' | '\'' | '`'));
        if cleaned.is_empty() || !seen.insert(cleaned.to_string()) {
            continue;
        }
        if results.len() >= 10 {
            break;
        }
        if cleaned == "diff" {
            let out = crate::util::no_window(std::process::Command::new("git"))
                .args(["diff", "--stat", "-p"])
                .current_dir(&root)
                .output();
            match out {
                Ok(res) if res.status.success() => {
                    let s = String::from_utf8_lossy(&res.stdout).into_owned();
                    let cut = if s.len() > MAX_EXPAND_REF_BYTES {
                        s.floor_char_boundary(MAX_EXPAND_REF_BYTES)
                    } else {
                        s.len()
                    };
                    let body = s[..cut].to_string();
                    results.push(ExpandedRef {
                        token: "@diff".to_string(),
                        ok: true,
                        bytes: body.len(),
                        content: body,
                    });
                }
                Ok(res) => results.push(ExpandedRef {
                    token: "@diff".to_string(),
                    ok: false,
                    bytes: 0,
                    content: String::from_utf8_lossy(&res.stderr).trim().to_string(),
                }),
                Err(e) => results.push(ExpandedRef {
                    token: "@diff".to_string(),
                    ok: false,
                    bytes: 0,
                    content: format!("git diff failed: {e}"),
                }),
            }
            continue;
        }

        // Only expand path-like refs (contains `/` or `.`) so `@username` mentions are skipped.
        if !cleaned.contains('/') && !cleaned.contains('.') {
            continue;
        }
        if has_traversal(cleaned) || Path::new(cleaned).is_absolute() {
            results.push(ExpandedRef {
                token: format!("@{cleaned}"),
                ok: false,
                bytes: 0,
                content: "blocked: path escapes repository root".to_string(),
            });
            continue;
        }
        match fs::canonicalize(root.join(cleaned)) {
            Ok(canon) if canon.starts_with(&root) && canon.is_file() => match read_text_prefix(&canon, MAX_EXPAND_REF_BYTES) {
                Ok((body, _)) => {
                    results.push(ExpandedRef {
                        token: format!("@{cleaned}"),
                        ok: true,
                        bytes: body.len(),
                        content: body,
                    });
                }
                Err(e) => results.push(ExpandedRef {
                    token: format!("@{cleaned}"),
                    ok: false,
                    bytes: 0,
                    content: format!("read failed: {e}"),
                }),
            },
            _ => results.push(ExpandedRef {
                token: format!("@{cleaned}"),
                ok: false,
                bytes: 0,
                content: "not found or outside repository root".to_string(),
            }),
        }
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_prefix_bounds_reads_and_preserves_utf8() {
        let path = std::env::temp_dir().join(format!("kova-prefix-{}", std::process::id()));
        fs::write(&path, "abéxyz").unwrap();
        assert_eq!(read_text_prefix(&path, 3).unwrap(), ("ab".into(), true));
        assert_eq!(read_text_prefix(&path, 4).unwrap(), ("abé".into(), true));
        assert_eq!(read_text_prefix(&path, 7).unwrap(), ("abéxyz".into(), false));
        fs::write(&path, [0xff]).unwrap();
        assert!(read_text_prefix(&path, 3).is_err());
        let _ = fs::remove_file(path);
    }

    #[test]
    fn trim_output_strips_ansi_and_dedups() {
        let raw = "\x1b[31merror\x1b[0m: boom\n".repeat(40);
        let res = ox_trim_output(raw, Some(20));
        assert!(!res.output.contains("\x1b["));
        assert!(res.trimmed_bytes < res.original_bytes);
        assert!(res.saved_pct > 50.0);
    }

    #[test]
    fn related_files_resolves_rust_ts_and_transitive_edges() {
        let dir = std::env::temp_dir().join(format!("kova-rel-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).expect("mkdir src");
        fs::write(dir.join("src/util.rs"), "pub fn helper() {}\n").expect("write util");
        fs::write(
            dir.join("src/core.rs"),
            "use crate::util::helper;\npub fn run() { helper(); }\n",
        )
        .expect("write core");
        fs::write(
            dir.join("src/main.rs"),
            "mod core;\nmod util;\nfn main() { core::run(); }\n",
        )
        .expect("write main");

        let rel = ox_related_files(
            "src/core.rs".to_string(),
            Some(dir.to_string_lossy().to_string()),
            Some(2),
        )
        .expect("related rust");
        assert!(rel.imports.contains(&"src/util.rs".to_string()));
        assert!(rel.imported_by.contains(&"src/main.rs".to_string()));

        // TS relative import check.
        fs::write(dir.join("src/api.ts"), "export const ping = () => 1;\n").expect("write api");
        fs::write(
            dir.join("src/view.tsx"),
            "import { ping } from './api';\nexport const v = ping();\n",
        )
        .expect("write view");
        let ts_rel = ox_related_files(
            "src/view.tsx".to_string(),
            Some(dir.to_string_lossy().to_string()),
            Some(2),
        )
        .expect("related ts");
        assert!(ts_rel.imports.contains(&"src/api.ts".to_string()));

        // Traversal must be rejected.
        assert!(ox_related_files(
            "../secret.rs".to_string(),
            Some(dir.to_string_lossy().to_string()),
            None,
        )
        .is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repo_map_pagerank_places_central_imported_file_first() {
        let dir = std::env::temp_dir().join(format!("kova-pr-map-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).expect("mkdir src");
        // Named `z_hub.rs` so lexicographical sort would put it LAST,
        // proving PageRank promotes it ahead of leaf files that import it.
        fs::write(dir.join("src/z_hub.rs"), "pub fn core_api() {}\n").expect("write hub");
        fs::write(dir.join("src/a_leaf.rs"), "use crate::z_hub::core_api;\npub fn a() { core_api(); }\n").expect("write a");
        fs::write(dir.join("src/b_leaf.rs"), "use crate::z_hub::core_api;\npub fn b() { core_api(); }\n").expect("write b");

        let res = ox_repo_map(Some(dir.to_string_lossy().to_string()), Some(4096)).expect("map");
        let first_line = res.map.lines().next().unwrap_or("");
        assert_eq!(first_line, "src/z_hub.rs", "central imported hub must rank first, got:\n{}", res.map);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn outline_collapses_bodies_and_syntax_check_catches_errors() {
        let dir = std::env::temp_dir().join(format!("kova-outline-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("mkdir");
        let sample = "pub fn alpha(x: i32) -> i32 {\n    let a = x + 1;\n    let b = a * 2;\n    let c = b + 3;\n    let d = c * 4;\n    d\n}\n\npub struct Widget {\n    pub id: u64,\n}\n";
        fs::write(dir.join("lib.rs"), sample).expect("write");

        let out = ox_outline("lib.rs".to_string(), Some(dir.to_string_lossy().to_string()))
            .expect("outline");
        assert!(out.outline.contains("pub fn alpha"));
        assert!(out.outline.contains("pub struct Widget"));
        assert!(!out.outline.contains("let a = x + 1"));
        assert!(out.saved_pct > 50.0);

        assert!(ox_syntax_check("{\"ok\": true}".to_string(), "json".to_string()).ok);
        let bad_json = ox_syntax_check("{\"ok\": }".to_string(), "json".to_string());
        assert!(!bad_json.ok);
        assert_eq!(bad_json.errors[0].line, 1);

        let bad_rs = ox_syntax_check("fn f<'a>(x: &'a str) { println!(\"hi\"); ".to_string(), "rs".to_string());
        assert!(!bad_rs.ok);
        assert!(bad_rs.errors[0].message.contains("unclosed delimiter '{'"));

        let ok_rs = ox_syntax_check("fn f<'a>(x: &'a str) { let _ = x; }".to_string(), "rs".to_string());
        assert!(ok_rs.ok);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn discover_context_and_expand_refs_work_and_block_traversal() {
        let dir = std::env::temp_dir().join(format!("kova-disc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("mkdir");
        fs::write(dir.join("AGENTS.md"), "# Agent Rules\n").expect("write agents");
        fs::write(dir.join("note.txt"), "hello world").expect("write note");

        let disc = ox_discover_context(Some(dir.to_string_lossy().to_string())).expect("discover");
        assert_eq!(disc.files.len(), 1);
        assert_eq!(disc.files[0].path, "AGENTS.md");

        let refs = ox_expand_refs(
            "Check @note.txt and ping @rahat and block @../secret.txt".to_string(),
            Some(dir.to_string_lossy().to_string()),
        )
        .expect("expand");
        assert_eq!(refs.len(), 2); // `@rahat` skipped cleanly
        assert!(refs[0].ok && refs[0].content == "hello world");
        assert!(!refs[1].ok && refs[1].content.contains("blocked"));

        let _ = fs::remove_dir_all(&dir);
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
    fn outline_cache_hits_and_invalidates_on_change() {
        let dir = std::env::temp_dir().join(format!("kova-outline-cache-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("mkdir");
        let file = dir.join("mod.rs");
        fs::write(&file, "pub fn one() {}\n").expect("write");

        let first = ox_outline("mod.rs".to_string(), Some(dir.to_string_lossy().to_string()))
            .expect("first outline");
        assert!(!first.cached);
        assert!(first.outline.contains("pub fn one()"));

        let second = ox_outline("mod.rs".to_string(), Some(dir.to_string_lossy().to_string()))
            .expect("second outline");
        assert!(second.cached);
        assert_eq!(second.outline, first.outline);

        fs::write(&file, "pub fn one() {}\npub fn two() {}\n").expect("rewrite");
        let third = ox_outline("mod.rs".to_string(), Some(dir.to_string_lossy().to_string()))
            .expect("third outline");
        assert!(!third.cached);
        assert!(third.outline.contains("pub fn two()"));

        if let Some(cp) = outline_cache_file_path(&fs::canonicalize(&file).unwrap()) {
            let _ = fs::remove_file(cp);
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn related_files_writes_and_reuses_import_graph_cache() {
        let dir = std::env::temp_dir().join(format!("kova-graph-cache-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).expect("mkdir");
        fs::write(dir.join("src/util.rs"), "pub fn help() {}\n").expect("util");
        fs::write(
            dir.join("src/main.rs"),
            "use crate::util::help;\npub fn main() { help(); }\n",
        )
        .expect("main");

        let first = ox_related_files(
            "src/main.rs".to_string(),
            Some(dir.to_string_lossy().to_string()),
            Some(1),
        )
        .expect("first related");
        assert!(first.imports.contains(&"src/util.rs".to_string()));
        let cp = graph_cache_file_path(&fs::canonicalize(&dir).unwrap()).expect("cache path");
        assert!(cp.exists(), "import graph cache should be written");

        let second = ox_related_files(
            "src/util.rs".to_string(),
            Some(dir.to_string_lossy().to_string()),
            Some(1),
        )
        .expect("second related");
        assert!(second.imported_by.contains(&"src/main.rs".to_string()));

        let _ = fs::remove_file(cp);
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
