//! Standalone `ox-ctx` MCP stdio server binary.
//!
//! Exposes KOVA AGENT's token-saving Rust context engine (`ox_repo_map`,
//! `ox_trim_output`, `ox_read_slice`, `ox_symbol_search`) to any MCP client
//! (Claude Code, Codex, Gemini CLI, Cursor, OpenCode) over newline-delimited
//! JSON-RPC 2.0 on stdin/stdout. Zero extra dependencies.

use kova_agent_lib::context::{
    ox_cache_clear, ox_discover_context, ox_expand_refs, ox_outline, ox_read_slice,
    ox_related_files, ox_repo_map, ox_symbol_search, ox_syntax_check, ox_trim_output,
};
use kova_agent_lib::governor::{add_reflection_internal, search_reflections_internal};
use kova_agent_lib::harness::check_lease_conflicts;
use kova_agent_lib::router::{route_task_internal, RouteRequest};
use kova_agent_lib::skills_auto::suggest_skills_internal;
use kova_agent_lib::util::{hive_root, read_json_capped, require_json_object};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

fn tools_schema() -> Value {
    json!([
        {
            "name": "ox_repo_map",
            "description": "Returns a deterministic, byte-stable repo map (sorted files + top-level symbols) ideal for prompt caching and low token usage.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "repoCwd": { "type": "string", "description": "Optional repository root path." },
                    "maxBytes": { "type": "integer", "description": "Optional byte cap (512..65536, default 12288)." }
                }
            }
        },
        {
            "name": "ox_trim_output",
            "description": "Strips ANSI codes, collapses duplicate lines, and prioritizes diagnostics from noisy logs/builds to save context tokens.",
            "inputSchema": {
                "type": "object",
                "required": ["raw"],
                "properties": {
                    "raw": { "type": "string", "description": "Raw command/build output to compress." },
                    "maxLines": { "type": "integer", "description": "Optional target line count (10..400, default 60)." }
                }
            }
        },
        {
            "name": "ox_read_slice",
            "description": "Reads a safe, line-numbered slice of a file strictly inside repoCwd (blocks .. traversal and symlink escapes).",
            "inputSchema": {
                "type": "object",
                "required": ["path", "startLine", "endLine"],
                "properties": {
                    "path": { "type": "string" },
                    "startLine": { "type": "integer" },
                    "endLine": { "type": "integer" },
                    "repoCwd": { "type": "string" }
                }
            }
        },
        {
            "name": "ox_symbol_search",
            "description": "Bounded symbol search returning up to 30 compact { file, line, signature } matches.",
            "inputSchema": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": { "type": "string" },
                    "repoCwd": { "type": "string" }
                }
            }
        },
        {
            "name": "ox_lease_check",
            "description": "Checks active KOVA AGENT file-ownership leases before editing paths to avoid multi-agent collisions.",
            "inputSchema": {
                "type": "object",
                "required": ["patterns"],
                "properties": {
                    "patterns": { "type": "array", "items": { "type": "string" } }
                }
            }
        },
        {
            "name": "ox_budget_status",
            "description": "Reads the current agent turn/time/cost budget from KOVA AGENT's hive budgets.json.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "ox_reflect",
            "description": "Stores a compact Harness² experience lesson in KOVA AGENT's reflections.json so future agent runs learn from this outcome.",
            "inputSchema": {
                "type": "object",
                "required": ["taskId", "agentId", "lesson"],
                "properties": {
                    "taskId": { "type": "string" },
                    "agentId": { "type": "string" },
                    "domain": { "type": "string" },
                    "outcome": { "type": "string" },
                    "lesson": { "type": "string" }
                }
            }
        },
        {
            "name": "ox_reflections",
            "description": "Searches compact Harness² experience lessons stored from prior agent runs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "domain": { "type": "string" },
                    "limit": { "type": "integer" }
                }
            }
        },
        {
            "name": "ox_related_files",
            "description": "Computes direct imports, reverse callers (importedBy), and transitive neighbor files for a source file inside repoCwd so agents inspect the real blast radius.",
            "inputSchema": {
                "type": "object",
                "required": ["path"],
                "properties": {
                    "path": { "type": "string" },
                    "repoCwd": { "type": "string" },
                    "maxDepth": { "type": "integer", "description": "BFS depth 1..3 (default 2)." }
                }
            }
        },
        {
            "name": "ox_route_task",
            "description": "Uses KOVA AGENT's Layer 2 Smart Model Router to select the cheapest healthy model tier (fast/balanced/frontier) and fallback chain for a task, skipping open circuit breakers.",
            "inputSchema": {
                "type": "object",
                "required": ["prompt"],
                "properties": {
                    "prompt": { "type": "string" },
                    "fileCount": { "type": "integer" },
                    "estimatedTokens": { "type": "integer" },
                    "previousFailures": { "type": "integer" },
                    "excludeProviders": { "type": "array", "items": { "type": "string" } }
                }
            }
        },
        {
            "name": "ox_outline",
            "description": "Returns a compact, line-numbered structural outline (signatures & headings only, function bodies collapsed) to cut read tokens ~60-85%.",
            "inputSchema": {
                "type": "object",
                "required": ["path"],
                "properties": {
                    "path": { "type": "string" },
                    "repoCwd": { "type": "string" }
                }
            }
        },
        {
            "name": "ox_syntax_check",
            "description": "Fast ACI pre-write syntax gate (JSON parse + balanced delimiter/quote check for Rust/TS/JS/Python) returning line-numbered issues before editing.",
            "inputSchema": {
                "type": "object",
                "required": ["content", "extension"],
                "properties": {
                    "content": { "type": "string" },
                    "extension": { "type": "string" }
                }
            }
        },
        {
            "name": "ox_discover_context",
            "description": "Auto-discovers AGENTS.md, CLAUDE.md, GEMINI.md, .hermes.md, .cursorrules, SOUL.md, and OPENCODE_HANDOFF.md strictly inside repoCwd.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "repoCwd": { "type": "string" }
                }
            }
        },
        {
            "name": "ox_expand_refs",
            "description": "Safely expands inline @path/to/file and @diff references in a prompt (blocks traversal and symlink escapes).",
            "inputSchema": {
                "type": "object",
                "required": ["text"],
                "properties": {
                    "text": { "type": "string" },
                    "repoCwd": { "type": "string" }
                }
            }
        },
        {
            "name": "ox_suggest_skills",
            "description": "Scans winning Harness² reflections and drafts reusable agentskills.io-compatible SKILL.md playbooks.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "minWins": { "type": "integer" },
                    "domain": { "type": "string", "description": "Optional task domain filter" }
                }
            }
        },
        {
            "name": "ox_tool_groups",
            "description": "Lists ox-ctx tool groups (context, harness, router, memory) and schema byte sizes so clients can load only relevant subsets via OX_CTX_GROUPS.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "group": { "type": "string" }
                }
            }
        }
    ])
}

