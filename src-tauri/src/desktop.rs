use serde::Serialize;
use std::process::Command;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopToolStatus {
    pub id: String,
    pub installed: bool,
    pub path: Option<String>,
    pub doctor_ok: bool,
    pub doctor_summary: Option<String>,
    pub install_hint: String,
}

fn find_in_path(bin: &str) -> Option<String> {
    let paths = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&paths) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().to_string());
        }
        #[cfg(windows)]
        {
            let exe = dir.join(format!("{bin}.exe"));
            if exe.is_file() {
                return Some(exe.to_string_lossy().to_string());
            }
        }
    }
    None
}

fn install_hint_for(id: &str) -> String {
    if id == "deskdive" {
        if cfg!(windows) {
            "irm https://raw.githubusercontent.com/lymvista/DeskDive/main/scripts/install.ps1 | iex".to_string()
        } else {
            "curl -fsSL https://raw.githubusercontent.com/lymvista/DeskDive/main/scripts/install.sh | sh".to_string()
        }
    } else {
        "Install from https://github.com/walidboulanouar/freefall and add `freefall` to PATH".to_string()
    }
}

/// Checks whether `deskdive` or `freefall` is installed on PATH and (for
/// `deskdive`) runs the read-only `deskdive doctor --json` diagnostic.
#[tauri::command]
pub fn desktop_control_status(id: String) -> Result<DesktopToolStatus, String> {
    let bin = match id.as_str() {
        "deskdive" => "deskdive",
        "freefall" => "freefall",
        _ => return Err("unknown desktop control tool".to_string()),
    };

    let found = find_in_path(bin);
    let mut doctor_ok = false;
    let mut doctor_summary = None;

    if id == "deskdive" {
        if let Some(ref exe) = found {
            match Command::new(exe).args(["doctor", "--json"]).output() {
                Ok(out) => {
                    doctor_ok = out.status.success();
                    let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    let fallback = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    let text = if !raw.is_empty() { raw } else { fallback };
                    doctor_summary = Some(text.chars().take(400).collect());
                }
                Err(e) => {
                    doctor_summary = Some(format!("doctor failed: {e}"));
                }
            }
        }
    }

    Ok(DesktopToolStatus {
        id: id.clone(),
        installed: found.is_some(),
        path: found,
        doctor_ok,
        doctor_summary,
        install_hint: install_hint_for(&id),
    })
}
