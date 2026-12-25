//! Normalized LSP-style Compiler Diagnostics Runner.
//!
//! Runs lightweight local toolchain checks (`cargo check --message-format=short`,
//! `tsc --noEmit`) inside `repo_cwd` and parses line-accurate diagnostics into a
//! uniform JSON shape so agents fix real compiler errors instead of guessing.

use serde::Serialize;
use std::fs;
use std::path::Path;
use std::process::Command;

const MAX_DIAGNOSTICS: usize = 60;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnostic {
    pub file: String,
    pub line: usize,
    pub column: usize,
    pub severity: String, // error | warning
    pub message: String,
    pub source: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnosticsReport {
    pub ok: bool,
    pub repo_cwd: String,
    pub tools_run: Vec<String>,
    pub tools_skipped: Vec<String>,
    pub error_count: usize,
    pub warning_count: usize,
    pub diagnostics: Vec<LspDiagnostic>,
}

/// Parses `cargo check --message-format=short` lines:
/// `src/foo.rs:12:5: error[E0425]: cannot find value`
pub fn parse_cargo_short(output: &str) -> Vec<LspDiagnostic> {
    let mut hits = Vec::new();
    for line in output.lines() {
        let t = line.trim();
        let severity = if t.contains(": error") {
            "error"
        } else if t.contains(": warning") {
            "warning"
        } else {
            continue;
        };
        let mut parts = t.splitn(4, ':');
        let Some(file) = parts.next() else { continue };
        let Some(ln_str) = parts.next() else { continue };
        let Some(col_str) = parts.next() else { continue };
        let Some(msg) = parts.next() else { continue };
        let Ok(line_no) = ln_str.trim().parse::<usize>() else {
            continue;
        };
        let col_no = col_str.trim().parse::<usize>().unwrap_or(1);
        hits.push(LspDiagnostic {
            file: file.trim().replace('\\', "/"),
            line: line_no,
            column: col_no,
            severity: severity.to_string(),
            message: msg.trim().chars().take(240).collect(),
            source: "rustc".to_string(),
        });
        if hits.len() >= MAX_DIAGNOSTICS {
            break;
        }
    }
    hits
}

/// Parses `tsc --noEmit` lines:
/// `src/App.tsx(14,7): error TS2322: Type 'number' is not assignable...`
pub fn parse_tsc_output(output: &str) -> Vec<LspDiagnostic> {
    let mut hits = Vec::new();
    for line in output.lines() {
        let t = line.trim();
        let Some((head, msg_part)) = t.split_once("): error ") else {
            continue;
        };
        let Some((file, coords)) = head.rsplit_once('(') else {
            continue;
        };
        let mut num_parts = coords.split(',');
        let line_no = num_parts
            .next()
            .and_then(|s| s.trim().parse::<usize>().ok())
            .unwrap_or(1);
        let col_no = num_parts
            .next()
            .and_then(|s| s.trim().parse::<usize>().ok())
            .unwrap_or(1);
        hits.push(LspDiagnostic {
            file: file.trim().replace('\\', "/"),
            line: line_no,
            column: col_no,
            severity: "error".to_string(),
            message: msg_part.trim().chars().take(240).collect(),
            source: "tsc".to_string(),
        });
        if hits.len() >= MAX_DIAGNOSTICS {
            break;
        }
    }
    hits
}

fn run_cargo_diag(root: &Path) -> Option<(bool, Vec<LspDiagnostic>)> {
    let manifest = if root.join("src-tauri/Cargo.toml").is_file() {
        root.join("src-tauri/Cargo.toml")
    } else if root.join("Cargo.toml").is_file() {
        root.join("Cargo.toml")
    } else {
        return None;
    };
    let out = Command::new("cargo")
        .args([
            "check",
            "--manifest-path",
            &manifest.to_string_lossy(),
            "--message-format=short",
        ])
        .current_dir(root)
        .output()
        .ok()?;
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    Some((out.status.success(), parse_cargo_short(&combined)))
}

fn run_tsc_diag(root: &Path) -> Option<(bool, Vec<LspDiagnostic>)> {
    let project_dir = if root.join("frontend-upgrade/tsconfig.json").is_file() {
        root.join("frontend-upgrade")
    } else if root.join("tsconfig.json").is_file() {
        root.to_path_buf()
    } else {
        return None;
    };
    let out = Command::new("npx")
        .args(["--no-install", "tsc", "--noEmit"])
        .current_dir(&project_dir)
        .output()
        .ok()?;
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    Some((out.status.success(), parse_tsc_output(&combined)))
}

/// Runs available local compiler checks (`rust`, `ts`, or `all`) and returns
/// normalized line-accurate diagnostics (capped at 60 items).
#[tauri::command]
pub fn harness_lsp_diagnostics(
    repo_cwd: Option<String>,
    lang: Option<String>,
) -> Result<LspDiagnosticsReport, String> {
    let root = match repo_cwd {
        Some(ref raw) if !raw.trim().is_empty() => {
            fs::canonicalize(raw.trim()).map_err(|e| format!("invalid repo_cwd: {e}"))?
        }
        _ => std::env::current_dir().map_err(|e| format!("cwd error: {e}"))?,
    };
    if !root.is_dir() {
        return Err("repo_cwd is not a directory".to_string());
    }
    let mode = lang.unwrap_or_else(|| "all".to_string()).to_ascii_lowercase();
    let mut tools_run = Vec::new();
    let mut tools_skipped = Vec::new();
    let mut diagnostics = Vec::new();
    let mut all_ok = true;

    if mode == "all" || mode == "rust" || mode == "rs" {
        match run_cargo_diag(&root) {
            Some((ok, mut diags)) => {
                tools_run.push("rustc".to_string());
                if !ok {
                    all_ok = false;
                }
                diagnostics.append(&mut diags);
            }
            None => tools_skipped.push("rustc".to_string()),
        }
    }
    if mode == "all" || mode == "ts" || mode == "typescript" {
        match run_tsc_diag(&root) {
            Some((ok, mut diags)) => {
                tools_run.push("tsc".to_string());
                if !ok {
                    all_ok = false;
                }
                diagnostics.append(&mut diags);
            }
            None => tools_skipped.push("tsc".to_string()),
        }
    }

    diagnostics.truncate(MAX_DIAGNOSTICS);
    let error_count = diagnostics.iter().filter(|d| d.severity == "error").count();
    let warning_count = diagnostics.iter().filter(|d| d.severity == "warning").count();

    Ok(LspDiagnosticsReport {
        ok: all_ok && error_count == 0,
        repo_cwd: root.to_string_lossy().to_string(),
        tools_run,
        tools_skipped,
        error_count,
        warning_count,
        diagnostics,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cargo_short_and_tsc_diagnostics() {
        let cargo = "src/lib.rs:42:9: error[E0425]: cannot find value `foo`\n\
                     src/main.rs:7:1: warning: unused import\n";
        let cd = parse_cargo_short(cargo);
        assert_eq!(cd.len(), 2);
        assert_eq!(cd[0].file, "src/lib.rs");
        assert_eq!(cd[0].line, 42);
        assert_eq!(cd[0].column, 9);
        assert_eq!(cd[0].severity, "error");
        assert_eq!(cd[1].severity, "warning");

        let tsc = "src/screens/RelayChat.tsx(18,4): error TS2322: Type 'number' is not assignable to type 'string'.\n";
        let td = parse_tsc_output(tsc);
        assert_eq!(td.len(), 1);
        assert_eq!(td[0].file, "src/screens/RelayChat.tsx");
        assert_eq!(td[0].line, 18);
        assert_eq!(td[0].column, 4);
        assert_eq!(td[0].source, "tsc");
    }
}