fn tool_group(name: &str) -> &'static str {
    match name {
        "ox_repo_map" | "ox_trim_output" | "ox_read_slice" | "ox_symbol_search"
        | "ox_related_files" | "ox_outline" | "ox_syntax_check" | "ox_discover_context"
        | "ox_expand_refs" => "context",
        "ox_lease_check" | "ox_budget_status" => "harness",
        "ox_route_task" => "router",
        "ox_reflect" | "ox_reflections" | "ox_suggest_skills" => "memory",
        _ => "meta",
    }
}

/// Filters `tools_schema()` when `OX_CTX_GROUPS` (comma-separated, e.g. `context,router`)
/// is set, cutting unused MCP schema token overhead per turn.
fn active_tools_schema() -> Value {
    let all = tools_schema();
    let Ok(env_groups) = std::env::var("OX_CTX_GROUPS") else {
        return all;
    };
    let wanted: std::collections::HashSet<String> = env_groups
        .split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if wanted.is_empty() {
        return all;
    }
    let filtered: Vec<Value> = all
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|tool| {
            let name = tool.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let g = tool_group(name);
            g == "meta" || wanted.contains(g)
        })
        .collect();
    Value::Array(filtered)
}

fn call_tool(name: &str, args: &Value) -> Result<Value, String> {
    match name {
        "ox_repo_map" => {
            let repo_cwd = args.get("repoCwd").and_then(|v| v.as_str()).map(String::from);
            let max_bytes = args.get("maxBytes").and_then(|v| v.as_u64()).map(|n| n as usize);
            let res = ox_repo_map(repo_cwd, max_bytes)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ox_trim_output" => {
            let raw = args
                .get("raw")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing required 'raw' string".to_string())?;
            let max_lines = args.get("maxLines").and_then(|v| v.as_u64()).map(|n| n as usize);
            let res = ox_trim_output(raw.to_string(), max_lines);
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ox_read_slice" => {
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing required 'path' string".to_string())?;
            let start = args.get("startLine").and_then(|v| v.as_u64()).unwrap_or(1) as usize;
            let end = args.get("endLine").and_then(|v| v.as_u64()).unwrap_or(start as u64) as usize;
            let repo_cwd = args.get("repoCwd").and_then(|v| v.as_str()).map(String::from);
            let res = ox_read_slice(path.to_string(), start, end, repo_cwd)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ox_symbol_search" => {
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing required 'query' string".to_string())?;
            let repo_cwd = args.get("repoCwd").and_then(|v| v.as_str()).map(String::from);
            let res = ox_symbol_search(query.to_string(), repo_cwd)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ox_lease_check" => {
            let patterns: Vec<String> = args
                .get("patterns")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .ok_or_else(|| "missing required 'patterns' string array".to_string())?;
            let conflicts = check_lease_conflicts(&patterns)?;
            Ok(json!({ "ok": conflicts.is_empty(), "conflicts": conflicts }))
        }
        "ox_budget_status" => {
            const MAX_BUDGET_BYTES: u64 = 2 * 1024 * 1024;
            let path = hive_root()?.join("budgets.json");
            let value = read_json_capped(
                &path,
                MAX_BUDGET_BYTES,
                json!({ "maxTurns": 40, "maxMinutes": 30, "maxCostUsd": 5.0 }),
            )?;
            require_json_object(&value, &path)?;
            Ok(value)
        }
        "ox_reflect" => {
            let task_id = args
                .get("taskId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing required 'taskId'".to_string())?;
            let agent_id = args
                .get("agentId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing required 'agentId'".to_string())?;
            let lesson = args
                .get("lesson")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing required 'lesson'".to_string())?;
            let domain = args.get("domain").and_then(|v| v.as_str()).unwrap_or("general");
            let outcome = args.get("outcome").and_then(|v| v.as_str()).unwrap_or("learned");
            let entry = add_reflection_internal(task_id, agent_id, domain, outcome, lesson)?;
            serde_json::to_value(entry).map_err(|e| e.to_string())
        }
        "ox_reflections" => {
            let query = args.get("query").and_then(|v| v.as_str());
            let domain = args.get("domain").and_then(|v| v.as_str());
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(10) as usize;
            let list = search_reflections_internal(query, domain, limit)?;
            serde_json::to_value(list).map_err(|e| e.to_string())
        }
        "ox_related_files" => {
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing required 'path' string".to_string())?;
            let repo_cwd = args.get("repoCwd").and_then(|v| v.as_str()).map(String::from);
            let max_depth = args.get("maxDepth").and_then(|v| v.as_u64()).map(|n| n as usize);
            let res = ox_related_files(path.to_string(), repo_cwd, max_depth)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ox_route_task" => {
            let prompt = args
                .get("prompt")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing required 'prompt' string".to_string())?;
            let file_count = args.get("fileCount").and_then(|v| v.as_u64()).unwrap_or(1) as usize;
            let estimated_tokens = args
                .get("estimatedTokens")
                .and_then(|v| v.as_u64())
                .unwrap_or(4_000) as usize;
            let previous_failures = args
                .get("previousFailures")
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as u32;
            let exclude_providers: Vec<String> = args
                .get("excludeProviders")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            let decision = route_task_internal(RouteRequest {
                prompt: prompt.to_string(),
                file_count,
                estimated_tokens,
                previous_failures,
                preferred_tier: None,
                exclude_providers,
            })?;
            serde_json::to_value(decision).map_err(|e| e.to_string())
        }
        "ox_outline" => {
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing required 'path' string".to_string())?;
            let repo_cwd = args.get("repoCwd").and_then(|v| v.as_str()).map(String::from);
            let res = ox_outline(path.to_string(), repo_cwd)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ox_syntax_check" => {
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing required 'content' string".to_string())?;
            let extension = args
                .get("extension")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing required 'extension' string".to_string())?;
            let res = ox_syntax_check(content.to_string(), extension.to_string());
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ox_discover_context" => {
            let repo_cwd = args.get("repoCwd").and_then(|v| v.as_str()).map(String::from);
            let res = ox_discover_context(repo_cwd)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ox_expand_refs" => {
            let text = args
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing required 'text' string".to_string())?;
            let repo_cwd = args.get("repoCwd").and_then(|v| v.as_str()).map(String::from);
            let res = ox_expand_refs(text.to_string(), repo_cwd)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ox_suggest_skills" => {
            let min_wins = args.get("minWins").and_then(|v| v.as_u64()).unwrap_or(2) as usize;
            let domain = args.get("domain").and_then(|v| v.as_str());
            let drafts = suggest_skills_internal(min_wins, domain)?;
            serde_json::to_value(drafts).map_err(|e| e.to_string())
        }
        "ox_tool_groups" => {
            let filter = args.get("group").and_then(|v| v.as_str()).map(|s| s.trim().to_ascii_lowercase());
            let mut groups: std::collections::BTreeMap<&'static str, Vec<String>> =
                std::collections::BTreeMap::new();
            for tool in tools_schema().as_array().into_iter().flatten() {
                let name = tool.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let g = tool_group(name);
                if filter.as_deref().is_none_or(|f| f.is_empty() || f == g) {
                    groups.entry(g).or_default().push(name.to_string());
                }
            }
            Ok(json!({ "groups": groups, "envVar": "OX_CTX_GROUPS" }))
        }
        _ => Err(format!("unknown tool: {name}")),
    }
}

