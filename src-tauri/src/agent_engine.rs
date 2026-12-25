//! Native Rust Multi-Turn Tool-Calling Agent Engine.
//!
//! Executes autonomous tool-calling loops directly in Rust across all 26
//! built-in providers (OpenAI-compatible + Anthropic native `tool_use`) and
//! custom OpenAI-compatible gateways, backed by:
//! - Event-sourced SHA-256 hash-chained session logs (`agent_store.rs`)
//! - Bundled SQLite FTS5 progressive-disclosure memory (`agent_store.rs`)
//! - Capability-gated repo-contained tools (zero shell interpolation, symlink
//!   escape checks, allowlisted binaries, redacted outputs)
//! - Governor circuit breakers, budget checks, and in-process Vault keys.

use crate::agent_exec::{build_curl_config, ApiProtocol, HttpRequestPlan};
use crate::agent_store::{
    append_event, create_session, recall_memories_context, save_memory, search_memories,
    AgentStoreState,
};
use crate::extensions::{build_session_extensions_context, call_enabled_mcp_tool};
use crate::governor::{harness_budget_check, open_breaker_ids, record_breaker_internal};
use crate::harness::{read_trusted_repos, resolve_trusted_repo_with_list, HarnessLock};
use crate::providers::{default_providers, lookup_provider_base_url, validate_base_url};
use crate::secrets::read_secret_internal;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::State;

static ENGINE_RUN_SEQ: AtomicU64 = AtomicU64::new(1);

const DEFAULT_MAX_TURNS: usize = 12;
const HARD_MAX_TURNS: usize = 25;
const MAX_TOOL_OUTPUT_BYTES: usize = 24 * 1024;
const MAX_WRITE_BYTES: usize = 256 * 1024;
const MAX_SEARCH_MATCHES: usize = 50;
const MAX_STORED_ENGINE_RUNS: usize = 16;
const HTTP_TURN_TIMEOUT_SECS: u64 = 90;

