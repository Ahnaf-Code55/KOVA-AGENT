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

use crate::agent_exec::{build_curl_config, parse_sse_data_line, ApiProtocol, HttpRequestPlan};
use crate::agent_store::{
    append_event, create_session, get_session, list_events, recall_memories_context, save_memory,
    search_memories, AgentStoreState,
};
use crate::extensions::{
    build_session_extensions_context, call_enabled_mcp_tool, discover_enabled_mcp_tools,
    looks_like_raw_secret, MountedMcpTool,
};
use crate::governor::{
    add_reflection_internal, harness_budget_check, open_breaker_cooldown_secs,
    record_breaker_internal,
};
use crate::harness::{read_trusted_repos, resolve_trusted_repo_with_list, HarnessLock};
use crate::lsp_diag::run_lsp_diagnostics_with_trusted;
use crate::providers::{
    default_providers, lookup_provider_base_url, lookup_provider_config, validate_base_url,
};
use crate::secrets::read_secret_internal;
use crate::skills_auto::suggest_skills_internal;
use crate::util::{PrivateTempBody, no_window};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;
use tauri::State;

static ENGINE_RUN_SEQ: AtomicU64 = AtomicU64::new(1);

const DEFAULT_MAX_TURNS: usize = 12;
const HARD_MAX_TURNS: usize = 25;
const MAX_TOOL_OUTPUT_BYTES: usize = 24 * 1024;
const MAX_WRITE_BYTES: usize = 256 * 1024;
const MAX_SEARCH_MATCHES: usize = 50;
const MAX_STORED_ENGINE_RUNS: usize = 16;
const MAX_DYNAMIC_MCP_TOOLS: usize = 24;
const HTTP_TURN_TIMEOUT_SECS: u64 = 90;