fn handle_request(req: &Value) -> Option<Value> {
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    // Notifications carry no `id` and expect no reply.
    let id = req.get("id").cloned()?;

    let result = match method {
        "initialize" => json!({
            "protocolVersion": "2024-11-05",
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "ox-ctx", "version": env!("CARGO_PKG_VERSION") }
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": active_tools_schema() }),
        "tools/call" => {
            let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
            let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match call_tool(name, &args) {
                Ok(val) => json!({
                    "content": [{ "type": "text", "text": serde_json::to_string_pretty(&val).unwrap_or_default() }],
                    "isError": false
                }),
                Err(msg) => json!({
                    "content": [{ "type": "text", "text": msg }],
                    "isError": true
                }),
            }
        }
        _ => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("method not found: {method}") }
            }));
        }
    };

    Some(json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    }))
}

fn print_help() {
    println!(
        "ox-ctx v{} - KOVA AGENT token-saving MCP stdio server\n\n\
         USAGE:\n  \
         ox-ctx                     Run the MCP stdio server\n  \
         ox-ctx --doctor            Report host config status and cache size\n  \
         ox-ctx --install <host>    Install into claude | codex | cursor | gemini | opencode\n  \
         ox-ctx --print-config      Print manual config snippets\n  \
         ox-ctx --clear-cache       Clear the ox-ctx repo/symbol cache\n  \
         ox-ctx --help              Show this help",
        env!("CARGO_PKG_VERSION")
    );
}