const ALLOWED_EXEC_BINS: &[&str] = &[
    "cargo", "rustc", "npm", "npx", "node", "git", "pytest", "python3", "ruff", "tsc", "eslint",
    "rg", "ls", "cat", "wc", "go",
];

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EngineRunStatus {
    Running,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub args: Value,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ToolOutcome {
    pub call_id: String,
    pub name: String,
    pub ok: bool,
    pub output: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct TurnResponse {
    pub text: String,
    pub tool_calls: Vec<ToolCall>,
    pub input_tokens: u64,
    pub output_tokens: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EngineUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EngineRunSnapshot {
    pub run_id: String,
    pub session_id: String,
    pub status: EngineRunStatus,
    pub turns: usize,
    pub text: String,
    pub tool_calls: Vec<ToolOutcome>,
    pub usage: EngineUsage,
    pub error: Option<String>,
    pub done: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EngineRunHandle {
    pub run_id: String,
    pub session_id: String,
}

struct EngineRunEntry {
    snap: Arc<Mutex<EngineRunSnapshot>>,
    cancelled: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct AgentEngineState(Mutex<HashMap<String, EngineRunEntry>>);

impl AgentEngineState {
    pub fn cancel_all(&self) {
        if let Ok(runs) = self.0.lock() {
            for r in runs.values() {
                r.cancelled.store(true, Ordering::Relaxed);
            }
        }
    }
}

/// JSON Schema declarations exposed to both OpenAI-compatible and Anthropic APIs.
pub fn tool_definitions_openai() -> Value {
    json!([
        { "type": "function", "function": {
            "name": "read_file",
            "description": "Read a UTF-8 file inside the trusted repository (1-indexed line range optional).",
            "parameters": { "type": "object", "required": ["path"], "properties": {
                "path": { "type": "string" },
                "startLine": { "type": "integer" },
                "endLine": { "type": "integer" }
            }}
        }},
        { "type": "function", "function": {
            "name": "write_file",
            "description": "Write or create a UTF-8 file strictly inside the trusted repository.",
            "parameters": { "type": "object", "required": ["path", "content"], "properties": {
                "path": { "type": "string" },
                "content": { "type": "string" }
            }}
        }},
        { "type": "function", "function": {
            "name": "list_dir",
            "description": "List files and directories inside a relative path in the trusted repository.",
            "parameters": { "type": "object", "properties": { "path": { "type": "string" } }}
        }},
        { "type": "function", "function": {
            "name": "search_text",
            "description": "Search UTF-8 source files for a literal text snippet inside the trusted repository.",
            "parameters": { "type": "object", "required": ["query"], "properties": {
                "query": { "type": "string" },
                "path": { "type": "string" },
                "maxResults": { "type": "integer" }
            }}
        }},
        { "type": "function", "function": {
            "name": "git_status_diff",
            "description": "Return read-only git status --short and git diff for the trusted repository.",
            "parameters": { "type": "object", "properties": {} }
        }},
        { "type": "function", "function": {
            "name": "run_command",
            "description": "Run an allowlisted command directly (no shell) inside the trusted repository.",
            "parameters": { "type": "object", "required": ["bin"], "properties": {
                "bin": { "type": "string" },
                "args": { "type": "array", "items": { "type": "string" } }
            }}
        }},
        { "type": "function", "function": {
            "name": "memory_recall",
            "description": "Search workspace-scoped FTS5 memory for relevant past decisions or notes.",
            "parameters": { "type": "object", "required": ["query"], "properties": {
                "query": { "type": "string" }
            }}
        }},
        { "type": "function", "function": {
            "name": "memory_save",
            "description": "Persist a reusable fact or learning into workspace-scoped FTS5 memory.",
            "parameters": { "type": "object", "required": ["title", "content"], "properties": {
                "title": { "type": "string" },
                "content": { "type": "string" },
                "scopeTag": { "type": "string" },
                "salience": { "type": "number" }
            }}
        }},
        { "type": "function", "function": {
            "name": "mcp_call",
            "description": "Invoke a tool on an enabled MCP server registered in KOVA Extensions.",
            "parameters": { "type": "object", "required": ["serverId", "toolName"], "properties": {
                "serverId": { "type": "string" },
                "toolName": { "type": "string" },
                "arguments": { "type": "object" }
            }}
        }}
    ])
}

pub fn tool_definitions_gemini() -> Value {
    let list = tool_definitions_openai();
    let arr = list.as_array().cloned().unwrap_or_default();
    let decls: Vec<Value> = arr
        .into_iter()
        .filter_map(|item| {
            let f = item.get("function")?;
            Some(json!({
                "name": f.get("name")?.clone(),
                "description": f.get("description")?.clone(),
                "parameters": f.get("parameters")?.clone(),
            }))
        })
        .collect();
    json!([{ "functionDeclarations": decls }])
}

pub fn tool_definitions_anthropic() -> Value {
    let list = tool_definitions_openai();
    let arr = list.as_array().cloned().unwrap_or_default();
    Value::Array(
        arr.into_iter()
            .filter_map(|item| {
                let f = item.get("function")?;
                Some(json!({
                    "name": f.get("name")?.clone(),
                    "description": f.get("description")?.clone(),
                    "input_schema": f.get("parameters")?.clone(),
                }))
            })
            .collect(),
    )
}

fn cap_utf8(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut cut = max_bytes;
    while cut > 0 && !text.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}\n…[truncated]", &text[..cut])
}

/// Resolves a relative path strictly inside `repo_root`, blocking `..`,
/// absolute escapes, and symlink escapes.
pub fn resolve_contained_path(
    repo_root: &Path,
    rel: &str,
    allow_missing_leaf: bool,
) -> Result<PathBuf, String> {
    let clean = rel.trim();
    if clean.contains('\0') {
        return Err("Path contains NUL byte".into());
    }
    let rel_path = Path::new(if clean.is_empty() { "." } else { clean });
    if rel_path.is_absolute() {
        return Err("Absolute paths are rejected; use a path relative to the repo root".into());
    }
    if rel_path
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err("Parent-directory traversal ('..') is blocked".into());
    }
    let canonical_root = fs::canonicalize(repo_root)
        .map_err(|e| format!("Trusted repo root inaccessible: {e}"))?;
    let joined = canonical_root.join(rel_path);
    if joined.exists() {
        let canonical = fs::canonicalize(&joined)
            .map_err(|e| format!("Path resolution failed: {e}"))?;
        if !canonical.starts_with(&canonical_root) {
            return Err("Path escapes trusted repository via symlink".into());
        }
        return Ok(canonical);
    }
    if !allow_missing_leaf {
        return Err(format!("Path does not exist: {clean}"));
    }
    // Walk up to nearest existing ancestor and verify containment.
    let mut ancestor = joined.parent();
    while let Some(dir) = ancestor {
        if dir.exists() {
            let can_anc = fs::canonicalize(dir)
                .map_err(|e| format!("Parent directory resolution failed: {e}"))?;
            if !can_anc.starts_with(&canonical_root) {
                return Err("Target parent escapes trusted repository via symlink".into());
            }
            return Ok(joined);
        }
        ancestor = dir.parent();
    }
    Err("Invalid target path".into())
}

fn validate_allowed_command(bin: &str, args: &[String]) -> Result<(), String> {
    let clean = bin.trim();
    if !ALLOWED_EXEC_BINS.contains(&clean) {
        return Err(format!(
            "Command '{clean}' is not in the allowlist ({})",
            ALLOWED_EXEC_BINS.join(", ")
        ));
    }
    if clean == "git" {
        let joined = args.join(" ").to_ascii_lowercase();
        for forbidden in ["push --force", "reset --hard", "clean -f", "branch -d -f"] {
            if joined.contains(forbidden) {
                return Err(format!("Destructive git operation blocked: {forbidden}"));
            }
        }
    }
    if args.iter().any(|a| a.contains('\0')) {
        return Err("Command argument contains NUL byte".into());
    }
    Ok(())
}

fn search_recursive(
    root: &Path,
    dir: &Path,
    needle: &str,
    matches: &mut Vec<String>,
    max_matches: usize,
) {
    if matches.len() >= max_matches {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if matches.len() >= max_matches {
            return;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if matches!(name.as_str(), ".git" | "node_modules" | "target" | "dist") {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            search_recursive(root, &path, needle, matches, max_matches);
        } else if meta.is_file() && meta.len() <= 256 * 1024 {
            let Ok(text) = fs::read_to_string(&path) else {
                continue;
            };
            let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy();
            for (idx, line) in text.lines().enumerate() {
                if line.contains(needle) {
                    matches.push(format!("{}:{}: {}", rel, idx + 1, line.trim()));
                    if matches.len() >= max_matches {
                        return;
                    }
                }
            }
        }
    }
}

/// Executes one capability-gated tool strictly inside `repo_root`.
pub fn execute_tool(
    repo_root: &Path,
    workspace_id: &str,
    store: Option<&AgentStoreState>,
    call: &ToolCall,
) -> ToolOutcome {
    let result = match call.name.as_str() {
        "read_file" => (|| -> Result<String, String> {
            let rel = call.args.get("path").and_then(Value::as_str).unwrap_or("");
            let path = resolve_contained_path(repo_root, rel, false)?;
            let mut text = String::new();
            File::open(&path)
                .map_err(|e| format!("open failed: {e}"))?
                .take(MAX_WRITE_BYTES as u64)
                .read_to_string(&mut text)
                .map_err(|e| format!("read failed: {e}"))?;
            let start = call.args.get("startLine").and_then(Value::as_u64).unwrap_or(1).max(1) as usize;
            let end = call.args.get("endLine").and_then(Value::as_u64).map(|n| n as usize);
            let lines: Vec<&str> = text.lines().collect();
            let slice_end = end.unwrap_or(lines.len()).min(lines.len());
            let slice_start = (start - 1).min(slice_end);
            let out = lines[slice_start..slice_end]
                .iter()
                .enumerate()
                .map(|(i, l)| format!("{}: {}", slice_start + i + 1, l))
                .collect::<Vec<_>>()
                .join("\n");
            Ok(cap_utf8(&out, MAX_TOOL_OUTPUT_BYTES))
        })(),
        "write_file" => (|| -> Result<String, String> {
            let rel = call.args.get("path").and_then(Value::as_str).unwrap_or("");
            let content = call.args.get("content").and_then(Value::as_str).unwrap_or("");
            if content.len() > MAX_WRITE_BYTES {
                return Err(format!("Content exceeds {MAX_WRITE_BYTES} byte limit"));
            }
            let target = resolve_contained_path(repo_root, rel, true)?;
            if let Ok(meta) = fs::symlink_metadata(&target) {
                if meta.file_type().is_symlink() {
                    return Err("Refusing to write through symlink".into());
                }
            }
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
            }
            fs::write(&target, content.as_bytes()).map_err(|e| format!("write failed: {e}"))?;
            Ok(format!("Wrote {} bytes to {}", content.len(), rel))
        })(),
        "list_dir" => (|| -> Result<String, String> {
            let rel = call.args.get("path").and_then(Value::as_str).unwrap_or(".");
            let dir = resolve_contained_path(repo_root, rel, false)?;
            let mut items = Vec::new();
            for entry in fs::read_dir(&dir).map_err(|e| format!("read_dir failed: {e}"))?.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
                items.push(if is_dir { format!("{name}/") } else { name });
                if items.len() >= 200 {
                    break;
                }
            }
            items.sort();
            Ok(items.join("\n"))
        })(),
        "search_text" => (|| -> Result<String, String> {
            let query = call.args.get("query").and_then(Value::as_str).unwrap_or("");
            if query.is_empty() {
                return Err("search_text requires non-empty query".into());
            }
            let rel = call.args.get("path").and_then(Value::as_str).unwrap_or(".");
            let start = resolve_contained_path(repo_root, rel, false)?;
            let root = fs::canonicalize(repo_root).map_err(|e| format!("repo root error: {e}"))?;
            let max = call
                .args
                .get("maxResults")
                .and_then(Value::as_u64)
                .map(|n| n as usize)
                .unwrap_or(MAX_SEARCH_MATCHES)
                .clamp(1, MAX_SEARCH_MATCHES);
            let mut matches = Vec::new();
            search_recursive(&root, &start, query, &mut matches, max);
            Ok(if matches.is_empty() {
                "No matches found.".into()
            } else {
                cap_utf8(&matches.join("\n"), MAX_TOOL_OUTPUT_BYTES)
            })
        })(),
        "git_status_diff" => (|| -> Result<String, String> {
            let status = Command::new("git")
                .args(["status", "--short"])
                .current_dir(repo_root)
                .output()
                .map_err(|e| format!("git status failed: {e}"))?;
            let diff = Command::new("git")
                .args(["diff", "--no-color"])
                .current_dir(repo_root)
                .output()
                .map_err(|e| format!("git diff failed: {e}"))?;
            let combined = format!(
                "STATUS:\n{}\nDIFF:\n{}",
                String::from_utf8_lossy(&status.stdout),
                String::from_utf8_lossy(&diff.stdout)
            );
            Ok(cap_utf8(&combined, MAX_TOOL_OUTPUT_BYTES))
        })(),
        "run_command" => (|| -> Result<String, String> {
            let bin = call.args.get("bin").and_then(Value::as_str).unwrap_or("");
            let args: Vec<String> = call
                .args
                .get("args")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            validate_allowed_command(bin, &args)?;
            let out = Command::new(bin.trim())
                .args(&args)
                .current_dir(repo_root)
                .stdin(Stdio::null())
                .output()
                .map_err(|e| format!("Failed executing '{bin}': {e}"))?;
            let combined = format!(
                "exit={}\n{}{}",
                out.status.code().unwrap_or(-1),
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            Ok(cap_utf8(&combined, MAX_TOOL_OUTPUT_BYTES))
        })(),
        "memory_recall" => (|| -> Result<String, String> {
            let Some(st) = store else {
                return Ok("Memory store unavailable in this context.".into());
            };
            let q = call.args.get("query").and_then(Value::as_str).unwrap_or("");
            let conn = st.0.lock().map_err(|_| "store lock poisoned")?;
            let hits = search_memories(&conn, workspace_id, q, 8)?;
            if hits.is_empty() {
                return Ok("No matching memories.".into());
            }
            let txt = hits
                .into_iter()
                .map(|m| format!("[{}] {}: {}", m.scope_tag, m.title, m.content))
                .collect::<Vec<_>>()
                .join("\n---\n");
            Ok(cap_utf8(&txt, MAX_TOOL_OUTPUT_BYTES))
        })(),
        "memory_save" => (|| -> Result<String, String> {
            let Some(st) = store else {
                return Err("Memory store unavailable".into());
            };
            let title = call.args.get("title").and_then(Value::as_str).unwrap_or("");
            let content = call.args.get("content").and_then(Value::as_str).unwrap_or("");
            let tag = call.args.get("scopeTag").and_then(Value::as_str);
            let sal = call.args.get("salience").and_then(Value::as_f64);
            let conn = st.0.lock().map_err(|_| "store lock poisoned")?;
            let entry = save_memory(&conn, workspace_id, title, content, tag, sal)?;
            Ok(format!("Saved memory {} ({})", entry.id, entry.title))
        })(),
        "mcp_call" => (|| -> Result<String, String> {
            let sid = call.args.get("serverId").and_then(Value::as_str).unwrap_or("");
            let tname = call.args.get("toolName").and_then(Value::as_str).unwrap_or("");
            let args = call.args.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let out = call_enabled_mcp_tool(sid, tname, args)?;
            Ok(cap_utf8(&out, MAX_TOOL_OUTPUT_BYTES))
        })(),
        other => Err(format!("Unknown tool: {other}")),
    };

    match result {
        Ok(output) => ToolOutcome {
            call_id: call.id.clone(),
            name: call.name.clone(),
            ok: true,
            output,
        },
        Err(err) => ToolOutcome {
            call_id: call.id.clone(),
            name: call.name.clone(),
            ok: false,
            output: err,
        },
    }
}

/// Parses non-streaming JSON tool-call responses from OpenAI-compatible & Anthropic endpoints.
pub fn parse_turn_response(protocol: ApiProtocol, raw_json: &str) -> Result<TurnResponse, String> {
    let val: Value =
        serde_json::from_str(raw_json).map_err(|e| format!("Invalid model JSON response: {e}"))?;
    if let Some(err_msg) = val
        .get("error")
        .and_then(|e| e.get("message").or(Some(e)))
        .and_then(Value::as_str)
    {
        return Err(err_msg.to_string());
    }
    match protocol {
        ApiProtocol::Gemini => {
            let mut text = String::new();
            let mut calls = Vec::new();
            if let Some(parts) = val
                .get("candidates")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(|c| c.get("content"))
                .and_then(|c| c.get("parts"))
                .and_then(Value::as_array)
            {
                for (i, part) in parts.iter().enumerate() {
                    if let Some(t) = part.get("text").and_then(Value::as_str) {
                        if !text.is_empty() {
                            text.push('\n');
                        }
                        text.push_str(t);
                    }
                    if let Some(fc) = part.get("functionCall") {
                        let name = fc.get("name").and_then(Value::as_str).unwrap_or("").to_string();
                        let args = fc.get("args").cloned().unwrap_or_else(|| json!({}));
                        if !name.is_empty() {
                            calls.push(ToolCall {
                                id: format!("gem_{}", i + 1),
                                name,
                                args,
                            });
                        }
                    }
                }
            }
            let u = val.get("usageMetadata");
            Ok(TurnResponse {
                text,
                tool_calls: calls,
                input_tokens: u.and_then(|x| x.get("promptTokenCount")).and_then(Value::as_u64).unwrap_or(0),
                output_tokens: u.and_then(|x| x.get("candidatesTokenCount")).and_then(Value::as_u64).unwrap_or(0),
            })
        }
        ApiProtocol::Anthropic => {
            let mut text = String::new();
            let mut calls = Vec::new();
            if let Some(blocks) = val.get("content").and_then(Value::as_array) {
                for b in blocks {
                    match b.get("type").and_then(Value::as_str) {
                        Some("text") => {
                            if let Some(t) = b.get("text").and_then(Value::as_str) {
                                if !text.is_empty() {
                                    text.push('\n');
                                }
                                text.push_str(t);
                            }
                        }
                        Some("tool_use") => {
                            let id = b.get("id").and_then(Value::as_str).unwrap_or("call_1").to_string();
                            let name = b.get("name").and_then(Value::as_str).unwrap_or("").to_string();
                            let args = b.get("input").cloned().unwrap_or_else(|| json!({}));
                            if !name.is_empty() {
                                calls.push(ToolCall { id, name, args });
                            }
                        }
                        _ => {}
                    }
                }
            }
            let u = val.get("usage");
            Ok(TurnResponse {
                text,
                tool_calls: calls,
                input_tokens: u.and_then(|x| x.get("input_tokens")).and_then(Value::as_u64).unwrap_or(0),
                output_tokens: u.and_then(|x| x.get("output_tokens")).and_then(Value::as_u64).unwrap_or(0),
            })
        }
        _ => {
            let msg = val
                .get("choices")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(|c| c.get("message"))
                .ok_or_else(|| "Model response missing choices[0].message".to_string())?;
            let text = msg
                .get("content")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let mut calls = Vec::new();
            if let Some(arr) = msg.get("tool_calls").and_then(Value::as_array) {
                for tc in arr {
                    let id = tc.get("id").and_then(Value::as_str).unwrap_or("call_1").to_string();
                    let func = tc.get("function");
                    let name = func.and_then(|f| f.get("name")).and_then(Value::as_str).unwrap_or("").to_string();
                    let args_val = func.and_then(|f| f.get("arguments")).cloned().unwrap_or_else(|| json!("{}"));
                    let args = match args_val {
                        Value::String(s) => serde_json::from_str::<Value>(&s).unwrap_or_else(|_| json!({})),
                        other => other,
                    };
                    if !name.is_empty() {
                        calls.push(ToolCall { id, name, args });
                    }
                }
            }
            let u = val.get("usage");
            Ok(TurnResponse {
                text,
                tool_calls: calls,
                input_tokens: u.and_then(|x| x.get("prompt_tokens")).and_then(Value::as_u64).unwrap_or(0),
                output_tokens: u.and_then(|x| x.get("completion_tokens")).and_then(Value::as_u64).unwrap_or(0),
            })
        }
    }
}

fn resolve_engine_provider(provider: &str) -> Result<(ApiProtocol, String), String> {
    let key = provider.trim().to_ascii_lowercase();
    if key.contains("anthropic") || key == "claude" {
        return Ok((ApiProtocol::Anthropic, "https://api.anthropic.com/v1".into()));
    }
    if key.contains("gemini") || key.contains("google") {
        return Ok((
            ApiProtocol::Gemini,
            "https://generativelanguage.googleapis.com/v1beta".into(),
        ));
    }
    let canonical = match key.as_str() {
        "qwen" => "dashscope",
        "kimi" => "moonshot",
        "github" => "github-models",
        "lm-studio" => "lmstudio",
        "opencode" => "opencode-zen",
        "token-harbor" | "token_harbor" => "tokenharbor",
        "kilo" | "kilo-code" | "kilo_code" => "kilocode",
        other => other,
    };
    if let Some(cfg) = default_providers()
        .into_iter()
        .find(|p| p.id == canonical || p.id.starts_with(&format!("{canonical}-")))
    {
        if let Some(base) = cfg.base_url {
            return Ok((ApiProtocol::OpenAiCompat, base));
        }
    }
    let base = lookup_provider_base_url(canonical).ok_or_else(|| {
        format!("Unsupported provider '{provider}' for Rust tool-calling engine")
    })?;
    Ok((ApiProtocol::OpenAiCompat, base))
}

fn dispatch_turn_http(
    protocol: ApiProtocol,
    base_url: &str,
    model: &str,
    system_prompt: &str,
    messages: &[Value],
    secret: Option<&str>,
) -> Result<TurnResponse, String> {
    let base = validate_base_url(base_url)?;
    let is_loopback_http = base.starts_with("http://");
    let mut headers = vec![
        ("Content-Type".to_string(), "application/json".to_string()),
        ("Accept".to_string(), "application/json".to_string()),
    ];
    let (url, body) = match protocol {
        ApiProtocol::Gemini => {
            let key = secret.filter(|s| !s.is_empty()).ok_or("Missing Vault API key for Gemini")?;
            if model
                .bytes()
                .any(|b| !(b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')))
            {
                return Err("Invalid Gemini model name".into());
            }
            // Key goes strictly in header, never in URL query string.
            headers.push(("x-goog-api-key".into(), key.to_string()));
            let gem_contents: Vec<Value> = messages
                .iter()
                .map(|m| {
                    if let Some(parts) = m.get("parts") {
                        return json!({
                            "role": m.get("role").and_then(Value::as_str).unwrap_or("user"),
                            "parts": parts
                        });
                    }
                    let role = match m.get("role").and_then(Value::as_str) {
                        Some("assistant") => "model",
                        _ => "user",
                    };
                    let txt = m.get("content").and_then(Value::as_str).unwrap_or("");
                    json!({ "role": role, "parts": [{ "text": txt }] })
                })
                .collect();
            (
                format!("{base}/models/{model}:generateContent"),
                json!({
                    "systemInstruction": { "parts": [{ "text": system_prompt }] },
                    "tools": tool_definitions_gemini(),
                    "contents": gem_contents
                })
                .to_string(),
            )
        }
        ApiProtocol::Anthropic => {
            let key = secret.filter(|s| !s.is_empty()).ok_or("Missing Vault API key for Anthropic")?;
            headers.push(("x-api-key".into(), key.to_string()));
            headers.push(("anthropic-version".into(), "2023-06-01".into()));
            (
                format!("{base}/messages"),
                json!({
                    "model": model,
                    "max_tokens": 4096,
                    "system": system_prompt,
                    "tools": tool_definitions_anthropic(),
                    "messages": messages
                })
                .to_string(),
            )
        }
        _ => {
            if !is_loopback_http {
                let key = secret.filter(|s| !s.is_empty()).ok_or("Missing Vault API key")?;
                headers.push(("Authorization".into(), format!("Bearer {key}")));
            } else if let Some(k) = secret.filter(|s| !s.is_empty()) {
                headers.push(("Authorization".into(), format!("Bearer {k}")));
            }
            let mut full_msgs = vec![json!({ "role": "system", "content": system_prompt })];
            full_msgs.extend_from_slice(messages);
            (
                format!("{base}/chat/completions"),
                json!({
                    "model": model,
                    "max_tokens": 4096,
                    "tools": tool_definitions_openai(),
                    "messages": full_msgs
                })
                .to_string(),
            )
        }
    };

    let plan = HttpRequestPlan {
        protocol,
        url,
        is_loopback_http,
        headers,
        body,
    };
    let cfg = build_curl_config(&plan, HTTP_TURN_TIMEOUT_SECS)?;
    let mut child = Command::new("curl")
        .args(["--config", "-", "--data-binary", &plan.body])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed spawning curl: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(cfg.as_bytes())
            .map_err(|e| format!("Failed writing curl config: {e}"))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("HTTP turn failed: {e}"))?;
    if !out.status.success() {
        let code = out.status.code().unwrap_or(-1);
        let msg = if code == 28 {
            format!("Model turn timed out after {HTTP_TURN_TIMEOUT_SECS}s")
        } else {
            String::from_utf8_lossy(&out.stderr).trim().to_string()
        };
        let scrubbed = secret.map(|s| msg.replace(s, "[REDACTED]")).unwrap_or(msg);
        return Err(if scrubbed.is_empty() {
            format!("HTTP request failed (exit {code})")
        } else {
            scrubbed
        });
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    parse_turn_response(protocol, &raw)
}

/// Core multi-turn tool-calling loop with injectable model caller (for deterministic unit tests).
#[allow(clippy::too_many_arguments)]
pub fn run_agent_loop<F>(
    protocol: ApiProtocol,
    repo_root: &Path,
    workspace_id: &str,
    session_id: &str,
    store: Option<&AgentStoreState>,
    prompt: &str,
    max_turns: usize,
    cancelled: &AtomicBool,
    mut call_model: F,
    mut on_progress: impl FnMut(usize, &str, &[ToolOutcome], u64, u64),
) -> Result<EngineRunSnapshot, String>
where
    F: FnMut(&[Value]) -> Result<TurnResponse, String>,
{
    let limit = max_turns.clamp(1, HARD_MAX_TURNS);
    let mut messages: Vec<Value> = vec![json!({ "role": "user", "content": prompt.trim() })];
    let mut outcomes: Vec<ToolOutcome> = Vec::new();
    let mut final_text = String::new();
    let mut total_in = 0u64;
    let mut total_out = 0u64;

    if let Some(st) = store {
        if let Ok(conn) = st.0.lock() {
            let _ = append_event(
                &conn,
                session_id,
                "user_prompt",
                &json!({ "text": prompt.trim() }).to_string(),
            );
        }
    }

    for turn in 1..=limit {
        if cancelled.load(Ordering::Relaxed) {
            if let Some(st) = store {
                if let Ok(conn) = st.0.lock() {
                    let _ = append_event(&conn, session_id, "run_cancelled", &json!({ "turn": turn }).to_string());
                }
            }
            return Ok(EngineRunSnapshot {
                run_id: String::new(),
                session_id: session_id.to_string(),
                status: EngineRunStatus::Cancelled,
                turns: turn - 1,
                text: final_text,
                tool_calls: outcomes,
                usage: EngineUsage {
                    input_tokens: total_in,
                    output_tokens: total_out,
                    total_tokens: total_in.saturating_add(total_out),
                },
                error: None,
                done: true,
            });
        }

        let resp = call_model(&messages)?;
        total_in = total_in.saturating_add(resp.input_tokens);
        total_out = total_out.saturating_add(resp.output_tokens);
        if !resp.text.is_empty() {
            final_text = resp.text.clone();
        }
        if let Some(st) = store {
            if let Ok(conn) = st.0.lock() {
                let _ = append_event(
                    &conn,
                    session_id,
                    "assistant_message",
                    &json!({ "turn": turn, "text": resp.text, "toolCalls": resp.tool_calls }).to_string(),
                );
            }
        }

        if resp.tool_calls.is_empty() {
            on_progress(turn, &final_text, &outcomes, total_in, total_out);
            if let Some(st) = store {
                if let Ok(conn) = st.0.lock() {
                    let _ = append_event(
                        &conn,
                        session_id,
                        "run_completed",
                        &json!({ "turns": turn, "inputTokens": total_in, "outputTokens": total_out }).to_string(),
                    );
                }
            }
            return Ok(EngineRunSnapshot {
                run_id: String::new(),
                session_id: session_id.to_string(),
                status: EngineRunStatus::Completed,
                turns: turn,
                text: final_text,
                tool_calls: outcomes,
                usage: EngineUsage {
                    input_tokens: total_in,
                    output_tokens: total_out,
                    total_tokens: total_in.saturating_add(total_out),
                },
                error: None,
                done: true,
            });
        }

        // Push assistant message carrying tool calls, then execute & append tool results.
        match protocol {
            ApiProtocol::Gemini => {
                let mut model_parts = Vec::new();
                if !resp.text.is_empty() {
                    model_parts.push(json!({ "text": resp.text }));
                }
                for tc in &resp.tool_calls {
                    model_parts.push(json!({ "functionCall": { "name": tc.name, "args": tc.args } }));
                }
                messages.push(json!({ "role": "model", "parts": model_parts }));
                let mut resp_parts = Vec::new();
                for tc in &resp.tool_calls {
                    if let Some(st) = store {
                        if let Ok(conn) = st.0.lock() {
                            let _ = append_event(&conn, session_id, "tool_call", &json!(tc).to_string());
                        }
                    }
                    let outcome = execute_tool(repo_root, workspace_id, store, tc);
                    if let Some(st) = store {
                        if let Ok(conn) = st.0.lock() {
                            let _ = append_event(&conn, session_id, "tool_result", &json!(&outcome).to_string());
                        }
                    }
                    resp_parts.push(json!({
                        "functionResponse": {
                            "name": tc.name,
                            "response": { "ok": outcome.ok, "output": outcome.output }
                        }
                    }));
                    outcomes.push(outcome);
                }
                messages.push(json!({ "role": "user", "parts": resp_parts }));
            }
            ApiProtocol::Anthropic => {
                let mut blocks = Vec::new();
                if !resp.text.is_empty() {
                    blocks.push(json!({ "type": "text", "text": resp.text }));
                }
                for tc in &resp.tool_calls {
                    blocks.push(json!({ "type": "tool_use", "id": tc.id, "name": tc.name, "input": tc.args }));
                }
                messages.push(json!({ "role": "assistant", "content": blocks }));
                let mut results = Vec::new();
                for tc in &resp.tool_calls {
                    if let Some(st) = store {
                        if let Ok(conn) = st.0.lock() {
                            let _ = append_event(&conn, session_id, "tool_call", &json!(tc).to_string());
                        }
                    }
                    let outcome = execute_tool(repo_root, workspace_id, store, tc);
                    if let Some(st) = store {
                        if let Ok(conn) = st.0.lock() {
                            let _ = append_event(&conn, session_id, "tool_result", &json!(&outcome).to_string());
                        }
                    }
                    results.push(json!({
                        "type": "tool_result",
                        "tool_use_id": tc.id,
                        "content": outcome.output,
                        "is_error": !outcome.ok
                    }));
                    outcomes.push(outcome);
                }
                messages.push(json!({ "role": "user", "content": results }));
            }
            _ => {
                let tc_json: Vec<Value> = resp
                    .tool_calls
                    .iter()
                    .map(|tc| json!({
                        "id": tc.id,
                        "type": "function",
                        "function": { "name": tc.name, "arguments": tc.args.to_string() }
                    }))
                    .collect();
                messages.push(json!({
                    "role": "assistant",
                    "content": if resp.text.is_empty() { Value::Null } else { Value::String(resp.text.clone()) },
                    "tool_calls": tc_json
                }));
                for tc in &resp.tool_calls {
                    if let Some(st) = store {
                        if let Ok(conn) = st.0.lock() {
                            let _ = append_event(&conn, session_id, "tool_call", &json!(tc).to_string());
                        }
                    }
                    let outcome = execute_tool(repo_root, workspace_id, store, tc);
                    if let Some(st) = store {
                        if let Ok(conn) = st.0.lock() {
                            let _ = append_event(&conn, session_id, "tool_result", &json!(&outcome).to_string());
                        }
                    }
                    messages.push(json!({
                        "role": "tool",
                        "tool_call_id": tc.id,
                        "content": outcome.output
                    }));
                    outcomes.push(outcome);
                }
            }
        }
        on_progress(turn, &final_text, &outcomes, total_in, total_out);
    }

    Err(format!("Agent loop reached max turns ({limit}) without final response"))
}

// ---------------------------------------------------------------------------
// Tauri IPC commands
// ---------------------------------------------------------------------------

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn engine_run_start(
    engine_state: State<'_, AgentEngineState>,
    store_state: State<'_, AgentStoreState>,
    harness_lock: State<'_, HarnessLock>,
    workspace_id: String,
    provider: String,
    model: String,
    repo_cwd: String,
    prompt: String,
    session_id: Option<String>,
    secret_name: Option<String>,
    max_turns: Option<usize>,
) -> Result<EngineRunHandle, String> {
    if prompt.trim().is_empty() {
        return Err("Prompt cannot be empty".into());
    }
    let trusted_repo = {
        let _g = harness_lock.0.lock().map_err(|_| "harness lock poisoned")?;
        let trusted = read_trusted_repos()?;
        resolve_trusted_repo_with_list(Some(repo_cwd), &trusted)?
    };
    let (protocol, base_url) = resolve_engine_provider(&provider)?;
    if open_breaker_ids().iter().any(|id| id == &provider) {
        return Err(format!("Circuit breaker is open for '{provider}'"));
    }
    if let Ok(budget) = harness_budget_check(1, 0.0, 0.05) {
        if !budget.allowed {
            return Err(format!("Budget exceeded: {}", budget.reason));
        }
    }

    let sid = match session_id.filter(|s| !s.trim().is_empty()) {
        Some(existing) => existing,
        None => {
            let conn = store_state.0.lock().map_err(|_| "agent store lock poisoned")?;
            create_session(
                &conn,
                &workspace_id,
                &prompt,
                &trusted_repo.to_string_lossy(),
                &provider,
                &model,
            )?
            .id
        }
    };

    let mut system_parts = vec![
        "You are KOVA, a precise coding agent running inside a trusted local repository. Use tools concisely and verify your edits.".to_string(),
    ];
    if let Some(ext) = build_session_extensions_context(1536) {
        system_parts.push(ext);
    }
    if let Ok(conn) = store_state.0.lock() {
        if let Some(mem) = recall_memories_context(&conn, &workspace_id, &prompt, 5, 1024) {
            system_parts.push(mem);
        }
    }
    let system_prompt = system_parts.join("\n\n");
    let secret = secret_name.as_deref().and_then(read_secret_internal);
    let run_id = format!("erun-{}", ENGINE_RUN_SEQ.fetch_add(1, Ordering::Relaxed));

    let snap = Arc::new(Mutex::new(EngineRunSnapshot {
        run_id: run_id.clone(),
        session_id: sid.clone(),
        status: EngineRunStatus::Running,
        turns: 0,
        text: String::new(),
        tool_calls: Vec::new(),
        usage: EngineUsage {
            input_tokens: 0,
            output_tokens: 0,
            total_tokens: 0,
        },
        error: None,
        done: false,
    }));
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut runs = engine_state.0.lock().map_err(|_| "engine lock poisoned")?;
        if runs.len() >= MAX_STORED_ENGINE_RUNS {
            let done_ids: Vec<String> = runs
                .iter()
                .filter(|(_, r)| r.snap.lock().map(|s| s.done).unwrap_or(false))
                .map(|(k, _)| k.clone())
                .collect();
            for id in done_ids {
                runs.remove(&id);
                if runs.len() < MAX_STORED_ENGINE_RUNS {
                    break;
                }
            }
        }
        runs.insert(
            run_id.clone(),
            EngineRunEntry {
                snap: Arc::clone(&snap),
                cancelled: Arc::clone(&cancelled),
            },
        );
    }

    let snap_t = Arc::clone(&snap);
    let cancel_t = Arc::clone(&cancelled);
    let run_id_t = run_id.clone();
    let sid_t = sid.clone();
    let turns = max_turns.unwrap_or(DEFAULT_MAX_TURNS);
    let store_worker = store_state.inner().clone();
    thread::spawn(move || {
        let res = run_agent_loop(
            protocol,
            &trusted_repo,
            &workspace_id,
            &sid_t,
            Some(&store_worker),
            &prompt,
            turns,
            &cancel_t,
            |msgs| dispatch_turn_http(protocol, &base_url, &model, &system_prompt, msgs, secret.as_deref()),
            |turn, text, outcomes, in_tok, out_tok| {
                if let Ok(mut g) = snap_t.lock() {
                    g.turns = turn;
                    g.text = text.to_string();
                    g.tool_calls = outcomes.to_vec();
                    g.usage = EngineUsage {
                        input_tokens: in_tok,
                        output_tokens: out_tok,
                        total_tokens: in_tok.saturating_add(out_tok),
                    };
                }
            },
        );

        let ok = matches!(res, Ok(ref s) if s.status == EngineRunStatus::Completed);
        if !cancel_t.load(Ordering::Relaxed) {
            let _ = record_breaker_internal(&provider, ok, Some(3), Some(120_000));
        }

        if let Ok(mut g) = snap_t.lock() {
            match res {
                Ok(mut final_snap) => {
                    final_snap.run_id = run_id_t;
                    *g = final_snap;
                }
                Err(e) => {
                    g.status = EngineRunStatus::Failed;
                    g.error = Some(e);
                    g.done = true;
                }
            }
        }
    });

    Ok(EngineRunHandle {
        run_id,
        session_id: sid,
    })
}

#[tauri::command]
pub fn engine_run_poll(
    engine_state: State<'_, AgentEngineState>,
    run_id: String,
) -> Result<EngineRunSnapshot, String> {
    let runs = engine_state.0.lock().map_err(|_| "engine lock poisoned")?;
    let entry = runs
        .get(&run_id)
        .ok_or_else(|| format!("Unknown engine run_id: {run_id}"))?;
    let snap = entry.snap.lock().map_err(|_| "snapshot lock poisoned")?;
    Ok(snap.clone())
}

#[tauri::command]
pub fn engine_run_cancel(
    engine_state: State<'_, AgentEngineState>,
    run_id: String,
) -> Result<Value, String> {
    let runs = engine_state.0.lock().map_err(|_| "engine lock poisoned")?;
    let entry = runs
        .get(&run_id)
        .ok_or_else(|| format!("Unknown engine run_id: {run_id}"))?;
    entry.cancelled.store(true, Ordering::Relaxed);
    Ok(json!({ "cancelled": true, "runId": run_id }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_store::{create_session, verify_session_chain};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_repo(tag: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("kova-eng-test-{tag}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn multi_turn_tool_loop_executes_writes_reads_memories_and_chains_events() {
        let repo = temp_repo("loop");
        let store = AgentStoreState::open_in_memory().unwrap();
        let sid = {
            let conn = store.0.lock().unwrap();
            create_session(&conn, "company", "Create greeting", &repo.to_string_lossy(), "openai", "gpt-4.1")
                .unwrap()
                .id
        };
        let cancelled = AtomicBool::new(false);
        let mut step = 0usize;

        let snap = run_agent_loop(
            ApiProtocol::OpenAiCompat,
            &repo,
            "company",
            &sid,
            Some(&store),
            "Create hello.txt and save a memory",
            6,
            &cancelled,
            |_msgs| {
                step += 1;
                match step {
                    1 => Ok(TurnResponse {
                        text: String::new(),
                        tool_calls: vec![ToolCall {
                            id: "c1".into(),
                            name: "write_file".into(),
                            args: json!({ "path": "hello.txt", "content": "hello from rust engine" }),
                        }],
                        input_tokens: 10,
                        output_tokens: 5,
                    }),
                    2 => Ok(TurnResponse {
                        text: String::new(),
                        tool_calls: vec![
                            ToolCall { id: "c2".into(), name: "read_file".into(), args: json!({ "path": "hello.txt" }) },
                            ToolCall { id: "c3".into(), name: "memory_save".into(), args: json!({ "title": "Greeting rule", "content": "hello.txt holds greeting" }) },
                        ],
                        input_tokens: 20,
                        output_tokens: 8,
                    }),
                    _ => Ok(TurnResponse {
                        text: "Created hello.txt and verified its contents.".into(),
                        tool_calls: Vec::new(),
                        input_tokens: 15,
                        output_tokens: 10,
                    }),
                }
            },
            |_, _, _, _, _| {},
        )
        .unwrap();

        assert_eq!(snap.status, EngineRunStatus::Completed);
        assert_eq!(snap.turns, 3);
        assert_eq!(snap.tool_calls.len(), 3);
        assert!(snap.tool_calls.iter().all(|o| o.ok));
        assert!(snap.tool_calls[1].output.contains("hello from rust engine"));
        assert_eq!(snap.usage.total_tokens, 68);

        let conn = store.0.lock().unwrap();
        let chain = verify_session_chain(&conn, &sid).unwrap();
        assert!(chain.ok && chain.checked >= 8);
        let mem = search_memories(&conn, "company", "greeting", 5).unwrap();
        assert_eq!(mem.len(), 1);
        drop(conn);
        let _ = fs::remove_dir_all(&repo);
    }

    #[test]
    fn tool_sandbox_blocks_traversal_symlinks_and_disallowed_commands() {
        let repo = temp_repo("sandbox");
        let outside = temp_repo("outside");
        fs::write(outside.join("secret.txt"), "nope").unwrap();

        assert!(resolve_contained_path(&repo, "../secret.txt", false).is_err());
        assert!(resolve_contained_path(&repo, "/etc/passwd", false).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.join("secret.txt"), repo.join("link.txt")).unwrap();
            assert!(resolve_contained_path(&repo, "link.txt", false).is_err());
        }
        let bad_cmd = execute_tool(
            &repo,
            "company",
            None,
            &ToolCall { id: "x".into(), name: "run_command".into(), args: json!({ "bin": "sh", "args": ["-c", "id"] }) },
        );
        assert!(!bad_cmd.ok);
        let bad_git = execute_tool(
            &repo,
            "company",
            None,
            &ToolCall { id: "y".into(), name: "run_command".into(), args: json!({ "bin": "git", "args": ["reset", "--hard"] }) },
        );
        assert!(!bad_git.ok);

        let _ = fs::remove_dir_all(&repo);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn parses_openai_and_anthropic_tool_calls_cleanly() {
        let oai = r#"{"choices":[{"message":{"content":"","tool_calls":[{"id":"t1","function":{"name":"list_dir","arguments":"{\"path\":\".\"}"}}]}}],"usage":{"prompt_tokens":12,"completion_tokens":4}}"#;
        let po = parse_turn_response(ApiProtocol::OpenAiCompat, oai).unwrap();
        assert_eq!(po.tool_calls[0].name, "list_dir");
        assert_eq!(po.input_tokens, 12);

        let anth = r#"{"content":[{"type":"text","text":"Checking."},{"type":"tool_use","id":"u1","name":"read_file","input":{"path":"README.md"}}],"usage":{"input_tokens":7,"output_tokens":9}}"#;
        let pa = parse_turn_response(ApiProtocol::Anthropic, anth).unwrap();
        assert_eq!(pa.text, "Checking.");
        assert_eq!(pa.tool_calls[0].name, "read_file");
        assert_eq!(pa.output_tokens, 9);

        let gem = r#"{"candidates":[{"content":{"parts":[{"text":"Scanning."},{"functionCall":{"name":"search_text","args":{"query":"TODO"}}}]}}],"usageMetadata":{"promptTokenCount":14,"candidatesTokenCount":6}}"#;
        let pg = parse_turn_response(ApiProtocol::Gemini, gem).unwrap();
        assert_eq!(pg.text, "Scanning.");
        assert_eq!(pg.tool_calls[0].name, "search_text");
        assert_eq!(pg.tool_calls[0].args["query"], "TODO");
        assert_eq!((pg.input_tokens, pg.output_tokens), (14, 6));

        let gem_tools = tool_definitions_gemini();
        assert!(gem_tools[0]["functionDeclarations"].as_array().unwrap().len() >= 9);
    }

    #[test]
    fn mcp_call_rejects_invalid_server_id_cleanly() {
        let repo = temp_repo("mcp-err");
        let out = execute_tool(
            &repo,
            "company",
            None,
            &ToolCall {
                id: "m1".into(),
                name: "mcp_call".into(),
                args: json!({ "serverId": "../bad", "toolName": "ping" }),
            },
        );
        assert!(!out.ok);
        let _ = fs::remove_dir_all(&repo);
    }
}
