//! Scoped Session State & Tool Lifecycle Hook Pipeline (inspired by Google ADK).
//!
//! Enforces explicit state scopes (`session:`, `user:`, `app:`) so ephemeral
//! scratch keys never leak into workspace/global state, and provides a clean
//! `before_tool` / `after_tool` / `on_error` hook pipeline for redaction,
//! payload bounds, and structured audit telemetry.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

const MAX_KEY_LEN: usize = 96;
const MAX_STATE_KEYS: usize = 256;
const MAX_AUDIT_TEXT: usize = 512;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StateScope {
    Session,
    User,
    App,
}

impl StateScope {
    pub fn parse_key(raw: &str) -> Result<(Self, &str), String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.len() > MAX_KEY_LEN {
            return Err("state key must be 1..=96 chars".to_string());
        }
        let (scope, name) = if let Some(rest) = trimmed.strip_prefix("session:") {
            (StateScope::Session, rest)
        } else if let Some(rest) = trimmed.strip_prefix("user:") {
            (StateScope::User, rest)
        } else if let Some(rest) = trimmed.strip_prefix("app:") {
            (StateScope::App, rest)
        } else {
            return Err(
                "state key must start with scope prefix 'session:', 'user:', or 'app:'".to_string(),
            );
        };
        if name.is_empty()
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
        {
            return Err(format!("invalid scoped state key name: {name}"));
        }
        Ok((scope, name))
    }
}

#[derive(Default, Debug)]
pub struct ScopedStateStore {
    session: BTreeMap<String, Value>,
    user: BTreeMap<String, Value>,
    app: BTreeMap<String, Value>,
}

impl ScopedStateStore {
    pub fn set(&mut self, scoped_key: &str, value: Value) -> Result<(), String> {
        let (scope, name) = StateScope::parse_key(scoped_key)?;
        let bucket = match scope {
            StateScope::Session => &mut self.session,
            StateScope::User => &mut self.user,
            StateScope::App => &mut self.app,
        };
        if !bucket.contains_key(name) && bucket.len() >= MAX_STATE_KEYS {
            return Err(format!("scope key limit ({MAX_STATE_KEYS}) reached"));
        }
        bucket.insert(name.to_string(), value);
        Ok(())
    }

    pub fn get(&self, scoped_key: &str) -> Result<Option<&Value>, String> {
        let (scope, name) = StateScope::parse_key(scoped_key)?;
        let bucket = match scope {
            StateScope::Session => &self.session,
            StateScope::User => &self.user,
            StateScope::App => &self.app,
        };
        Ok(bucket.get(name))
    }

    /// Clears ONLY ephemeral `session:` keys while preserving `user:` and `app:`.
    pub fn clear_session(&mut self) -> usize {
        let count = self.session.len();
        self.session.clear();
        count
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ToolHookEvent {
    pub phase: &'static str,
    pub tool: String,
    pub agent_id: String,
    pub summary: String,
    pub duration_ms: Option<u64>,
    pub ok: bool,
}

fn redact_and_bound(text: &str) -> String {
    let redacted = if text.contains("sk-")
        || text.contains("ghp_")
        || text.contains("Bearer ")
        || text.to_ascii_lowercase().contains("password=")
    {
        "[REDACTED]".to_string()
    } else {
        text.to_string()
    };
    redacted.chars().take(MAX_AUDIT_TEXT).collect()
}

pub fn before_tool_hook(tool: &str, agent_id: &str, args_summary: &str) -> Result<ToolHookEvent, String> {
    if tool.trim().is_empty() || agent_id.trim().is_empty() {
        return Err("tool and agent_id are required".to_string());
    }
    Ok(ToolHookEvent {
        phase: "before_tool",
        tool: tool.trim().to_string(),
        agent_id: agent_id.trim().to_string(),
        summary: redact_and_bound(args_summary),
        duration_ms: None,
        ok: true,
    })
}

pub fn after_tool_hook(
    tool: &str,
    agent_id: &str,
    result_summary: &str,
    duration_ms: u64,
) -> ToolHookEvent {
    ToolHookEvent {
        phase: "after_tool",
        tool: tool.trim().to_string(),
        agent_id: agent_id.trim().to_string(),
        summary: redact_and_bound(result_summary),
        duration_ms: Some(duration_ms),
        ok: true,
    }
}

pub fn on_error_hook(
    tool: &str,
    agent_id: &str,
    error_message: &str,
    duration_ms: u64,
) -> ToolHookEvent {
    ToolHookEvent {
        phase: "on_error",
        tool: tool.trim().to_string(),
        agent_id: agent_id.trim().to_string(),
        summary: redact_and_bound(error_message),
        duration_ms: Some(duration_ms),
        ok: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn scoped_state_isolates_and_clears_session_only() {
        let mut store = ScopedStateStore::default();
        store.set("session:tmp_file", json!("a.rs")).expect("set session");
        store.set("user:theme", json!("dark")).expect("set user");
        store.set("app:version", json!("0.8.14")).expect("set app");

        assert!(store.set("unscoped", json!(1)).is_err());
        assert!(store.set("session:bad/key", json!(1)).is_err());

        let dropped = store.clear_session();
        assert_eq!(dropped, 1);
        assert_eq!(store.get("session:tmp_file").unwrap(), None);
        assert_eq!(store.get("user:theme").unwrap(), Some(&json!("dark")));
        assert_eq!(store.get("app:version").unwrap(), Some(&json!("0.8.14")));
    }

    #[test]
    fn lifecycle_hooks_redact_secrets_and_bound_output() {
        let b = before_tool_hook("relay_send", "kova-worker", "token=sk-123456").expect("before");
        assert_eq!(b.phase, "before_tool");
        assert_eq!(b.summary, "[REDACTED]");

        let a = after_tool_hook("ox_outline", "kova-worker", &"x".repeat(900), 12);
        assert_eq!(a.summary.chars().count(), MAX_AUDIT_TEXT);
        assert_eq!(a.duration_ms, Some(12));
        assert!(a.ok);

        let e = on_error_hook("relay_start", "kova-worker", "Bearer secret-abc", 5);
        assert_eq!(e.phase, "on_error");
        assert_eq!(e.summary, "[REDACTED]");
        assert!(!e.ok);
    }
}