fn print_configs(exe_path: &str) {
    let json_snippet = json!({
        "mcpServers": {
            "ox-ctx": {
                "command": exe_path,
                "args": []
            }
        }
    });
    let opencode_snippet = json!({
        "mcp": {
            "ox-ctx": {
                "type": "local",
                "command": [exe_path],
                "enabled": true
            }
        }
    });
    println!("# Claude Code / Cursor / Gemini CLI (merge into mcpServers):");
    println!("{}", serde_json::to_string_pretty(&json_snippet).unwrap_or_default());
    println!("\n# Codex (~/.codex/config.toml):");
    println!("[mcp_servers.ox-ctx]\ncommand = \"{exe_path}\"\nargs = []");
    println!("\n# OpenCode (~/.config/opencode/opencode.json):");
    println!("{}", serde_json::to_string_pretty(&opencode_snippet).unwrap_or_default());
}

fn install_json_host(path: &std::path::Path, exe_path: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
    }
    let mut doc: Value = if path.exists() {
        let raw = std::fs::read_to_string(path).map_err(|e| format!("read failed: {e}"))?;
        let bak = path.with_extension("json.ox-bak");
        let _ = std::fs::write(&bak, &raw);
        serde_json::from_str(&raw).map_err(|e| format!("invalid JSON in {}: {e}", path.display()))?
    } else {
        json!({})
    };
    let obj = doc
        .as_object_mut()
        .ok_or_else(|| format!("{} is not a JSON object", path.display()))?;
    let servers = obj
        .entry("mcpServers".to_string())
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| "mcpServers is not a JSON object".to_string())?;
    servers.insert(
        "ox-ctx".to_string(),
        json!({ "command": exe_path, "args": [] }),
    );
    let out = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    std::fs::write(path, out).map_err(|e| format!("write failed: {e}"))?;
    println!("Installed ox-ctx MCP entry into {}", path.display());
    Ok(())
}