const ALLOWED_EXEC_BINS: &[&str] = &[
    "cargo", "rustc", "npm", "npx", "node", "git", "pytest", "python3", "ruff", "tsc", "eslint",
    "rg", "ls", "cat", "head", "tail", "wc", "pwd", "mkdir", "go",
];

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EngineRunStatus {
    Running,
    AwaitingApproval,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PermissionMode {
    Manual,
    #[default]
    Ask,
    AcceptEdits,
    Bypass,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    Approve,
    AcceptEdits,
    Deny,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PendingApproval {
    pub call_id: String,
    pub tool_name: String,
    pub summary: String,
    pub args_preview: String,
    pub allow_accept_edits: bool,
}

#[derive(Default)]
struct ApprovalGate {
    decision: Mutex<Option<(String, ApprovalDecision)>>,
    cv: Condvar,
}

fn is_read_only_tool(name: &str) -> bool {
    matches!(
        name,
        "read_file" | "list_dir" | "search_text" | "git_status_diff" | "lsp_diagnostics" | "memory_recall" | "web_search" | "web_fetch" | "browser_tabs" | "browser_snapshot"
    )
}

fn is_edit_tool(name: &str) -> bool {
    matches!(name, "write_file" | "edit_file" | "create_dir" | "move_file" | "memory_save")
}

pub fn requires_approval(mode: PermissionMode, tool_name: &str) -> bool {
    if is_read_only_tool(tool_name) {
        return false;
    }
    match mode {
        PermissionMode::Bypass => false,
        PermissionMode::AcceptEdits => !is_edit_tool(tool_name),
        PermissionMode::Ask | PermissionMode::Manual => true,
    }
}

fn summarize_tool_call(call: &ToolCall) -> String {
    match call.name.as_str() {
        "write_file" | "edit_file" | "create_dir" | "delete_file" => {
            call.args.get("path").and_then(Value::as_str).unwrap_or("(path)").to_string()
        }
        "move_file" => format!(
            "{} -> {}",
            call.args.get("from").and_then(Value::as_str).unwrap_or("?"),
            call.args.get("to").and_then(Value::as_str).unwrap_or("?")
        ),
        "run_command" => {
            let bin = call.args.get("bin").and_then(Value::as_str).unwrap_or("?");
            let args = call
                .args
                .get("args")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "))
                .unwrap_or_default();
            if args.is_empty() { bin.to_string() } else { format!("{bin} {args}") }
        }
        "mcp_call" => format!(
            "{}:{}",
            call.args.get("serverId").and_then(Value::as_str).unwrap_or("?"),
            call.args.get("toolName").and_then(Value::as_str).unwrap_or("?")
        ),
        _ => call.name.clone(),
    }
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
    pub pending_approval: Option<PendingApproval>,
    pub permission_mode: PermissionMode,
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
    gate: Arc<ApprovalGate>,
}

#[derive(Clone, Default)]
pub struct AgentEngineState(Arc<Mutex<HashMap<String, EngineRunEntry>>>);

impl AgentEngineState {
    pub fn cancel_all(&self) {
        if let Ok(runs) = self.0.lock() {
            for r in runs.values() {
                r.cancelled.store(true, Ordering::Relaxed);
                r.gate.cv.notify_all();
            }
        }
    }
}

/// JSON Schema declarations exposed to OpenAI-compatible, Anthropic, and Gemini
/// APIs, including optional per-run dynamically mounted MCP tools.
pub(crate) fn tool_definitions_openai_with_mcp(dynamic_mcp: &[MountedMcpTool]) -> Value {
    let mut tools = vec![
        json!({ "type": "function", "function": {
            "name": "read_file",
            "description": "Read a UTF-8 file inside the trusted repository (1-indexed line range optional).",
            "parameters": { "type": "object", "required": ["path"], "properties": {
                "path": { "type": "string" },
                "startLine": { "type": "integer" },
                "endLine": { "type": "integer" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "write_file",
            "description": "Write or create a UTF-8 file strictly inside the trusted repository (creates parent directories).",
            "parameters": { "type": "object", "required": ["path", "content"], "properties": {
                "path": { "type": "string" },
                "content": { "type": "string" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "edit_file",
            "description": "Replace an exact target snippet inside an existing UTF-8 file in the trusted repository.",
            "parameters": { "type": "object", "required": ["path", "target", "replacement"], "properties": {
                "path": { "type": "string" },
                "target": { "type": "string" },
                "replacement": { "type": "string" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "create_dir",
            "description": "Create a directory (and missing parent folders) strictly inside the trusted repository.",
            "parameters": { "type": "object", "required": ["path"], "properties": {
                "path": { "type": "string" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "delete_file",
            "description": "Delete a single regular file (never directories, symlinks, or .git internals) inside the trusted repository.",
            "parameters": { "type": "object", "required": ["path"], "properties": {
                "path": { "type": "string" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "move_file",
            "description": "Move or rename a file or folder strictly inside the trusted repository.",
            "parameters": { "type": "object", "required": ["from", "to"], "properties": {
                "from": { "type": "string" },
                "to": { "type": "string" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "list_dir",
            "description": "List files and directories inside a relative path in the trusted repository.",
            "parameters": { "type": "object", "properties": { "path": { "type": "string" } }}
        }}),
        json!({ "type": "function", "function": {
            "name": "search_text",
            "description": "Search UTF-8 source files for a literal text snippet inside the trusted repository.",
            "parameters": { "type": "object", "required": ["query"], "properties": {
                "query": { "type": "string" },
                "path": { "type": "string" },
                "maxResults": { "type": "integer" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "git_status_diff",
            "description": "Return read-only git status --short and git diff for the trusted repository.",
            "parameters": { "type": "object", "properties": {} }
        }}),
        json!({ "type": "function", "function": {
            "name": "run_command",
            "description": "Run an allowlisted command directly (no shell) inside the trusted repository.",
            "parameters": { "type": "object", "required": ["bin"], "properties": {
                "bin": { "type": "string" },
                "args": { "type": "array", "items": { "type": "string" } }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "memory_recall",
            "description": "Search workspace-scoped FTS5 memory for relevant past decisions or notes.",
            "parameters": { "type": "object", "required": ["query"], "properties": {
                "query": { "type": "string" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "memory_save",
            "description": "Persist a reusable fact or learning into workspace-scoped FTS5 memory.",
            "parameters": { "type": "object", "required": ["title", "content"], "properties": {
                "title": { "type": "string" },
                "content": { "type": "string" },
                "scopeTag": { "type": "string" },
                "salience": { "type": "number" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "mcp_call",
            "description": "Invoke a tool on an enabled MCP server registered in KOVA Extensions.",
            "parameters": { "type": "object", "required": ["serverId", "toolName"], "properties": {
                "serverId": { "type": "string" },
                "toolName": { "type": "string" },
                "arguments": { "type": "object" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "lsp_diagnostics",
            "description": "Run compiler/type diagnostics (rustc, tsc, ruff/pyright) inside the trusted repository.",
            "parameters": { "type": "object", "properties": {
                "lang": { "type": "string", "description": "all | rust | ts | python" },
                "fileFilter": { "type": "string" },
                "severityFilter": { "type": "string" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "web_search",
            "description": "Search the live public web (returns top titles, URLs, and snippets).",
            "parameters": { "type": "object", "required": ["query"], "properties": {
                "query": { "type": "string" },
                "limit": { "type": "integer", "description": "1..10 results (default 6)" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "web_fetch",
            "description": "Fetch live text from any public http/https URL (set renderJs: true for JS-rendered pages via headless Chromium).",
            "parameters": { "type": "object", "required": ["url"], "properties": {
                "url": { "type": "string" },
                "renderJs": { "type": "boolean" }
            }}
        }}),
        json!({ "type": "function", "function": {
            "name": "browser_tabs",
            "description": "List open tabs in the user's connected Chromium window via KOVA WORK Companion extension.",
            "parameters": { "type": "object", "properties": {} }
        }}),
        json!({ "type": "function", "function": {
            "name": "browser_snapshot",
            "description": "Read the active Chromium tab's URL, title, selection, visible text, and form inputs/buttons.",
            "parameters": { "type": "object", "properties": {} }
        }}),
        json!({ "type": "function", "function": {
            "name": "browser_action",
            "description": "Act on the connected Chromium tab (click selector, fill input, scroll, or open_tab with http/https URL).",
            "parameters": { "type": "object", "required": ["kind"], "properties": {
                "kind": { "type": "string", "description": "click | fill | scroll | open_tab" },
                "selector": { "type": "string" },
                "value": { "type": "string" },
                "dy": { "type": "integer" },
                "url": { "type": "string" }
            }}
        }}),
    ];

    for mcp in dynamic_mcp.iter().take(MAX_DYNAMIC_MCP_TOOLS) {
        tools.push(json!({ "type": "function", "function": {
            "name": mcp.fn_name,
            "description": mcp.description,
            "parameters": { "type": "object", "additionalProperties": true }
        }}));
    }

    Value::Array(tools)
}

pub fn tool_definitions_openai() -> Value {
    tool_definitions_openai_with_mcp(&[])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ToolTier {
    /// Zero tool schemas — pure chat / greetings (~27 base tokens total).
    None,
    /// Pi-class 4-tool core (read_file, write_file, edit_file, run_command).
    Lean,
    /// Full 14 built-in tools plus enabled dynamic MCP tools.
    Full,
}

const LEAN_CORE_TOOLS: &[&str] = &["read_file", "write_file", "edit_file", "run_command"];

/// Zero-cost deterministic tool tier router wired to Settings → Capabilities → Tool access.
pub(crate) fn select_tool_tier(prompt: &str, tool_access: Option<&str>) -> ToolTier {
    let mode = tool_access.unwrap_or("auto").trim().to_ascii_lowercase();
    if mode == "always" {
        return ToolTier::Full;
    }

    let lower = prompt.to_ascii_lowercase();
    const FULL_KEYWORDS: &[&str] = &[
        "git ", "git\n", "diff", "commit", "branch", "status",
        "search", "grep", "find ", "rename", "move ", "delete ", "remove ",
        "mkdir", "create dir", "list dir", "ls ", "tree", "folder",
        "memory", "remember", "recall", "mcp", "connector", "extension",
        "plugin", "lsp", "diagnostic", "typecheck", "lint",
        "internet", "online", "web ", "browse", "fetch", "look up", "lookup",
        "latest", "changelog", "release", "news", "today", "current ",
        "http://", "https://", "website", "url", "docs ", "documentation",
        "price", "weather", "compare ", "versus", " vs ",
        "chrome", "chromium", "browser", "open tab", "active tab", "click ", "fill ", "scroll",
    ];
    let wants_full = FULL_KEYWORDS.iter().any(|kw| lower.contains(kw))
        || ["@git", "@browser", "@web", "@docs", "@mcp", "@skill", "@plugin", "@terminal", "@computer", "@tasks", "@kits"]
            .iter()
            .any(|m| lower.contains(m))
        || (mode == "on_demand" && (lower.contains('@') || lower.contains('/')));
    if wants_full {
        return ToolTier::Full;
    }

    const CODE_EXTS: &[&str] = &[
        ".rs", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".go",
        ".css", ".html", ".json", ".toml", ".yaml", ".yml", ".md", ".sh", ".sql",
    ];
    const LEAN_KEYWORDS: &[&str] = &[
        "read ", "write file", "write code", "write test", "write script", "write function",
        "write to ", "edit ", "patch", "fix ", "bug", "error", "crash",
        "refactor", "build", "test", "compile", "cargo", "npm ", "node ",
        "python", "script", "implement", "update ", "change ", "debug",
        "file", "repo", "codebase", "project", "inspect", "open ",
        "create a file", "create file", "add a ", "modify", "rewrite", "run ",
    ];
    let wants_lean = CODE_EXTS.iter().any(|ext| lower.contains(ext))
        || LEAN_KEYWORDS.iter().any(|kw| lower.contains(kw))
        || (lower.contains('/') && !lower.contains("http://") && !lower.contains("https://"));

    if wants_lean {
        ToolTier::Lean
    } else {
        ToolTier::None
    }
}

fn filter_tools_for_tier(all: Value, tier: ToolTier) -> Value {
    match tier {
        ToolTier::None => Value::Array(Vec::new()),
        ToolTier::Full => all,
        ToolTier::Lean => {
            let filtered = all
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter(|item| {
                            item.get("function")
                                .and_then(|f| f.get("name"))
                                .and_then(Value::as_str)
                                .is_some_and(|n| LEAN_CORE_TOOLS.contains(&n))
                        })
                        .cloned()
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            Value::Array(filtered)
        }
    }
}

pub(crate) fn tool_definitions_gemini_with_mcp(dynamic_mcp: &[MountedMcpTool]) -> Value {
    tool_definitions_gemini_for_tier(dynamic_mcp, ToolTier::Full)
}

pub(crate) fn tool_definitions_gemini_for_tier(dynamic_mcp: &[MountedMcpTool], tier: ToolTier) -> Value {
    if tier == ToolTier::None {
        return Value::Array(Vec::new());
    }
    let list = filter_tools_for_tier(tool_definitions_openai_with_mcp(dynamic_mcp), tier);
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

pub fn tool_definitions_gemini() -> Value {
    tool_definitions_gemini_with_mcp(&[])
}

pub(crate) fn tool_definitions_anthropic_with_mcp(dynamic_mcp: &[MountedMcpTool]) -> Value {
    tool_definitions_anthropic_for_tier(dynamic_mcp, ToolTier::Full)
}

pub(crate) fn tool_definitions_anthropic_for_tier(dynamic_mcp: &[MountedMcpTool], tier: ToolTier) -> Value {
    if tier == ToolTier::None {
        return Value::Array(Vec::new());
    }
    let list = filter_tools_for_tier(tool_definitions_openai_with_mcp(dynamic_mcp), tier);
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

pub fn tool_definitions_anthropic() -> Value {
    tool_definitions_anthropic_with_mcp(&[])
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

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else if b == b' ' {
            out.push('+');
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn percent_decode_basic(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn is_disallowed_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || (v4.octets()[0] == 100 && (64..=127).contains(&v4.octets()[1]))
        }
        std::net::IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

/// Validates a public http/https URL and blocks SSRF into loopback/private/link-local hosts.
pub(crate) fn validate_public_web_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("URL must be between 1 and 2048 characters".into());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("URL must not contain whitespace or control characters".into());
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|_| "Enter a valid http:// or https:// URL".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http:// and https:// URLs are allowed".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Embedded credentials in URLs are not allowed".into());
    }
    let host = parsed.host_str().ok_or_else(|| "URL must include a host".to_string())?;
    let host_l = host.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    if host_l == "localhost"
        || host_l.ends_with(".localhost")
        || host_l.ends_with(".local")
        || host_l.ends_with(".internal")
    {
        return Err("Private or local hosts are blocked for web_fetch".into());
    }
    if let Ok(ip) = host_l.parse::<std::net::IpAddr>() {
        if is_disallowed_ip(ip) {
            return Err("Private, loopback, or link-local IP addresses are blocked".into());
        }
    }
    Ok(parsed.to_string())
}

fn strip_html_block(html: &str, tag: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(html.len());
    let mut pos = 0;
    while let Some(rel) = lower[pos..].find(&open) {
        let start = pos + rel;
        out.push_str(&html[pos..start]);
        if let Some(end_rel) = lower[start..].find(&close) {
            pos = start + end_rel + close.len();
        } else {
            pos = html.len();
            break;
        }
    }
    if pos < html.len() {
        out.push_str(&html[pos..]);
    }
    out
}

fn decode_basic_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&nbsp;", " ")
}

fn html_to_readable_text(raw: &str) -> String {
    let no_script = strip_html_block(raw, "script");
    let no_style = strip_html_block(&no_script, "style");
    let no_svg = strip_html_block(&no_style, "svg");
    let mut out = String::with_capacity(no_svg.len());
    let mut in_tag = false;
    for ch in no_svg.chars() {
        match ch {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    let decoded = decode_basic_entities(&out);
    let mut lines: Vec<String> = Vec::new();
    for line in decoded.lines() {
        let collapsed = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if !collapsed.is_empty() {
            lines.push(collapsed);
        }
    }
    lines.join("\n")
}

fn friendly_web_error(code: i32, stderr: &str) -> String {
    if code == 28 {
        return "Web request timed out.".into();
    }
    let trimmed = stderr.trim();
    if code == 22 {
        if let Some(status) = trimmed
            .rsplit(':')
            .next()
            .and_then(|s| s.trim().parse::<u16>().ok())
        {
            return match status {
                401 | 403 => format!("Access denied by website (HTTP {status})."),
                404 => "Page not found at that URL (HTTP 404).".into(),
                429 => "Website rate-limited the request (HTTP 429).".into(),
                500..=599 => format!("Website returned a server error (HTTP {status})."),
                _ => format!("Website returned HTTP {status}."),
            };
        }
    }
    if trimmed.is_empty() {
        format!("Web request failed (exit {code})")
    } else {
        trimmed.to_string()
    }
}

fn note_search_loop_brake(tool_name: &str, outcome: &mut ToolOutcome, consecutive_fails: &mut usize) {
    if tool_name != "web_search" {
        return;
    }
    if !outcome.ok || outcome.output.starts_with("No web results found") {
        *consecutive_fails += 1;
        if *consecutive_fails >= 2 {
            outcome.output.push_str(
                "\n[STOP: web_search returned no usable results repeatedly. Stop calling web_search now and tell the user clearly that live web search was blocked/empty unless Brave Search, Exa, or Tavily is connected in Connectors.]",
            );
        }
    } else {
        *consecutive_fails = 0;
    }
}

fn run_web_fetch(raw_url: &str, render_js: bool) -> Result<String, String> {
    let url = validate_public_web_url(raw_url)?;
    if let Ok(parsed) = tauri::Url::parse(&url) {
        if let Some(host) = parsed.host_str() {
            let port = parsed.port_or_known_default().unwrap_or(443);
            if let Ok(addrs) = std::net::ToSocketAddrs::to_socket_addrs(&(host, port)) {
                for addr in addrs {
                    if is_disallowed_ip(addr.ip()) {
                        return Err("Host resolves to a private or loopback IP address".into());
                    }
                }
            }
        }
    }

    let raw = if render_js {
        let output = no_window(Command::new("chromium"))
            .args(["--headless=new", "--disable-gpu", "--virtual-time-budget=5000", "--dump-dom", &url])
            .output()
            .map_err(|e| format!("Could not launch headless Chromium: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Headless Chromium failed: {}", stderr.trim()));
        }
        String::from_utf8_lossy(&output.stdout).to_string()
    } else {
        let output = no_window(Command::new("curl"))
            .args([
                "-fsSL",
                "--proto",
                "=http,https",
                "--proto-redir",
                "=http,https",
                "--max-redirs",
                "5",
                "--max-time",
                "15",
                "--max-filesize",
                "2097152",
                "-A",
                "Mozilla/5.0 (compatible; KovaWork/1.0)",
                &url,
            ])
            .output()
            .map_err(|e| format!("curl unavailable: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let code = output.status.code().unwrap_or(-1);
            return Err(friendly_web_error(code, stderr.trim()));
        }
        String::from_utf8_lossy(&output.stdout).to_string()
    };

    let readable = if raw.trim_start().starts_with('{') || raw.trim_start().starts_with('[') {
        raw
    } else {
        html_to_readable_text(&raw)
    };
    Ok(cap_utf8(&readable, MAX_TOOL_OUTPUT_BYTES))
}

fn parse_ddg_results(html: &str, limit: usize) -> Vec<(String, String)> {
    let mut results = Vec::new();
    let marker = "class=\"result__a\"";
    let mut pos = 0;
    while results.len() < limit {
        let Some(rel) = html[pos..].find(marker) else { break };
        let start = pos + rel;
        let href_chunk = &html[start.saturating_sub(260)..start + marker.len()];
        let href = href_chunk
            .rfind("href=\"")
            .and_then(|hi| {
                let s = &href_chunk[hi + 6..];
                s.find('"').map(|end| &s[..end])
            })
            .map(decode_basic_entities)
            .unwrap_or_default();
        let after = &html[start + marker.len()..];
        let title = after
            .find('>')
            .and_then(|gt| {
                let body = &after[gt + 1..];
                body.find("</a>").map(|end| html_to_readable_text(&body[..end]))
            })
            .unwrap_or_default();
        let clean_url = if let Some(idx) = href.find("uddg=") {
            let enc = href[idx + 5..].split('&').next().unwrap_or("");
            percent_decode_basic(enc)
        } else {
            href
        };
        if !title.is_empty() && (clean_url.starts_with("http://") || clean_url.starts_with("https://")) {
            results.push((title, clean_url));
        }
        pos = start + marker.len();
    }
    results
}

fn run_web_search(query: &str, limit: usize) -> Result<String, String> {
    if query.is_empty() || query.len() > 300 {
        return Err("Search query must be 1..300 characters".into());
    }
    let url = format!("https://html.duckduckgo.com/html/?q={}", percent_encode(query));
    let output = no_window(Command::new("curl"))
        .args([
            "-sSL",
            "--proto",
            "=https",
            "--max-time",
            "12",
            "--max-filesize",
            "1048576",
            "-A",
            "Mozilla/5.0 (compatible; KovaWork/1.0)",
            "-w",
            "\n%{http_code}",
            &url,
        ])
        .output()
        .map_err(|e| format!("curl unavailable: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let code = output.status.code().unwrap_or(-1);
        return Err(friendly_web_error(code, stderr.trim()));
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    let (html, http_code) = match raw.rfind('\n') {
        Some(idx) => (&raw[..idx], raw[idx + 1..].trim().parse::<u16>().unwrap_or(0)),
        None => (raw.as_ref(), 0),
    };
    if http_code != 200 {
        return Err(format!(
            "Live web search was rate-limited or challenged by the search provider (HTTP {http_code}). Stop retrying web_search; connect Brave Search, Exa, or Tavily in Connectors — or use web_fetch with a direct URL."
        ));
    }
    let results = parse_ddg_results(html, limit);
    if results.is_empty() {
        return Ok(format!(
            "No web results found for \"{query}\". If live search keeps returning no results, stop retrying and tell the user to connect Brave Search, Exa, or Tavily in Connectors."
        ));
    }
    let mut lines = vec![format!("Web search results for \"{query}\":")];
    for (i, (title, link)) in results.iter().enumerate() {
        lines.push(format!("{}. {} — {}", i + 1, title, link));
    }
    Ok(lines.join("\n"))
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
    execute_tool_with_mcp(repo_root, workspace_id, store, &[], call)
}

pub(crate) fn execute_tool_with_mcp(
    repo_root: &Path,
    workspace_id: &str,
    store: Option<&AgentStoreState>,
    dynamic_mcp: &[MountedMcpTool],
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
        "edit_file" => (|| -> Result<String, String> {
            let rel = call.args.get("path").and_then(Value::as_str).unwrap_or("");
            let target_str = call.args.get("target").and_then(Value::as_str).unwrap_or("");
            let replacement = call.args.get("replacement").and_then(Value::as_str).unwrap_or("");
            if target_str.is_empty() {
                return Err("edit_file requires non-empty target text".into());
            }
            let path = resolve_contained_path(repo_root, rel, false)?;
            let meta = fs::symlink_metadata(&path).map_err(|e| format!("stat failed: {e}"))?;
            if meta.file_type().is_symlink() {
                return Err("Refusing to edit through symlink".into());
            }
            if !meta.is_file() {
                return Err("edit_file target must be a regular file".into());
            }
            if meta.len() > MAX_WRITE_BYTES as u64 {
                return Err(format!("File exceeds {MAX_WRITE_BYTES} byte edit limit; refusing to truncate"));
            }
            let mut text = String::new();
            File::open(&path)
                .map_err(|e| format!("open failed: {e}"))?
                .read_to_string(&mut text)
                .map_err(|e| format!("read failed: {e}"))?;
            let count = text.matches(target_str).count();
            if count == 0 {
                return Err(format!("Target text not found in {rel}"));
            }
            let updated = text.replace(target_str, replacement);
            if updated.len() > MAX_WRITE_BYTES {
                return Err(format!("Edited file exceeds {MAX_WRITE_BYTES} byte limit"));
            }
            fs::write(&path, updated.as_bytes()).map_err(|e| format!("write failed: {e}"))?;
            Ok(format!("Replaced {count} occurrence(s) in {rel}"))
        })(),
        "create_dir" => (|| -> Result<String, String> {
            let rel = call.args.get("path").and_then(Value::as_str).unwrap_or("");
            if rel.trim().is_empty() {
                return Err("create_dir requires a relative path".into());
            }
            let target = resolve_contained_path(repo_root, rel, true)?;
            fs::create_dir_all(&target).map_err(|e| format!("create_dir failed: {e}"))?;
            Ok(format!("Created directory {rel}"))
        })(),
        "delete_file" => (|| -> Result<String, String> {
            let rel = call.args.get("path").and_then(Value::as_str).unwrap_or("");
            if rel.trim().is_empty() {
                return Err("delete_file requires a relative file path".into());
            }
            if has_git_internal_component(rel) {
                return Err("Refusing to delete .git internals".into());
            }
            let target = resolve_contained_path(repo_root, rel, false)?;
            if target.components().any(|c| matches!(c, Component::Normal(n) if n == ".git")) {
                return Err("Refusing to delete .git internals".into());
            }
            let meta = fs::symlink_metadata(&target).map_err(|e| format!("stat failed: {e}"))?;
            if meta.file_type().is_symlink() {
                return Err("Refusing to delete symlink".into());
            }
            if !meta.is_file() {
                return Err("delete_file only removes regular files".into());
            }
            fs::remove_file(&target).map_err(|e| format!("delete failed: {e}"))?;
            Ok(format!("Deleted {rel}"))
        })(),
        "move_file" => (|| -> Result<String, String> {
            let from_rel = call.args.get("from").and_then(Value::as_str).unwrap_or("");
            let to_rel = call.args.get("to").and_then(Value::as_str).unwrap_or("");
            if from_rel.trim().is_empty() || to_rel.trim().is_empty() {
                return Err("move_file requires non-empty from and to paths".into());
            }
            for p in [from_rel, to_rel] {
                if has_git_internal_component(p) {
                    return Err("Refusing to move .git internals".into());
                }
            }
            let src = resolve_contained_path(repo_root, from_rel, false)?;
            let dst = resolve_contained_path(repo_root, to_rel, true)?;
            if src.components().any(|c| matches!(c, Component::Normal(n) if n == ".git"))
                || dst.components().any(|c| matches!(c, Component::Normal(n) if n == ".git"))
            {
                return Err("Refusing to move .git internals".into());
            }
            if fs::symlink_metadata(&src)
                .map(|m| m.file_type().is_symlink())
                .unwrap_or(false)
            {
                return Err("Refusing to move symlink".into());
            }
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
            }
            fs::rename(&src, &dst).map_err(|e| format!("move failed: {e}"))?;
            Ok(format!("Moved {from_rel} -> {to_rel}"))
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
            let status = no_window(Command::new("git"))
                .args(["status", "--short"])
                .current_dir(repo_root)
                .output()
                .map_err(|e| format!("git status failed: {e}"))?;
            let diff = no_window(Command::new("git"))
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
            let out = no_window(Command::new(bin.trim()))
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
        "web_search" => (|| -> Result<String, String> {
            let query = call.args.get("query").and_then(Value::as_str).unwrap_or("").trim();
            let limit = call.args.get("limit").and_then(Value::as_u64).unwrap_or(6).clamp(1, 10) as usize;
            let out = run_web_search(query, limit)?;
            Ok(cap_utf8(&out, MAX_TOOL_OUTPUT_BYTES))
        })(),
        "web_fetch" => (|| -> Result<String, String> {
            let url = call.args.get("url").and_then(Value::as_str).unwrap_or("").trim();
            let render_js = call.args.get("renderJs").and_then(Value::as_bool).unwrap_or(false);
            let out = run_web_fetch(url, render_js)?;
            Ok(cap_utf8(&out, MAX_TOOL_OUTPUT_BYTES))
        })(),
        "browser_tabs" => (|| -> Result<String, String> {
            let res = crate::daemon::run_extension_action("list_tabs", json!({}), Duration::from_secs(12))?;
            Ok(cap_utf8(&res.to_string(), MAX_TOOL_OUTPUT_BYTES))
        })(),
        "browser_snapshot" => (|| -> Result<String, String> {
            let res = crate::daemon::run_extension_action("snapshot", json!({}), Duration::from_secs(12))?;
            Ok(cap_utf8(&res.to_string(), MAX_TOOL_OUTPUT_BYTES))
        })(),
        "browser_action" => (|| -> Result<String, String> {
            let kind = call.args.get("kind").and_then(Value::as_str).unwrap_or("").trim();
            if kind == "open_tab" {
                let u = call.args.get("url").and_then(Value::as_str).unwrap_or("");
                let _ = validate_public_web_url(u)?;
            }
            if !matches!(kind, "click" | "fill" | "scroll" | "open_tab") {
                return Err(format!("Unsupported browser_action kind: {kind}"));
            }
            let res = crate::daemon::run_extension_action("dom_action", call.args.clone(), Duration::from_secs(15))?;
            Ok(cap_utf8(&res.to_string(), MAX_TOOL_OUTPUT_BYTES))
        })(),
        "lsp_diagnostics" => (|| -> Result<String, String> {
            let canonical = fs::canonicalize(repo_root)
                .map_err(|e| format!("Trusted repo root inaccessible: {e}"))?;
            let repo_str = canonical.to_string_lossy().to_string();
            let lang = call.args.get("lang").and_then(Value::as_str).map(str::to_string);
            let file_filter = call
                .args
                .get("fileFilter")
                .and_then(Value::as_str)
                .map(str::to_string);
            let severity_filter = call
                .args
                .get("severityFilter")
                .and_then(Value::as_str)
                .map(str::to_string);
            let report = run_lsp_diagnostics_with_trusted(
                Some(repo_str.clone()),
                lang,
                file_filter,
                severity_filter,
                &[repo_str],
            )?;
            let mut lines = vec![format!(
                "ok={} tools_run=[{}] tools_skipped=[{}] count={}",
                report.ok,
                report.tools_run.join(", "),
                report.tools_skipped.join(", "),
                report.diagnostics.len()
            )];
            for d in report.diagnostics.iter().take(50) {
                lines.push(format!(
                    "{} {}:{}:{} {}",
                    d.severity, d.file, d.line, d.column, d.message
                ));
            }
            Ok(cap_utf8(&lines.join("\n"), MAX_TOOL_OUTPUT_BYTES))
        })(),
        other => {
            if let Some(mounted) = dynamic_mcp.iter().find(|m| m.fn_name == other) {
                let args = if call.args.is_object() {
                    call.args.clone()
                } else {
                    json!({})
                };
                call_enabled_mcp_tool(&mounted.server_id, &mounted.tool_name, args)
                    .map(|out| cap_utf8(&out, MAX_TOOL_OUTPUT_BYTES))
            } else {
                Err(format!("Unknown tool: {other}"))
            }
        }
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

fn has_git_internal_component(raw: &str) -> bool {
    let normalized = raw.trim().replace('\\', "/");
    Path::new(&normalized)
        .components()
        .any(|c| matches!(c, Component::Normal(n) if n.eq_ignore_ascii_case(".git")))
}

fn resolve_engine_provider(provider: &str) -> Result<(ApiProtocol, String), String> {
    let key = provider.trim().to_ascii_lowercase();
    if matches!(key.as_str(), "anthropic" | "anthropic-api" | "claude") {
        return Ok((ApiProtocol::Anthropic, "https://api.anthropic.com/v1".into()));
    }
    if matches!(key.as_str(), "gemini" | "gemini-api" | "google") {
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

#[derive(Default)]
struct PendingToolDelta {
    id: String,
    name: String,
    args_buf: String,
}

#[derive(Default)]
struct SseTurnAccumulator {
    text: String,
    input_tokens: u64,
    output_tokens: u64,
    openai_calls: BTreeMap<usize, PendingToolDelta>,
    anth_calls: BTreeMap<usize, PendingToolDelta>,
    gemini_calls: Vec<ToolCall>,
    error: Option<String>,
}

impl SseTurnAccumulator {
    fn feed_line(&mut self, protocol: ApiProtocol, line: &str) -> bool {
        let trimmed = line.trim();
        let Some(data) = trimmed.strip_prefix("data:") else {
            return false;
        };
        let payload = data.trim();
        if payload.is_empty() || payload == "[DONE]" {
            return true;
        }
        let parsed = parse_sse_data_line(protocol, trimmed);
        if !parsed.delta.is_empty() {
            self.text.push_str(&parsed.delta);
        }
        if let Some(i) = parsed.input_tokens {
            self.input_tokens = i;
        }
        if let Some(o) = parsed.output_tokens {
            self.output_tokens = o;
        }
        let Ok(val) = serde_json::from_str::<Value>(payload) else {
            return true;
        };
        if let Some(err_msg) = val
            .get("error")
            .and_then(|e| e.get("message").or(Some(e)))
            .and_then(Value::as_str)
        {
            self.error = Some(err_msg.to_string());
            return true;
        }
        match protocol {
            ApiProtocol::Anthropic => {
                let kind = val.get("type").and_then(Value::as_str).unwrap_or("");
                let idx = val.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                if kind == "content_block_start" {
                    if let Some(cb) = val.get("content_block") {
                        if cb.get("type").and_then(Value::as_str) == Some("tool_use") {
                            let entry = self.anth_calls.entry(idx).or_default();
                            if let Some(id) = cb.get("id").and_then(Value::as_str) {
                                entry.id = id.to_string();
                            }
                            if let Some(name) = cb.get("name").and_then(Value::as_str) {
                                entry.name = name.to_string();
                            }
                        }
                    }
                } else if kind == "content_block_delta" {
                    if let Some(delta) = val.get("delta") {
                        if delta.get("type").and_then(Value::as_str) == Some("input_json_delta") {
                            if let Some(frag) = delta.get("partial_json").and_then(Value::as_str) {
                                self.anth_calls.entry(idx).or_default().args_buf.push_str(frag);
                            }
                        }
                    }
                }
            }
            ApiProtocol::Gemini => {
                if let Some(parts) = val
                    .get("candidates")
                    .and_then(Value::as_array)
                    .and_then(|a| a.first())
                    .and_then(|c| c.get("content"))
                    .and_then(|c| c.get("parts"))
                    .and_then(Value::as_array)
                {
                    for part in parts {
                        if let Some(fc) = part.get("functionCall") {
                            let name = fc.get("name").and_then(Value::as_str).unwrap_or("").to_string();
                            let args = fc.get("args").cloned().unwrap_or_else(|| json!({}));
                            if !name.is_empty() {
                                let id = format!("gem_{}", self.gemini_calls.len() + 1);
                                self.gemini_calls.push(ToolCall { id, name, args });
                            }
                        }
                    }
                }
            }
            _ => {
                if let Some(arr) = val
                    .get("choices")
                    .and_then(Value::as_array)
                    .and_then(|a| a.first())
                    .and_then(|c| c.get("delta"))
                    .and_then(|d| d.get("tool_calls"))
                    .and_then(Value::as_array)
                {
                    for tc in arr {
                        let idx = tc.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let entry = self.openai_calls.entry(idx).or_default();
                        if let Some(id) = tc.get("id").and_then(Value::as_str) {
                            if !id.is_empty() {
                                entry.id = id.to_string();
                            }
                        }
                        if let Some(func) = tc.get("function") {
                            if let Some(name) = func.get("name").and_then(Value::as_str) {
                                if !name.is_empty() {
                                    entry.name.push_str(name);
                                }
                            }
                            if let Some(args) = func.get("arguments").and_then(Value::as_str) {
                                entry.args_buf.push_str(args);
                            }
                        }
                    }
                }
            }
        }
        true
    }

    fn finish(self, protocol: ApiProtocol) -> Result<TurnResponse, String> {
        if let Some(err) = self.error {
            return Err(err);
        }
        let tool_calls = match protocol {
            ApiProtocol::Gemini => self.gemini_calls,
            ApiProtocol::Anthropic => self
                .anth_calls
                .into_values()
                .enumerate()
                .filter(|(_, c)| !c.name.is_empty())
                .map(|(i, c)| ToolCall {
                    id: if c.id.is_empty() { format!("anth_{}", i + 1) } else { c.id },
                    name: c.name,
                    args: if c.args_buf.trim().is_empty() {
                        json!({})
                    } else {
                        serde_json::from_str::<Value>(&c.args_buf).unwrap_or_else(|_| json!({}))
                    },
                })
                .collect(),
            _ => self
                .openai_calls
                .into_values()
                .enumerate()
                .filter(|(_, c)| !c.name.is_empty())
                .map(|(i, c)| ToolCall {
                    id: if c.id.is_empty() { format!("call_{}", i + 1) } else { c.id },
                    name: c.name,
                    args: if c.args_buf.trim().is_empty() {
                        json!({})
                    } else {
                        serde_json::from_str::<Value>(&c.args_buf).unwrap_or_else(|_| json!({}))
                    },
                })
                .collect(),
        };
        Ok(TurnResponse {
            text: self.text,
            tool_calls,
            input_tokens: self.input_tokens,
            output_tokens: self.output_tokens,
        })
    }
}

#[cfg(test)]
fn parse_sse_turn_response(
    protocol: ApiProtocol,
    raw: &str,
    mut on_delta: impl FnMut(&str),
) -> Result<TurnResponse, String> {
    let mut acc = SseTurnAccumulator::default();
    let mut last_len = 0usize;
    for line in raw.lines() {
        acc.feed_line(protocol, line);
        if acc.text.len() > last_len {
            last_len = acc.text.len();
            on_delta(&acc.text);
        }
    }
    acc.finish(protocol)
}

#[allow(clippy::too_many_arguments)]
fn dispatch_turn_http(
    protocol: ApiProtocol,
    base_url: &str,
    model: &str,
    system_prompt: &str,
    messages: &[Value],
    dynamic_mcp: &[MountedMcpTool],
    tool_tier: ToolTier,
    secret: Option<&str>,
    expected_key_label: &str,
    provider_label: &str,
    cancelled: &AtomicBool,
    mut on_delta: impl FnMut(&str),
) -> Result<TurnResponse, String> {
    let base = validate_base_url(base_url)?;
    let is_loopback_http = base.starts_with("http://");
    let mut headers = vec![
        ("Content-Type".to_string(), "application/json".to_string()),
        ("Accept".to_string(), "text/event-stream, application/json".to_string()),
    ];
    let (url, body) = match protocol {
        ApiProtocol::Gemini => {
            let key = secret.filter(|s| !s.is_empty()).ok_or_else(|| {
                format!("Missing Vault API key '{expected_key_label}' for '{provider_label}'. Save it in Settings → Providers or Vault.")
            })?;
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
            let mut payload = json!({
                "systemInstruction": { "parts": [{ "text": system_prompt }] },
                "contents": gem_contents
            });
            if tool_tier != ToolTier::None {
                payload["tools"] = tool_definitions_gemini_for_tier(dynamic_mcp, tool_tier);
            }
            (
                format!("{base}/models/{model}:streamGenerateContent?alt=sse"),
                payload.to_string(),
            )
        }
        ApiProtocol::Anthropic => {
            let key = secret.filter(|s| !s.is_empty()).ok_or_else(|| {
                format!("Missing Vault API key '{expected_key_label}' for '{provider_label}'. Save it in Settings → Providers or Vault.")
            })?;
            headers.push(("x-api-key".into(), key.to_string()));
            headers.push(("anthropic-version".into(), "2023-06-01".into()));
            let mut payload = json!({
                "model": model,
                "max_tokens": 4096,
                "stream": true,
                "system": system_prompt,
                "messages": messages
            });
            if tool_tier != ToolTier::None {
                payload["tools"] = tool_definitions_anthropic_for_tier(dynamic_mcp, tool_tier);
            }
            (format!("{base}/messages"), payload.to_string())
        }
        _ => {
            if !is_loopback_http {
                let key = secret.filter(|s| !s.is_empty()).ok_or_else(|| {
                    format!("Missing Vault API key '{expected_key_label}' for '{provider_label}'. Save it in Settings → Providers or Vault.")
                })?;
                headers.push(("Authorization".into(), format!("Bearer {key}")));
            } else if let Some(k) = secret.filter(|s| !s.is_empty()) {
                headers.push(("Authorization".into(), format!("Bearer {k}")));
            }
            let mut full_msgs = vec![json!({ "role": "system", "content": system_prompt })];
            full_msgs.extend_from_slice(messages);
            let mut payload = json!({
                "model": model,
                "max_tokens": 4096,
                "stream": true,
                "messages": full_msgs
            });
            if tool_tier != ToolTier::None {
                payload["tools"] = filter_tools_for_tier(tool_definitions_openai_with_mcp(dynamic_mcp), tool_tier);
            }
            if !is_loopback_http {
                payload["stream_options"] = json!({ "include_usage": true });
            }
            (format!("{base}/chat/completions"), payload.to_string())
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
    let body_file = PrivateTempBody::write(plan.body.as_bytes())?;
    let body_arg = body_file.curl_arg();
    let mut child = no_window(Command::new("curl"))
        .args(["--config", "-", "--data-binary", &body_arg])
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

    let stderr_handle = child.stderr.take().map(|mut err| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = err.by_ref().take(64 * 1024).read_to_end(&mut buf);
            String::from_utf8_lossy(&buf).to_string()
        })
    });

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed capturing curl stdout".to_string())?;
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    let mut raw_fallback = String::new();
    let mut acc = SseTurnAccumulator::default();
    let mut saw_sse = false;
    let mut last_len = 0usize;

    loop {
        if cancelled.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(h) = stderr_handle {
                let _ = h.join();
            }
            return Err("Run cancelled".into());
        }
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                if acc.feed_line(protocol, &line) {
                    saw_sse = true;
                    if acc.text.len() > last_len {
                        last_len = acc.text.len();
                        on_delta(&acc.text);
                    }
                } else if !saw_sse {
                    raw_fallback.push_str(&line);
                }
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(h) = stderr_handle {
                    let _ = h.join();
                }
                return Err(format!("HTTP stream read failed: {e}"));
            }
        }
    }

    let stderr_text = stderr_handle.and_then(|h| h.join().ok()).unwrap_or_default();
    let status = child
        .wait()
        .map_err(|e| format!("HTTP turn wait failed: {e}"))?;
    drop(body_file);
    if !status.success() {
        let code = status.code().unwrap_or(-1);
        let scrubbed = secret
            .map(|s| stderr_text.trim().replace(s, "[REDACTED]"))
            .unwrap_or_else(|| stderr_text.trim().to_string());
        return Err(friendly_http_error(code, &scrubbed));
    }
    if saw_sse {
        acc.finish(protocol)
    } else {
        let resp = parse_turn_response(protocol, &raw_fallback)?;
        if !resp.text.is_empty() {
            on_delta(&resp.text);
        }
        Ok(resp)
    }
}

fn is_local_endpoint(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("http://127.0.0.1")
        || lower.starts_with("http://localhost")
        || lower.starts_with("http://[::1]")
        || lower.starts_with("https://127.0.0.1")
        || lower.starts_with("https://localhost")
}

/// Returns `false` for client/configuration errors (missing keys, HTTP 400/401/403/404)
/// so misconfiguration never locks a provider behind a tripped circuit breaker.
fn should_trip_circuit_breaker(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    !(lower.contains("missing vault api key")
        || lower.contains("authentication failed")
        || lower.contains("http 400")
        || lower.contains("http 401")
        || lower.contains("http 403")
        || lower.contains("http 404")
        || lower.contains("model or endpoint not found")
        || lower.contains("prompt cannot be empty")
        || lower.contains("circuit breaker is open")
        || lower.contains("budget exceeded")
        || lower.contains("not trusted")
        || lower.contains("reached max turns"))
}

fn friendly_http_error(code: i32, stderr: &str) -> String {
    if code == 28 {
        return format!("Model turn timed out after {HTTP_TURN_TIMEOUT_SECS}s");
    }
    let trimmed = stderr.trim();
    if code == 22 {
        if let Some(status) = trimmed
            .rsplit(':')
            .next()
            .and_then(|s| s.trim().parse::<u16>().ok())
        {
            return match status {
                400 => "Request rejected by provider (HTTP 400). Check the model ID or your API key in Settings → Secret vault.".into(),
                401 | 403 => format!("Authentication failed (HTTP {status}). Check your API key in Settings → Secret vault."),
                404 => "Model or endpoint not found (HTTP 404). Try another model in the picker.".into(),
                429 => "Rate limit reached (HTTP 429). Free-tier models get throttled upstream — wait a moment or pick another model.".into(),
                500..=599 => format!("Provider is temporarily unavailable (HTTP {status}). Retry or switch models."),
                _ => format!("Provider returned HTTP {status}. Try again or switch models."),
            };
        }
    }
    if trimmed.is_empty() {
        format!("HTTP request failed (exit {code})")
    } else {
        trimmed.to_string()
    }
}

fn sanitize_reflection_id(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .take(64)
        .collect();
    if clean.is_empty() {
        "kova-run".to_string()
    } else {
        clean
    }
}

fn derive_learning_domain(outcomes: &[ToolOutcome]) -> String {
    let has = |needle: &str| outcomes.iter().any(|o| o.ok && o.name == needle);
    if has("lsp_diagnostics") {
        "lsp-verified".to_string()
    } else if outcomes.iter().any(|o| o.ok && (o.name == "mcp_call" || o.name.starts_with("mcp__"))) {
        "mcp-workflow".to_string()
    } else if has("write_file") {
        "code-edit".to_string()
    } else if has("run_command") {
        "cmd-verified".to_string()
    } else {
        "repo-analysis".to_string()
    }
}

/// Hermes-class automatic closed-loop learning: saves a redacted summary of
/// successful tool-calling runs to SQLite FTS5 memory, records a winning
/// reflection so `suggest_skills_internal(2)` can auto-promote repeated wins
/// into `SKILL.md` drafts, and appends a hash-chained `auto_learning_recorded`
/// event to the session log.
fn record_post_run_learning(
    store: &AgentStoreState,
    workspace_id: &str,
    session_id: &str,
    prompt: &str,
    outcomes: &[ToolOutcome],
    final_text: &str,
    write_global_reflection: bool,
) {
    let ok_tools: Vec<&str> = outcomes
        .iter()
        .filter(|o| o.ok)
        .map(|o| o.name.as_str())
        .collect();
    if ok_tools.is_empty() {
        return;
    }
    let domain = derive_learning_domain(outcomes);
    let safe_prompt: String = if looks_like_raw_secret(prompt) {
        "[redacted prompt]".to_string()
    } else {
        prompt.trim().chars().take(110).collect()
    };
    let safe_reply: String = if looks_like_raw_secret(final_text) {
        "[redacted output]".to_string()
    } else {
        final_text.trim().chars().take(180).collect()
    };
    let mut uniq_tools: Vec<&str> = Vec::new();
    for t in ok_tools.iter().copied() {
        if !uniq_tools.contains(&t) {
            uniq_tools.push(t);
        }
    }
    let lesson = format!(
        "Task: {safe_prompt} | Tools: {} | Outcome: {safe_reply}",
        uniq_tools.join(", ")
    );
    let title: String = format!("Run win ({domain}): {safe_prompt}")
        .chars()
        .take(110)
        .collect();

    let memory_id = store.0.lock().ok().and_then(|conn| {
        save_memory(&conn, workspace_id, &title, &lesson, Some("auto-run"), Some(1.5))
            .ok()
            .map(|m| m.id)
    });

    let (reflection_id, skill_draft_count) = if write_global_reflection {
        let task_id = sanitize_reflection_id(session_id);
        let rid = add_reflection_internal(&task_id, "kova-engine", &domain, "win", &lesson)
            .ok()
            .map(|r| r.id);
        let count = suggest_skills_internal(2, Some(&domain)).map(|d| d.len()).unwrap_or(0);
        (rid, count)
    } else {
        (None, 0)
    };

    if let Ok(conn) = store.0.lock() {
        let payload = json!({
            "memoryId": memory_id,
            "reflectionId": reflection_id,
            "domain": domain,
            "okToolCount": ok_tools.len(),
            "tools": uniq_tools,
            "skillDraftCount": skill_draft_count
        })
        .to_string();
        let _ = append_event(&conn, session_id, "auto_learning_recorded", &payload);
    }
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
    call_model: F,
    on_progress: impl FnMut(usize, &str, &[ToolOutcome], u64, u64),
) -> Result<EngineRunSnapshot, String>
where
    F: FnMut(&[Value]) -> Result<TurnResponse, String>,
{
    run_agent_loop_with_mcp(
        protocol,
        repo_root,
        workspace_id,
        session_id,
        store,
        &[],
        prompt,
        max_turns,
        cancelled,
        false,
        PermissionMode::Bypass,
        |_, _| ApprovalDecision::Approve,
        call_model,
        on_progress,
    )
}

#[allow(clippy::too_many_arguments)]
fn execute_gated_tool(
    repo_root: &Path,
    workspace_id: &str,
    session_id: &str,
    store: Option<&AgentStoreState>,
    dynamic_mcp: &[MountedMcpTool],
    mode: &mut PermissionMode,
    tc: &ToolCall,
    approve: &mut impl FnMut(&ToolCall, PermissionMode) -> ApprovalDecision,
) -> ToolOutcome {
    if let Some(st) = store {
        if let Ok(conn) = st.0.lock() {
            let _ = append_event(&conn, session_id, "tool_call", &json!(tc).to_string());
        }
    }
    let outcome = if requires_approval(*mode, &tc.name) {
        let decision = approve(tc, *mode);
        if let Some(st) = store {
            if let Ok(conn) = st.0.lock() {
                let _ = append_event(
                    &conn,
                    session_id,
                    "tool_approval_decision",
                    &json!({ "callId": tc.id, "tool": tc.name, "decision": decision }).to_string(),
                );
            }
        }
        match decision {
            ApprovalDecision::Approve => {
                execute_tool_with_mcp(repo_root, workspace_id, store, dynamic_mcp, tc)
            }
            ApprovalDecision::AcceptEdits => {
                *mode = PermissionMode::AcceptEdits;
                execute_tool_with_mcp(repo_root, workspace_id, store, dynamic_mcp, tc)
            }
            ApprovalDecision::Deny => ToolOutcome {
                call_id: tc.id.clone(),
                name: tc.name.clone(),
                ok: false,
                output: "Tool call denied by user.".into(),
            },
        }
    } else {
        execute_tool_with_mcp(repo_root, workspace_id, store, dynamic_mcp, tc)
    };
    if let Some(st) = store {
        if let Ok(conn) = st.0.lock() {
            let _ = append_event(&conn, session_id, "tool_result", &json!(&outcome).to_string());
        }
    }
    outcome
}

fn load_prior_conversation_messages(
    protocol: ApiProtocol,
    store: &AgentStoreState,
    session_id: &str,
) -> Vec<Value> {
    let Ok(conn) = store.0.lock() else {
        return Vec::new();
    };
    let Ok(events) = list_events(&conn, session_id) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for ev in events.iter().rev().take(24).rev() {
        let Ok(val) = serde_json::from_str::<Value>(&ev.payload_json) else {
            continue;
        };
        let text = val.get("text").and_then(Value::as_str).unwrap_or("").trim();
        if text.is_empty() {
            continue;
        }
        let capped = cap_utf8(text, 4000);
        match ev.event_type.as_str() {
            "user_prompt" => match protocol {
                ApiProtocol::Gemini => out.push(json!({ "role": "user", "parts": [{ "text": capped }] })),
                _ => out.push(json!({ "role": "user", "content": capped })),
            },
            "assistant_message" => match protocol {
                ApiProtocol::Gemini => out.push(json!({ "role": "model", "parts": [{ "text": capped }] })),
                _ => out.push(json!({ "role": "assistant", "content": capped })),
            },
            _ => {}
        }
    }
    out
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_agent_loop_with_mcp<F>(
    protocol: ApiProtocol,
    repo_root: &Path,
    workspace_id: &str,
    session_id: &str,
    store: Option<&AgentStoreState>,
    dynamic_mcp: &[MountedMcpTool],
    prompt: &str,
    max_turns: usize,
    cancelled: &AtomicBool,
    write_global_reflection: bool,
    permission_mode: PermissionMode,
    approve: impl FnMut(&ToolCall, PermissionMode) -> ApprovalDecision,
    call_model: F,
    on_progress: impl FnMut(usize, &str, &[ToolOutcome], u64, u64),
) -> Result<EngineRunSnapshot, String>
where
    F: FnMut(&[Value]) -> Result<TurnResponse, String>,
{
    run_agent_loop_with_history(
        protocol,
        repo_root,
        workspace_id,
        session_id,
        store,
        dynamic_mcp,
        &[],
        prompt,
        max_turns,
        cancelled,
        write_global_reflection,
        permission_mode,
        approve,
        call_model,
        on_progress,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_agent_loop_with_history<F>(
    protocol: ApiProtocol,
    repo_root: &Path,
    workspace_id: &str,
    session_id: &str,
    store: Option<&AgentStoreState>,
    dynamic_mcp: &[MountedMcpTool],
    initial_history: &[Value],
    prompt: &str,
    max_turns: usize,
    cancelled: &AtomicBool,
    write_global_reflection: bool,
    mut permission_mode: PermissionMode,
    mut approve: impl FnMut(&ToolCall, PermissionMode) -> ApprovalDecision,
    mut call_model: F,
    mut on_progress: impl FnMut(usize, &str, &[ToolOutcome], u64, u64),
) -> Result<EngineRunSnapshot, String>
where
    F: FnMut(&[Value]) -> Result<TurnResponse, String>,
{
    let limit = max_turns.clamp(1, HARD_MAX_TURNS);
    let mut messages: Vec<Value> = initial_history.to_vec();
    messages.push(match protocol {
        ApiProtocol::Gemini => json!({ "role": "user", "parts": [{ "text": prompt.trim() }] }),
        _ => json!({ "role": "user", "content": prompt.trim() }),
    });
    let mut outcomes: Vec<ToolOutcome> = Vec::new();
    let mut final_text = String::new();
    let mut total_in = 0u64;
    let mut total_out = 0u64;
    let mut consecutive_search_fails: usize = 0;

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
                pending_approval: None,
                permission_mode,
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
                if outcomes.iter().any(|o| o.ok) {
                    record_post_run_learning(
                        st,
                        workspace_id,
                        session_id,
                        prompt,
                        &outcomes,
                        &final_text,
                        write_global_reflection,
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
                pending_approval: None,
                permission_mode,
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
                    let mut outcome = execute_gated_tool(
                        repo_root,
                        workspace_id,
                        session_id,
                        store,
                        dynamic_mcp,
                        &mut permission_mode,
                        tc,
                        &mut approve,
                    );
                    note_search_loop_brake(&tc.name, &mut outcome, &mut consecutive_search_fails);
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
                    let mut outcome = execute_gated_tool(
                        repo_root,
                        workspace_id,
                        session_id,
                        store,
                        dynamic_mcp,
                        &mut permission_mode,
                        tc,
                        &mut approve,
                    );
                    note_search_loop_brake(&tc.name, &mut outcome, &mut consecutive_search_fails);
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
                    let mut outcome = execute_gated_tool(
                        repo_root,
                        workspace_id,
                        session_id,
                        store,
                        dynamic_mcp,
                        &mut permission_mode,
                        tc,
                        &mut approve,
                    );
                    note_search_loop_brake(&tc.name, &mut outcome, &mut consecutive_search_fails);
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
// Shared engine helpers (used by both Tauri IPC and the loopback HTTP daemon)
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
pub(crate) fn start_engine_run_inner(
    engine_state: &AgentEngineState,
    store_state: &AgentStoreState,
    workspace_id: String,
    provider: String,
    model: String,
    repo_cwd: String,
    prompt: String,
    session_id: Option<String>,
    secret_name: Option<String>,
    max_turns: Option<usize>,
    permission_mode: Option<PermissionMode>,
    system_prompt_override: Option<String>,
    tool_access: Option<String>,
) -> Result<EngineRunHandle, String> {
    if prompt.trim().is_empty() {
        return Err("Prompt cannot be empty".into());
    }
    let trusted = read_trusted_repos()?;
    let trusted_repo = resolve_trusted_repo_with_list(Some(repo_cwd), &trusted)?;
    let (protocol, base_url) = resolve_engine_provider(&provider)?;
    if let Some(secs) = open_breaker_cooldown_secs(&provider) {
        return Err(format!(
            "Circuit breaker is open for '{provider}' ({secs}s cooldown remaining). Reset breaker or switch models."
        ));
    }
    if let Ok(budget) = harness_budget_check(1, 0.0, 0.05) {
        if !budget.allowed {
            return Err(format!("Budget exceeded: {}", budget.reason));
        }
    }

    let (sid, initial_history) = match session_id.filter(|s| !s.trim().is_empty()) {
        Some(existing) => {
            {
                let conn = store_state.0.lock().map_err(|_| "agent store lock poisoned")?;
                let sess = get_session(&conn, &existing)?;
                if sess.workspace_id != workspace_id {
                    return Err("Session does not belong to the active workspace".into());
                }
            }
            let hist = load_prior_conversation_messages(protocol, store_state, &existing);
            (existing, hist)
        }
        None => {
            let conn = store_state.0.lock().map_err(|_| "agent store lock poisoned")?;
            let id = create_session(
                &conn,
                &workspace_id,
                &prompt,
                &trusted_repo.to_string_lossy(),
                &provider,
                &model,
            )?
            .id;
            (id, Vec::new())
        }
    };

    let tool_tier = select_tool_tier(&prompt, tool_access.as_deref());
    let default_base_prompt = match tool_tier {
        ToolTier::None => "You are a helpful, concise AI assistant running inside Kova Work — a local-first desktop AI coding and workspace app (Rust tool engine, local file read/write/edit, shell commands, git diffs, LSP diagnostics, MCP connectors, multi-provider BYOK & local models, integrated terminal, browser, and Kits/Canvas). Be honest about the underlying model you are running.",
        ToolTier::Lean | ToolTier::Full => "You are a helpful AI assistant inside Kova Work (a local-first desktop AI coding and workspace app) with access to local repository tools, live public web tools (web_search, web_fetch with optional renderJs via headless Chromium), and live Chromium companion extension tools (browser_tabs, browser_snapshot, browser_action). For greetings or general questions, reply directly and concisely without calling tools. Use web_search/web_fetch freely when asked for current info, docs, changelogs, or URLs. Use local repo or browser tools only when relevant. Be honest about the underlying model you are running.",
    };
    let custom_base = system_prompt_override
        .map(|s| s.replace('\0', "").trim().chars().take(32_000).collect::<String>())
        .filter(|s| !s.is_empty());
    let mut system_parts = vec![custom_base.unwrap_or_else(|| default_base_prompt.to_string())];
    if tool_tier == ToolTier::Full {
        if let Some(ext) = build_session_extensions_context(1536) {
            system_parts.push(ext);
        }
    }
    if tool_tier != ToolTier::None {
        if let Ok(conn) = store_state.0.lock() {
            if let Some(mem) = recall_memories_context(&conn, &workspace_id, &prompt, 5, 1024) {
                system_parts.push(mem);
            }
        }
    }
    let system_prompt = system_parts.join("\n\n");
    let secret_meta = lookup_provider_config(&provider).or_else(|| {
        default_providers()
            .into_iter()
            .find(|p| p.id == provider || p.id.starts_with(&format!("{provider}-")))
    });
    let effective_secret_name = secret_name
        .filter(|s| !s.trim().is_empty())
        .or_else(|| secret_meta.as_ref().and_then(|p| p.secret_name.clone()));
    let env_var_fallback = secret_meta.as_ref().and_then(|p| p.env_var.clone());
    let secret = effective_secret_name
        .as_deref()
        .and_then(read_secret_internal)
        .or_else(|| {
            env_var_fallback
                .as_deref()
                .and_then(|ev| std::env::var(ev).ok())
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        });
    let expected_key_label = effective_secret_name
        .clone()
        .unwrap_or_else(|| format!("{provider}_api_key"));
    if secret.is_none() && effective_secret_name.is_some() && !is_local_endpoint(&base_url) {
        return Err(format!(
            "Missing Vault API key '{expected_key_label}' for '{provider}'. Add it in Settings → Secret vault or switch models."
        ));
    }
    let provider_label = provider.clone();
    let run_id = format!("erun-{}", ENGINE_RUN_SEQ.fetch_add(1, Ordering::Relaxed));

    let mode = permission_mode.unwrap_or_default();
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
        pending_approval: None,
        permission_mode: mode,
        error: None,
        done: false,
    }));
    let cancelled = Arc::new(AtomicBool::new(false));
    let gate = Arc::new(ApprovalGate::default());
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
                gate: Arc::clone(&gate),
            },
        );
    }

    let snap_t = Arc::clone(&snap);
    let cancel_t = Arc::clone(&cancelled);
    let gate_t = Arc::clone(&gate);
    let run_id_t = run_id.clone();
    let sid_t = sid.clone();
    let turns = max_turns.unwrap_or(DEFAULT_MAX_TURNS);
    let store_worker = store_state.clone();
    thread::spawn(move || {
        // DSH-class reversible per-run dynamic MCP tool mount: only pay MCP
        // startup cost when the prompt actually routes to Full tier.
        let dynamic_mcp = if tool_tier == ToolTier::Full {
            discover_enabled_mcp_tools(MAX_DYNAMIC_MCP_TOOLS)
        } else {
            Vec::new()
        };
        if !dynamic_mcp.is_empty() {
            if let Ok(conn) = store_worker.0.lock() {
                let names: Vec<&str> = dynamic_mcp.iter().map(|m| m.fn_name.as_str()).collect();
                let _ = append_event(
                    &conn,
                    &sid_t,
                    "mcp_tools_mounted",
                    &json!({ "count": dynamic_mcp.len(), "tools": names }).to_string(),
                );
            }
        }

        let res = run_agent_loop_with_history(
            protocol,
            &trusted_repo,
            &workspace_id,
            &sid_t,
            Some(&store_worker),
            &dynamic_mcp,
            &initial_history,
            &prompt,
            turns,
            &cancel_t,
            true,
            mode,
            |tc, cur_mode| {
                let preview = cap_utf8(&tc.args.to_string(), 600);
                if let Ok(mut g) = snap_t.lock() {
                    g.status = EngineRunStatus::AwaitingApproval;
                    g.permission_mode = cur_mode;
                    g.pending_approval = Some(PendingApproval {
                        call_id: tc.id.clone(),
                        tool_name: tc.name.clone(),
                        summary: summarize_tool_call(tc),
                        args_preview: preview,
                        allow_accept_edits: cur_mode == PermissionMode::Ask && is_edit_tool(&tc.name),
                    });
                }
                let decision = {
                    let mut slot = match gate_t.decision.lock() {
                        Ok(g) => g,
                        Err(_) => return ApprovalDecision::Deny,
                    };
                    loop {
                        if cancel_t.load(Ordering::Relaxed) {
                            break ApprovalDecision::Deny;
                        }
                        if let Some((cid, dec)) = slot.take() {
                            if cid == tc.id {
                                break dec;
                            }
                        }
                        let (next, _) = match gate_t.cv.wait_timeout(slot, Duration::from_millis(150)) {
                            Ok(pair) => pair,
                            Err(_) => return ApprovalDecision::Deny,
                        };
                        slot = next;
                    }
                };
                if let Ok(mut g) = snap_t.lock() {
                    g.pending_approval = None;
                    g.status = EngineRunStatus::Running;
                    if decision == ApprovalDecision::AcceptEdits {
                        g.permission_mode = PermissionMode::AcceptEdits;
                    }
                }
                decision
            },
            |msgs| {
                let snap_delta = Arc::clone(&snap_t);
                dispatch_turn_http(
                    protocol,
                    &base_url,
                    &model,
                    &system_prompt,
                    msgs,
                    &dynamic_mcp,
                    tool_tier,
                    secret.as_deref(),
                    &expected_key_label,
                    &provider_label,
                    &cancel_t,
                    move |live_text| {
                        if let Ok(mut g) = snap_delta.lock() {
                            g.text = live_text.to_string();
                        }
                    },
                )
            },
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

        drop(dynamic_mcp);

        let ok = matches!(res, Ok(ref s) if s.status == EngineRunStatus::Completed);
        if !cancel_t.load(Ordering::Relaxed) {
            let should_record = match &res {
                Ok(_) => true,
                Err(e) => should_trip_circuit_breaker(e),
            };
            if should_record {
                let _ = record_breaker_internal(&provider, ok, Some(3), Some(120_000));
            }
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

pub(crate) fn poll_engine_run_inner(
    engine_state: &AgentEngineState,
    run_id: &str,
) -> Result<EngineRunSnapshot, String> {
    let runs = engine_state.0.lock().map_err(|_| "engine lock poisoned")?;
    let entry = runs
        .get(run_id)
        .ok_or_else(|| format!("Unknown engine run_id: {run_id}"))?;
    let snap = entry.snap.lock().map_err(|_| "snapshot lock poisoned")?;
    Ok(snap.clone())
}

pub(crate) fn cancel_engine_run_inner(
    engine_state: &AgentEngineState,
    run_id: &str,
) -> Result<Value, String> {
    let runs = engine_state.0.lock().map_err(|_| "engine lock poisoned")?;
    let entry = runs
        .get(run_id)
        .ok_or_else(|| format!("Unknown engine run_id: {run_id}"))?;
    entry.cancelled.store(true, Ordering::Relaxed);
    entry.gate.cv.notify_all();
    Ok(json!({ "cancelled": true, "runId": run_id }))
}

pub(crate) fn approve_engine_run_inner(
    engine_state: &AgentEngineState,
    run_id: &str,
    call_id: &str,
    decision: ApprovalDecision,
) -> Result<Value, String> {
    let gate = {
        let runs = engine_state.0.lock().map_err(|_| "engine lock poisoned")?;
        let entry = runs
            .get(run_id)
            .ok_or_else(|| format!("Unknown engine run_id: {run_id}"))?;
        Arc::clone(&entry.gate)
    };
    let mut slot = gate.decision.lock().map_err(|_| "approval lock poisoned")?;
    *slot = Some((call_id.to_string(), decision));
    gate.cv.notify_all();
    Ok(json!({ "ok": true, "runId": run_id, "callId": call_id, "decision": decision }))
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
    permission_mode: Option<PermissionMode>,
    system_prompt: Option<String>,
    tool_access: Option<String>,
) -> Result<EngineRunHandle, String> {
    let _g = harness_lock.0.lock().map_err(|_| "harness lock poisoned")?;
    start_engine_run_inner(
        engine_state.inner(),
        store_state.inner(),
        workspace_id,
        provider,
        model,
        repo_cwd,
        prompt,
        session_id,
        secret_name,
        max_turns,
        permission_mode,
        system_prompt,
        tool_access,
    )
}

#[tauri::command]
pub fn engine_run_approve(
    engine_state: State<'_, AgentEngineState>,
    run_id: String,
    call_id: String,
    decision: ApprovalDecision,
) -> Result<Value, String> {
    approve_engine_run_inner(engine_state.inner(), &run_id, &call_id, decision)
}

#[tauri::command]
pub fn engine_run_poll(
    engine_state: State<'_, AgentEngineState>,
    run_id: String,
) -> Result<EngineRunSnapshot, String> {
    poll_engine_run_inner(engine_state.inner(), &run_id)
}

#[tauri::command]
pub fn engine_run_cancel(
    engine_state: State<'_, AgentEngineState>,
    run_id: String,
) -> Result<Value, String> {
    cancel_engine_run_inner(engine_state.inner(), &run_id)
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

    #[test]
    fn dynamic_mcp_mounting_and_lsp_tool_are_registered_and_reversible() {
        use crate::extensions::{dynamic_mcp_tool_name, parse_dynamic_mcp_tool_name};

        let fname = dynamic_mcp_tool_name("github-mcp", "list_issues");
        assert_eq!(fname, "mcp__github-mcp__list_issues");
        assert_eq!(
            parse_dynamic_mcp_tool_name(&fname),
            Some(("github-mcp".into(), "list_issues".into()))
        );
        assert!(parse_dynamic_mcp_tool_name("mcp__../bad__ping").is_none());

        let mounted = vec![MountedMcpTool {
            fn_name: fname.clone(),
            server_id: "github-mcp".into(),
            tool_name: "list_issues".into(),
            description: "List GitHub issues".into(),
        }];
        let base_tools = tool_definitions_openai();
        let with_mcp = tool_definitions_openai_with_mcp(&mounted);
        assert_eq!(base_tools.as_array().unwrap().len(), 19);
        assert_eq!(with_mcp.as_array().unwrap().len(), 20);
        for required in ["edit_file", "create_dir", "delete_file", "move_file", "lsp_diagnostics", "web_search", "web_fetch"] {
            assert!(
                base_tools
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|t| t["function"]["name"] == required),
                "missing tool {required}"
            );
        }

        // After teardown (empty slice), dynamic MCP tool is no longer callable.
        let repo = temp_repo("mcp-teardown");
        let after_drop = execute_tool_with_mcp(
            &repo,
            "company",
            None,
            &[],
            &ToolCall { id: "d1".into(), name: fname, args: json!({}) },
        );
        assert!(!after_drop.ok);
        assert!(after_drop.output.contains("Unknown tool"));
        let _ = fs::remove_dir_all(&repo);
    }

    #[test]
    fn file_tools_create_edit_move_delete_and_block_git_internals() {
        let repo = temp_repo("fileops");
        assert!(execute_tool(&repo, "company", None, &ToolCall { id: "d1".into(), name: "create_dir".into(), args: json!({ "path": "src/sub" }) }).ok);
        assert!(execute_tool(&repo, "company", None, &ToolCall { id: "w1".into(), name: "write_file".into(), args: json!({ "path": "src/sub/a.txt", "content": "hello world" }) }).ok);
        let edit_ok = execute_tool(&repo, "company", None, &ToolCall { id: "e1".into(), name: "edit_file".into(), args: json!({ "path": "src/sub/a.txt", "target": "world", "replacement": "kova" }) });
        assert!(edit_ok.ok && edit_ok.output.contains("1 occurrence"));
        assert!(execute_tool(&repo, "company", None, &ToolCall { id: "m1".into(), name: "move_file".into(), args: json!({ "from": "src/sub/a.txt", "to": "src/b.txt" }) }).ok);
        let rd = execute_tool(&repo, "company", None, &ToolCall { id: "r1".into(), name: "read_file".into(), args: json!({ "path": "src/b.txt" }) });
        assert!(rd.ok && rd.output.contains("hello kova"));
        assert!(!execute_tool(&repo, "company", None, &ToolCall { id: "g1".into(), name: "delete_file".into(), args: json!({ "path": ".git/config" }) }).ok);
        assert!(execute_tool(&repo, "company", None, &ToolCall { id: "del".into(), name: "delete_file".into(), args: json!({ "path": "src/b.txt" }) }).ok);
        assert!(!repo.join("src/b.txt").exists());
        let _ = fs::remove_dir_all(&repo);
    }

    #[test]
    fn sse_streaming_assembles_openai_and_anthropic_tool_deltas_live() {
        let oai_sse = concat!(
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"tc_1\",\"function\":{\"name\":\"read_\",\"arguments\":\"{\\\"path\\\":\\\"a\"}}]}}]}\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"file\",\"arguments\":\".rs\\\"}\"}}]}}]}\n",
            "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":18,\"completion_tokens\":9}}\n",
            "data: [DONE]\n",
        );
        let mut live_chunks = Vec::new();
        let oai = parse_sse_turn_response(ApiProtocol::OpenAiCompat, oai_sse, |s| {
            live_chunks.push(s.to_string());
        })
        .unwrap();
        assert_eq!(live_chunks, vec!["Hel", "Hello"]);
        assert_eq!(oai.text, "Hello");
        assert_eq!(oai.tool_calls.len(), 1);
        assert_eq!(oai.tool_calls[0].name, "read_file");
        assert_eq!(oai.tool_calls[0].args["path"], "a.rs");
        assert_eq!((oai.input_tokens, oai.output_tokens), (18, 9));

        let anth_sse = concat!(
            "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":11,\"output_tokens\":0}}}\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Checking \"}}\n",
            "data: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"tool_use\",\"id\":\"tu_1\",\"name\":\"lsp_diagnostics\"}}\n",
            "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"lang\\\":\\\"rust\\\"}\"}}\n",
            "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":6}}\n",
            "data: {\"type\":\"message_stop\"}\n",
        );
        let anth = parse_sse_turn_response(ApiProtocol::Anthropic, anth_sse, |_| {}).unwrap();
        assert_eq!(anth.text, "Checking ");
        assert_eq!(anth.tool_calls.len(), 1);
        assert_eq!(anth.tool_calls[0].name, "lsp_diagnostics");
        assert_eq!(anth.tool_calls[0].args["lang"], "rust");
        assert_eq!((anth.input_tokens, anth.output_tokens), (11, 6));
    }

    #[test]
    fn completed_tool_run_records_auto_learning_memory_and_chained_event() {
        let repo = temp_repo("autolearn");
        let store = AgentStoreState::open_in_memory().unwrap();
        let sid = {
            let conn = store.0.lock().unwrap();
            create_session(&conn, "company", "Fix typo", &repo.to_string_lossy(), "openai", "gpt-4.1")
                .unwrap()
                .id
        };
        let cancelled = AtomicBool::new(false);
        let mut step = 0usize;
        let snap = run_agent_loop_with_mcp(
            ApiProtocol::OpenAiCompat,
            &repo,
            "company",
            &sid,
            Some(&store),
            &[],
            "Write note.txt",
            4,
            &cancelled,
            false,
            PermissionMode::Bypass,
            |_, _| ApprovalDecision::Approve,
            |_| {
                step += 1;
                if step == 1 {
                    Ok(TurnResponse {
                        text: String::new(),
                        tool_calls: vec![ToolCall {
                            id: "w1".into(),
                            name: "write_file".into(),
                            args: json!({ "path": "note.txt", "content": "done" }),
                        }],
                        input_tokens: 5,
                        output_tokens: 5,
                    })
                } else {
                    Ok(TurnResponse {
                        text: "Wrote note.txt cleanly.".into(),
                        tool_calls: Vec::new(),
                        input_tokens: 6,
                        output_tokens: 4,
                    })
                }
            },
            |_, _, _, _, _| {},
        )
        .unwrap();

        assert_eq!(snap.status, EngineRunStatus::Completed);
        let conn = store.0.lock().unwrap();
        let mems = search_memories(&conn, "company", "note", 5).unwrap();
        assert_eq!(mems.len(), 1);
        assert_eq!(mems[0].scope_tag, "auto-run");
        let events = crate::agent_store::list_events(&conn, &sid).unwrap();
        assert!(events.iter().any(|e| e.event_type == "auto_learning_recorded"));
        assert!(verify_session_chain(&conn, &sid).unwrap().ok);
        drop(conn);
        let _ = fs::remove_dir_all(&repo);
    }

    #[test]
    fn permission_modes_gate_manual_ask_accept_edits_and_bypass() {
        assert!(!requires_approval(PermissionMode::Manual, "read_file"));
        assert!(requires_approval(PermissionMode::Manual, "write_file"));
        assert!(requires_approval(PermissionMode::Ask, "edit_file"));
        assert!(requires_approval(PermissionMode::Ask, "run_command"));
        assert!(!requires_approval(PermissionMode::AcceptEdits, "write_file"));
        assert!(!requires_approval(PermissionMode::AcceptEdits, "edit_file"));
        assert!(requires_approval(PermissionMode::AcceptEdits, "delete_file"));
        assert!(requires_approval(PermissionMode::AcceptEdits, "run_command"));
        assert!(!requires_approval(PermissionMode::Bypass, "delete_file"));
        assert!(!requires_approval(PermissionMode::Bypass, "run_command"));

        let repo = temp_repo("perm-deny");
        let cancelled = AtomicBool::new(false);
        let mut step = 0usize;
        let snap = run_agent_loop_with_mcp(
            ApiProtocol::OpenAiCompat,
            &repo,
            "company",
            "s-perm",
            None,
            &[],
            "Write blocked.txt",
            4,
            &cancelled,
            false,
            PermissionMode::Ask,
            |_, _| ApprovalDecision::Deny,
            |_| {
                step += 1;
                if step == 1 {
                    Ok(TurnResponse {
                        text: String::new(),
                        tool_calls: vec![ToolCall {
                            id: "p1".into(),
                            name: "write_file".into(),
                            args: json!({ "path": "blocked.txt", "content": "nope" }),
                        }],
                        input_tokens: 1,
                        output_tokens: 1,
                    })
                } else {
                    Ok(TurnResponse {
                        text: "Stopped after denial.".into(),
                        tool_calls: Vec::new(),
                        input_tokens: 1,
                        output_tokens: 1,
                    })
                }
            },
            |_, _, _, _, _| {},
        )
        .unwrap();
        assert!(!repo.join("blocked.txt").exists());
        assert!(!snap.tool_calls[0].ok);
        assert!(snap.tool_calls[0].output.contains("denied"));
        let _ = fs::remove_dir_all(&repo);
    }

    #[test]
    fn edit_file_refuses_oversized_and_git_guard_blocks_normalized_variants() {
        let repo = std::env::temp_dir().join(format!("kova-engine-sec-{}", std::process::id()));
        let _ = fs::remove_dir_all(&repo);
        fs::create_dir_all(repo.join(".git")).unwrap();
        let big = repo.join("big.txt");
        let original = "hello\n".repeat(50_000); // ~300 KB > 256 KB limit
        fs::write(&big, &original).unwrap();
        fs::write(repo.join(".git/config"), "[core]\n").unwrap();

        let err = execute_tool(
            &repo,
            "company",
            None,
            &ToolCall {
                id: "t1".into(),
                name: "edit_file".into(),
                args: json!({ "path": "big.txt", "target": "hello", "replacement": "world" }),
            },
        );
        assert!(!err.ok);
        assert!(err.output.contains("truncat"));
        assert_eq!(fs::read_to_string(&big).unwrap().len(), original.len());

        for bad in [".git/config", "./.git/config", " .git/config", "sub/../.git/config"] {
            let del = execute_tool(
                &repo,
                "company",
                None,
                &ToolCall {
                    id: "t2".into(),
                    name: "delete_file".into(),
                    args: json!({ "path": bad }),
                },
            );
            assert!(!del.ok, "expected delete_file to block {bad}");
            assert!(repo.join(".git/config").exists());
        }
        assert!(has_git_internal_component("./.git/config"));
        assert!(has_git_internal_component(" .git/config"));
        assert!(friendly_http_error(22, "curl: (22) The requested URL returned error: 429").contains("Rate limit"));
        assert!(friendly_http_error(22, "curl: (22) The requested URL returned error: 401").contains("Secret vault"));
        assert!(friendly_http_error(28, "").contains("timed out"));
        let _ = fs::remove_dir_all(&repo);
    }

    #[test]
    fn tool_tier_routes_chat_lean_and_full_with_lean_schema_budget() {
        assert_eq!(select_tool_tier("hi", Some("auto")), ToolTier::None);
        assert_eq!(select_tool_tier("write me a poem", Some("auto")), ToolTier::None);
        assert_eq!(select_tool_tier("can you code?", Some("auto")), ToolTier::None);
        assert_eq!(select_tool_tier("fix the bug in src/main.rs", Some("auto")), ToolTier::Lean);
        assert_eq!(select_tool_tier("check git diff and run search", Some("auto")), ToolTier::Full);
        assert_eq!(select_tool_tier("pull the latest OpenCode changelog", Some("auto")), ToolTier::Full);
        assert_eq!(select_tool_tier("hi", Some("always")), ToolTier::Full);
        assert_eq!(select_tool_tier("@git status", Some("auto")), ToolTier::Full);
        assert_eq!(select_tool_tier("@browser summarize", Some("auto")), ToolTier::Full);
        assert_eq!(select_tool_tier("@web rust news", Some("auto")), ToolTier::Full);
        assert_eq!(select_tool_tier("@mcp:github list PRs", Some("auto")), ToolTier::Full);
        assert_eq!(select_tool_tier("@docs check README", Some("auto")), ToolTier::Full);

        let none_tools = filter_tools_for_tier(tool_definitions_openai(), ToolTier::None);
        let lean_tools = filter_tools_for_tier(tool_definitions_openai(), ToolTier::Lean);
        let full_tools = filter_tools_for_tier(tool_definitions_openai(), ToolTier::Full);
        assert_eq!(none_tools.as_array().unwrap().len(), 0);
        assert_eq!(lean_tools.as_array().unwrap().len(), 4);
        assert_eq!(full_tools.as_array().unwrap().len(), 19);
        let lean_est_tokens = lean_tools.to_string().len() / 4;
        assert!(lean_est_tokens < 400, "expected lean tools under 400 tokens, got {lean_est_tokens}");

        assert!(validate_public_web_url("https://oqviangroup.com/").is_ok());
        assert!(validate_public_web_url("http://127.0.0.1:5173").is_err());
        assert!(validate_public_web_url("http://169.254.169.254/latest").is_err());
        assert!(validate_public_web_url("file:///etc/passwd").is_err());
        assert!(is_read_only_tool("web_search"));
        assert!(is_read_only_tool("web_fetch"));
        assert_eq!(html_to_readable_text("<html><script>bad()</script><h1>Hello</h1><p>World &amp; KOVA</p></html>").split_whitespace().collect::<Vec<_>>().join(" "), "Hello World & KOVA");
        let parsed = parse_ddg_results("<a href=\"//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs\" class=\"result__a\">Docs Page</a>", 4);
        assert_eq!(parsed, vec![("Docs Page".to_string(), "https://example.com/docs".to_string())]);
    }

    #[test]
    fn circuit_breaker_skips_config_and_auth_errors() {
        assert!(!should_trip_circuit_breaker("Missing Vault API key 'opencode_api_key' for 'opencode-zen'."));
        assert!(!should_trip_circuit_breaker("Request rejected by provider (HTTP 400). Check the model ID."));
        assert!(!should_trip_circuit_breaker("Authentication failed (HTTP 401). Check your API key."));
        assert!(!should_trip_circuit_breaker("Authentication failed (HTTP 403). Check your API key."));
        assert!(!should_trip_circuit_breaker("Model or endpoint not found (HTTP 404)."));
        assert!(!should_trip_circuit_breaker("Agent loop reached max turns (12) without final response"));
        assert!(friendly_web_error(22, "curl: (22) The requested URL returned error: 404").contains("Page not found"));
        assert!(!friendly_web_error(22, "curl: (22) The requested URL returned error: 404").contains("model"));
        assert!(should_trip_circuit_breaker("Rate limit reached (HTTP 429)."));
        assert!(should_trip_circuit_breaker("Provider is temporarily unavailable (HTTP 503)."));
        assert!(should_trip_circuit_breaker("Model turn timed out after 120s"));
        assert!(is_local_endpoint("http://127.0.0.1:11434/v1"));
        assert!(is_local_endpoint("http://localhost:1234/v1"));
        assert!(!is_local_endpoint("https://opencode.ai/zen/v1"));
    }
}
