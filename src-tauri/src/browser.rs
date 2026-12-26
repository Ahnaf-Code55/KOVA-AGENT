//! Sandboxed native child-webview browser for KOVA WORK's right workbench.
//! Keeps the main app window's CSP (`frame-src 'none'`) 100% intact while
//! rendering real http/https sites without X-Frame-Options blocking.

use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

const BROWSER_LABEL: &str = "kova-browser";
pub const BROWSER_OPEN_EVENT: &str = "kova:browser-open";

static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
static LAST_URL: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn last_url_slot() -> &'static Mutex<Option<String>> {
    LAST_URL.get_or_init(|| Mutex::new(None))
}

fn set_last_url(url: &str) {
    if let Ok(mut g) = last_url_slot().lock() {
        *g = Some(url.to_string());
    }
}

fn get_last_url() -> Option<String> {
    last_url_slot().lock().ok().and_then(|g| g.clone())
}

pub fn init_app_handle(app: AppHandle) {
    let _ = APP_HANDLE.set(app);
}

pub(crate) fn parse_safe_http_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("URL must be between 1 and 2048 characters".into());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("URL must not contain whitespace or control characters".into());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "Enter a valid http:// or https:// URL".to_string())?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err("Only http:// and https:// URLs are allowed".into()),
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Embedded credentials in URLs are not allowed".into());
    }
    if parsed.host_str().is_none() {
        return Err("URL must include a host".into());
    }
    Ok(parsed)
}

fn clamp_bounds(x: f64, y: f64, width: f64, height: f64) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    let cx = if x.is_finite() { x.max(0.0) } else { 0.0 };
    let cy = if y.is_finite() { y.max(0.0) } else { 0.0 };
    let cw = if width.is_finite() { width.max(80.0) } else { 420.0 };
    let ch = if height.is_finite() { height.max(80.0) } else { 320.0 };
    (LogicalPosition::new(cx, cy), LogicalSize::new(cw, ch))
}