fn opencode_config_path(home: &std::path::Path) -> std::path::PathBuf {
    home.join(".config").join("opencode").join("opencode.json")
}

fn install_opencode_host(path: &std::path::Path, exe_path: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
    }
    let mut doc: Value = if path.exists() {
        let raw = std::fs::read_to_string(path).map_err(|e| format!("read failed: {e}"))?;
        let bak = path.with_extension("json.ox-bak");
        let _ = std::fs::write(&bak, &raw);
        serde_json::from_str(&raw).map_err(|e| format!("invalid JSON in {}: {e}", path.display()))?
    } else {
        json!({})
    };
    let obj = doc
        .as_object_mut()
        .ok_or_else(|| format!("{} is not a JSON object", path.display()))?;
    let servers = obj
        .entry("mcp".to_string())
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| "mcp is not a JSON object".to_string())?;
    servers.insert(
        "ox-ctx".to_string(),
        json!({ "type": "local", "command": [exe_path], "enabled": true }),
    );
    let out = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    std::fs::write(path, out).map_err(|e| format!("write failed: {e}"))?;
    println!("Installed ox-ctx MCP entry into {}", path.display());
    Ok(())
}

fn opencode_has_ox_ctx(raw: &str) -> bool {
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|doc| doc.get("mcp").and_then(|mcp| mcp.get("ox-ctx")).cloned())
        .is_some_and(|entry| entry.is_object())
}

fn install_host(host: &str, exe_path: &str) -> Result<(), String> {
    let home = dirs::home_dir().ok_or_else(|| "unable to locate home dir".to_string())?;
    match host {
        "claude" => install_json_host(&home.join(".claude.json"), exe_path),
        "cursor" => install_json_host(&home.join(".cursor").join("mcp.json"), exe_path),
        "gemini" => install_json_host(&home.join(".gemini").join("settings.json"), exe_path),
        "opencode" => install_opencode_host(&opencode_config_path(&home), exe_path),
        "codex" => {
            let path = home.join(".codex").join("config.toml");
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
            }
            let existing = if path.exists() {
                let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
                if raw.contains("[mcp_servers.ox-ctx]") {
                    println!("ox-ctx already configured in {}", path.display());
                    return Ok(());
                }
                let _ = std::fs::write(path.with_extension("toml.ox-bak"), &raw);
                raw
            } else {
                String::new()
            };
            let block = format!("{existing}\n[mcp_servers.ox-ctx]\ncommand = \"{exe_path}\"\nargs = []\n");
            std::fs::write(&path, block).map_err(|e| e.to_string())?;
            println!("Installed ox-ctx MCP entry into {}", path.display());
            Ok(())
        }
        _ => Err("supported hosts: claude | codex | cursor | gemini | opencode".to_string()),
    }
}

fn host_status(path: &std::path::Path, configured: impl FnOnce(&str) -> bool) -> &'static str {
    match std::fs::read_to_string(path) {
        Ok(raw) if configured(&raw) => "installed",
        Ok(_) => "present (ox-ctx not configured)",
        Err(_) => "not found",
    }
}

