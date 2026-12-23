use serde::Serialize;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Component, Path, PathBuf};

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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoMapResult {
    pub files_scanned: usize,
    pub bytes: usize,
    pub truncated: bool,
    pub map: String,
}

/// Generates a deterministic, byte-stable Repo Map (files + top-level symbols)
/// ideal as a cacheable prompt prefix for Claude Code / Codex / Gemini.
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

    let mut out = String::new();
    let mut truncated = false;

    for path in &files {
        let rel = path
            .strip_prefix(&root)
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

    Ok(RepoMapResult {
        files_scanned: files.len(),
        bytes: out.len(),
        truncated,
        map: out,
    })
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolHit {
    pub file: String,
    pub line: usize,
    pub signature: String,
}

/// Bounded symbol search returning compact `{ file, line, signature }` hits.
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

    let mut hits = Vec::new();
    for path in &files {
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if !matches!(ext, "rs" | "ts" | "tsx" | "js" | "jsx" | "py") {
            continue;
        }
        let Ok(file) = File::open(path) else { continue };
        let rel = path
            .strip_prefix(&root)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/");
        for (idx, line) in BufReader::new(file).lines().enumerate() {
            let Ok(line) = line else { break };
            let trimmed = line.trim();
            if is_symbol_line(trimmed, ext) && trimmed.to_ascii_lowercase().contains(&q) {
                hits.push(SymbolHit {
                    file: rel.clone(),
                    line: idx + 1,
                    signature: trimmed.chars().take(120).collect(),
                });
                if hits.len() >= MAX_SEARCH_HITS {
                    return Ok(hits);
                }
            }
        }
    }
    Ok(hits)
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
}