#[tauri::command]
pub fn browser_embed_open(
    app: AppHandle,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let parsed = parse_safe_http_url(&url)?;
    let url_str = parsed.to_string();
    set_last_url(&url_str);
    let (pos, size) = clamp_bounds(x, y, width, height);

    if let Some(existing) = app.get_webview(BROWSER_LABEL) {
        let _ = existing.set_position(pos);
        let _ = existing.set_size(size);
        let _ = existing.show();
        existing
            .navigate(parsed)
            .map_err(|e| format!("Could not navigate embedded browser: {e}"))?;
        return Ok(());
    }

    let main_win = app
        .get_window("main")
        .ok_or_else(|| "Main window not available".to_string())?;
    let builder = WebviewBuilder::new(BROWSER_LABEL, WebviewUrl::External(parsed))
        .focused(false)
        .on_page_load(|_webview, payload| {
            let loaded = payload.url().to_string();
            if parse_safe_http_url(&loaded).is_ok() {
                set_last_url(&loaded);
            }
        });
    main_win
        .add_child(builder, pos, size)
        .map_err(|e| format!("Could not create embedded browser view: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn browser_embed_sync(
    app: AppHandle,
    visible: bool,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if let Some(existing) = app.get_webview(BROWSER_LABEL) {
        if !visible {
            let _ = existing.hide();
            return Ok(());
        }
        let (pos, size) = clamp_bounds(x, y, width, height);
        let _ = existing.set_position(pos);
        let _ = existing.set_size(size);
        let _ = existing.show();
    }
    Ok(())
}

#[tauri::command]
pub fn browser_embed_close(app: AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview(BROWSER_LABEL) {
        let _ = existing.hide();
    }
    Ok(())
}

/// Returns the active URL inside KOVA WORK's built-in browser pane, if any.
pub(crate) fn builtin_browser_current_url() -> Option<String> {
    if let Some(app) = APP_HANDLE.get() {
        if let Some(wv) = app.get_webview(BROWSER_LABEL) {
            if let Ok(url) = wv.url() {
                let s = url.to_string();
                if parse_safe_http_url(&s).is_ok() {
                    set_last_url(&s);
                    return Some(s);
                }
            }
        }
    }
    get_last_url()
}

/// Lists the built-in browser tab for agent tools when no external Chromium extension is connected.
pub(crate) fn builtin_browser_tabs() -> Value {
    match builtin_browser_current_url() {
        Some(url) => json!({
            "source": "builtin",
            "connected": true,
            "tabs": [{ "id": BROWSER_LABEL, "url": url, "active": true }]
        }),
        None => json!({
            "source": "builtin",
            "connected": true,
            "tabs": [],
            "note": "No page open in the built-in Browser pane yet. Call browser_action with kind=\"open_tab\" and an http/https url to open one."
        }),
    }
}

/// Opens a validated http/https URL inside KOVA WORK's built-in right-workbench Browser pane.
pub(crate) fn builtin_browser_open_url(raw_url: &str) -> Result<Value, String> {
    let parsed = parse_safe_http_url(raw_url)?;
    let url_str = parsed.to_string();
    set_last_url(&url_str);
    let app = APP_HANDLE
        .get()
        .ok_or_else(|| "Built-in browser is not initialized yet".to_string())?;
    if let Some(wv) = app.get_webview(BROWSER_LABEL) {
        let _ = wv.navigate(parsed);
        let _ = wv.show();
    }
    let _ = app.emit_to("main", BROWSER_OPEN_EVENT, json!({ "url": url_str }));
    Ok(json!({
        "ok": true,
        "source": "builtin",
        "kind": "open_tab",
        "url": url_str
    }))
}

fn build_builtin_action_script(kind: &str, args: &Value) -> Result<String, String> {
    match kind {
        "scroll" => {
            let dy = args
                .get("dy")
                .and_then(Value::as_i64)
                .unwrap_or(480)
                .clamp(-5000, 5000);
            Ok(format!("window.scrollBy(0, {dy});"))
        }
        "click" => {
            let selector = args
                .get("selector")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if selector.is_empty() || selector.len() > 256 {
                return Err("browser_action click requires a CSS selector (1..256 chars)".into());
            }
            let sel_json = serde_json::to_string(selector)
                .map_err(|_| "Invalid selector string".to_string())?;
            Ok(format!(
                "(() => {{ const el = document.querySelector({sel_json}); if (el && typeof el.click === 'function') el.click(); }})()"
            ))
        }
        "fill" => {
            let selector = args
                .get("selector")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if selector.is_empty() || selector.len() > 256 {
                return Err("browser_action fill requires a CSS selector (1..256 chars)".into());
            }
            let value = args.get("value").and_then(Value::as_str).unwrap_or("");
            if value.len() > 4096 {
                return Err("browser_action fill value exceeds 4096 chars".into());
            }
            let sel_json = serde_json::to_string(selector)
                .map_err(|_| "Invalid selector string".to_string())?;
            let val_json = serde_json::to_string(value)
                .map_err(|_| "Invalid value string".to_string())?;
            Ok(format!(
                "(() => {{ const el = document.querySelector({sel_json}); if (!el) return; if ((el.type || '').toLowerCase() === 'password') return; el.value = {val_json}; el.dispatchEvent(new Event('input', {{ bubbles: true }})); el.dispatchEvent(new Event('change', {{ bubbles: true }})); }})()"
            ))
        }
        _ => Err(format!("Unsupported browser_action kind: {kind}")),
    }
}

/// Executes a bounded DOM action inside the active built-in `kova-browser` webview.
pub(crate) fn builtin_browser_eval_action(kind: &str, args: &Value) -> Result<Value, String> {
    let script = build_builtin_action_script(kind, args)?;
    let app = APP_HANDLE
        .get()
        .ok_or_else(|| "Built-in browser is not initialized yet".to_string())?;
    let wv = app.get_webview(BROWSER_LABEL).ok_or_else(|| {
        "No page is open in the built-in Browser pane yet. Call browser_action with kind=\"open_tab\" first.".to_string()
    })?;
    wv.eval(&script)
        .map_err(|e| format!("Built-in browser action failed: {e}"))?;
    Ok(json!({
        "ok": true,
        "source": "builtin",
        "kind": kind,
        "url": builtin_browser_current_url()
    }))
}

#[cfg(test)]
mod tests {
    use super::{build_builtin_action_script, parse_safe_http_url};
    use serde_json::json;

    #[test]
    fn browser_url_validator_allows_http_https_and_blocks_dangerous_schemes() {
        assert!(parse_safe_http_url("https://oqviangroup.com/").is_ok());
        assert!(parse_safe_http_url("http://127.0.0.1:5173").is_ok());
        assert!(parse_safe_http_url("file:///etc/passwd").is_err());
        assert!(parse_safe_http_url("data:text/html,hi").is_err());
        assert!(parse_safe_http_url("https://user:pass@example.com").is_err());
        assert!(parse_safe_http_url("https://example.com/a b").is_err());
    }

    #[test]
    fn builtin_action_script_clamps_scroll_escapes_selectors_and_blocks_passwords() {
        assert_eq!(
            build_builtin_action_script("scroll", &json!({ "dy": 99_999 })).unwrap(),
            "window.scrollBy(0, 5000);"
        );
        let fill = build_builtin_action_script(
            "fill",
            &json!({ "selector": "input[name='q']", "value": "hello \"world\"" }),
        )
        .unwrap();
        assert!(fill.contains("=== 'password'"));
        assert!(fill.contains("\\\"world\\\""));
        assert!(build_builtin_action_script("click", &json!({ "selector": "" })).is_err());
    }
}
