//! Sandboxed native child-webview browser for KOVA WORK's right workbench.
//! Keeps the main app window's CSP (`frame-src 'none'`) 100% intact while
//! rendering real http/https sites without X-Frame-Options blocking.

use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

const BROWSER_LABEL: &str = "kova-browser";

fn parse_safe_http_url(raw: &str) -> Result<Url, String> {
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
        .focused(false);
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

#[cfg(test)]
mod tests {
    use super::parse_safe_http_url;

    #[test]
    fn browser_url_validator_allows_http_https_and_blocks_dangerous_schemes() {
        assert!(parse_safe_http_url("https://oqviangroup.com/").is_ok());
        assert!(parse_safe_http_url("http://127.0.0.1:5173").is_ok());
        assert!(parse_safe_http_url("file:///etc/passwd").is_err());
        assert!(parse_safe_http_url("data:text/html,hi").is_err());
        assert!(parse_safe_http_url("https://user:pass@example.com").is_err());
        assert!(parse_safe_http_url("https://example.com/a b").is_err());
    }
}