fn run_doctor() {
    let Some(home) = dirs::home_dir() else {
        println!("ERROR: unable to locate home directory");
        return;
    };
    println!("ox-ctx v{} doctor", env!("CARGO_PKG_VERSION"));
    let hosts = [
        ("claude", home.join(".claude.json"), "ox-ctx"),
        ("cursor", home.join(".cursor").join("mcp.json"), "ox-ctx"),
        ("gemini", home.join(".gemini").join("settings.json"), "ox-ctx"),
        ("codex", home.join(".codex").join("config.toml"), "mcp_servers.ox-ctx"),
    ];
    for (name, path, needle) in hosts {
        let status = host_status(&path, |raw| raw.contains(needle));
        println!("  host {name:<8}: {status} ({})", path.display());
    }
    let opencode_path = opencode_config_path(&home);
    let opencode_status = host_status(&opencode_path, opencode_has_ox_ctx);
    println!("  host {:<8}: {opencode_status} ({})", "opencode", opencode_path.display());
    if let Some(cache) = dirs::cache_dir().map(|c| c.join("kova-agent").join("ox-ctx")) {
        let (count, bytes) = std::fs::read_dir(&cache)
            .ok()
            .into_iter()
            .flatten()
            .filter_map(|e| e.ok())
            .fold((0usize, 0u64), |(c, b), e| {
                let sz = e.metadata().map(|m| m.len()).unwrap_or(0);
                (c + 1, b + sz)
            });
        println!("  cache       : {count} file(s), {bytes} bytes ({})", cache.display());
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let exe_path = std::env::current_exe()
        .ok()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "ox-ctx".to_string());

    if args.len() >= 2 && matches!(args[1].as_str(), "--help" | "-h") {
        print_help();
        return;
    }
    if args.len() >= 2 && args[1] == "--doctor" {
        run_doctor();
        return;
    }
    if args.len() >= 2 && args[1] == "--clear-cache" {
        match ox_cache_clear() {
            Ok(stats) => println!(
                "Cleared {} cache file(s) ({} bytes) from {}",
                stats.files, stats.bytes, stats.cache_dir
            ),
            Err(e) => {
                eprintln!("ox-ctx clear-cache error: {e}");
                std::process::exit(1);
            }
        }
        return;
    }
    if args.len() >= 2 && args[1] == "--print-config" {
        print_configs(&exe_path);
        return;
    }
    if args.len() >= 3 && args[1] == "--install" {
        if let Err(e) = install_host(&args[2], &exe_path) {
            eprintln!("ox-ctx install error: {e}");
            std::process::exit(1);
        }
        return;
    }

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());

    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                let err = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("parse error: {e}") }
                });
                let _ = writeln!(out, "{err}");
                let _ = out.flush();
                continue;
            }
        };
        if let Some(resp) = handle_request(&req) {
            let _ = writeln!(out, "{resp}");
            let _ = out.flush();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_config(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ox-ctx-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("opencode.json")
    }

    #[test]
    fn opencode_install_registers_local_mcp_and_preserves_existing_config() {
        let path = temp_config("install");
        std::fs::write(
            &path,
            r#"{"theme":"kova","mcp":{"existing":{"type":"local","command":["existing"],"enabled":true}}}"#,
        )
        .unwrap();

        install_opencode_host(&path, "/opt/ox-ctx").unwrap();

        let raw = std::fs::read_to_string(&path).unwrap();
        let doc: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(doc["theme"], "kova");
        assert!(doc["mcp"]["existing"].is_object());
        assert_eq!(
            doc["mcp"]["ox-ctx"],
            json!({"type": "local", "command": ["/opt/ox-ctx"], "enabled": true})
        );
        assert!(opencode_has_ox_ctx(&raw));
        let backup = std::fs::read_to_string(path.with_extension("json.ox-bak")).unwrap();
        assert!(backup.contains("existing"));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn opencode_detection_handles_missing_and_malformed_entries() {
        assert!(!opencode_has_ox_ctx("{}"));
        assert!(!opencode_has_ox_ctx("not json"));
        assert!(!opencode_has_ox_ctx(r#"{"mcp":{"other":{"type":"local"}}}"#));
        assert!(!opencode_has_ox_ctx(r#"{"mcp":{"ox-ctx":"wrong"}}"#));
        assert!(opencode_has_ox_ctx(
            r#"{"mcp":{"ox-ctx":{"type":"local","command":["/opt/ox-ctx"]}}}"#
        ));
    }

    #[test]
    fn doctor_reports_opencode_config_status() {
        let path = temp_config("doctor");
        let missing = host_status(&path, opencode_has_ox_ctx);
        assert_eq!(missing, "not found");
        std::fs::write(&path, r#"{"mcp":{}}"#).unwrap();
        let present = host_status(&path, opencode_has_ox_ctx);
        assert_eq!(present, "present (ox-ctx not configured)");
        std::fs::write(&path, r#"{"mcp":{"ox-ctx":{"type":"local","command":["/opt/ox-ctx"]}}}"#).unwrap();
        let installed = host_status(&path, opencode_has_ox_ctx);
        assert_eq!(installed, "installed");
        let home = path.parent().unwrap().join("home");
        assert_eq!(
            opencode_config_path(&home),
            home.join(".config").join("opencode").join("opencode.json")
        );
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
