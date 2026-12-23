use crate::util::now_epoch_ms_i64 as now_epoch_ms;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::State;

static COMMS_SEQ: AtomicU64 = AtomicU64::new(1);
const ALLOWED_CHANNELS: &[&str] = &["internal", "email", "whatsapp", "slack"];
const MAX_PARTICIPANTS: usize = 32;
const MAX_NOTE_BYTES: usize = 8 * 1024;
const MAX_FIELD_CHARS: usize = 256;

pub struct CommsDbState {
    conn: Mutex<Connection>,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 96
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'@'))
}

fn init_schema(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA foreign_keys = ON;

         CREATE TABLE IF NOT EXISTS people (
           workspace_id TEXT NOT NULL,
           id           TEXT NOT NULL,
           name         TEXT NOT NULL,
           role         TEXT NOT NULL DEFAULT '',
           email        TEXT NOT NULL DEFAULT '',
           channel      TEXT NOT NULL DEFAULT 'internal',
           updated_at   INTEGER NOT NULL,
           PRIMARY KEY (workspace_id, id)
         );

         CREATE TABLE IF NOT EXISTS messages (
           id              TEXT PRIMARY KEY,
           workspace_id    TEXT NOT NULL,
           person_id       TEXT NOT NULL,
           channel         TEXT NOT NULL,
           direction       TEXT NOT NULL,
           body            TEXT NOT NULL,
           delivery_status TEXT NOT NULL,
           created_at      INTEGER NOT NULL
         );

         CREATE INDEX IF NOT EXISTS idx_messages_ws_person
           ON messages (workspace_id, person_id, created_at DESC);

         CREATE TABLE IF NOT EXISTS meetings (
           id           TEXT PRIMARY KEY,
           workspace_id TEXT NOT NULL,
           title        TEXT NOT NULL,
           status       TEXT NOT NULL DEFAULT 'scheduled',
           participants TEXT NOT NULL DEFAULT '[]',
           notes        TEXT NOT NULL DEFAULT '',
           created_at   INTEGER NOT NULL
         );",
    )
}

impl CommsDbState {
    pub fn init() -> Result<Self, String> {
        let base = dirs::data_local_dir()
            .or_else(dirs::home_dir)
            .ok_or_else(|| "Unable to locate data directory".to_string())?;
        let dir = base.join("kova-agent");
        fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
        }
        let db_path: PathBuf = dir.join("comms.db");
        let conn = Connection::open(db_path).map_err(|e| format!("comms db open failed: {e}"))?;
        init_schema(&conn).map_err(|e| format!("comms schema init failed: {e}"))?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PersonRecord {
    pub workspace_id: String,
    pub id: String,
    pub name: String,
    pub role: String,
    pub email: String,
    pub channel: String,
    pub updated_at: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MessageRecord {
    pub id: String,
    pub workspace_id: String,
    pub person_id: String,
    pub channel: String,
    pub direction: String,
    pub body: String,
    pub delivery_status: String,
    pub created_at: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MeetingRecord {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub status: String,
    pub participants: Vec<String>,
    pub notes: String,
    pub created_at: i64,
}

#[tauri::command]
pub fn people_list(
    state: State<'_, CommsDbState>,
    workspace_id: String,
) -> Result<Vec<PersonRecord>, String> {
    if !valid_id(&workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let conn = state.conn.lock().map_err(|_| "comms db lock poisoned")?;
    let mut stmt = conn
        .prepare(
            "SELECT workspace_id, id, name, role, email, channel, updated_at
             FROM people WHERE workspace_id = ?1 ORDER BY updated_at DESC LIMIT 200",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![workspace_id], |r| {
            Ok(PersonRecord {
                workspace_id: r.get(0)?,
                id: r.get(1)?,
                name: r.get(2)?,
                role: r.get(3)?,
                email: r.get(4)?,
                channel: r.get(5)?,
                updated_at: r.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn people_upsert(
    state: State<'_, CommsDbState>,
    workspace_id: String,
    id: String,
    name: String,
    role: Option<String>,
    email: Option<String>,
    channel: Option<String>,
) -> Result<PersonRecord, String> {
    if !valid_id(&workspace_id) || !valid_id(&id) {
        return Err("invalid workspace_id or person id".to_string());
    }
    let clean_name = name.trim();
    if clean_name.is_empty() || clean_name.chars().count() > MAX_FIELD_CHARS {
        return Err("name must be 1-256 chars".to_string());
    }
    let ch = channel.unwrap_or_else(|| "internal".to_string());
    if !ALLOWED_CHANNELS.contains(&ch.as_str()) {
        return Err("unsupported channel".to_string());
    }
    let rec = PersonRecord {
        workspace_id,
        id,
        name: clean_name.to_string(),
        role: role.unwrap_or_default().chars().take(MAX_FIELD_CHARS).collect(),
        email: email.unwrap_or_default().chars().take(MAX_FIELD_CHARS).collect(),
        channel: ch,
        updated_at: now_epoch_ms(),
    };
    let conn = state.conn.lock().map_err(|_| "comms db lock poisoned")?;
    conn.execute(
        "INSERT INTO people (workspace_id, id, name, role, email, channel, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(workspace_id, id) DO UPDATE SET
           name = excluded.name,
           role = excluded.role,
           email = excluded.email,
           channel = excluded.channel,
           updated_at = excluded.updated_at",
        params![
            rec.workspace_id,
            rec.id,
            rec.name,
            rec.role,
            rec.email,
            rec.channel,
            rec.updated_at
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(rec)
}

#[tauri::command]
pub fn messages_list(
    state: State<'_, CommsDbState>,
    workspace_id: String,
    person_id: String,
    limit: Option<i64>,
) -> Result<Vec<MessageRecord>, String> {
    if !valid_id(&workspace_id) || !valid_id(&person_id) {
        return Err("invalid workspace_id or person_id".to_string());
    }
    let lim = limit.unwrap_or(100).clamp(1, 500);
    let conn = state.conn.lock().map_err(|_| "comms db lock poisoned")?;
    let mut stmt = conn
        .prepare(
            "SELECT id, workspace_id, person_id, channel, direction, body, delivery_status, created_at
             FROM messages
             WHERE workspace_id = ?1 AND person_id = ?2
             ORDER BY created_at ASC LIMIT ?3",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![workspace_id, person_id, lim], |r| {
            Ok(MessageRecord {
                id: r.get(0)?,
                workspace_id: r.get(1)?,
                person_id: r.get(2)?,
                channel: r.get(3)?,
                direction: r.get(4)?,
                body: r.get(5)?,
                delivery_status: r.get(6)?,
                created_at: r.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtpStatus {
    pub configured: bool,
    pub host_present: bool,
    pub user_present: bool,
    pub pass_present: bool,
    pub from_addr_present: bool,
}

#[tauri::command]
pub fn smtp_status() -> SmtpStatus {
    let host_present = crate::secrets::read_secret_internal("SMTP_HOST").is_some();
    let user_present = crate::secrets::read_secret_internal("SMTP_USER").is_some();
    let pass_present = crate::secrets::read_secret_internal("SMTP_PASS").is_some();
    let from_addr_present = crate::secrets::read_secret_internal("SMTP_FROM").is_some();
    SmtpStatus {
        configured: host_present && user_present && pass_present,
        host_present,
        user_present,
        pass_present,
        from_addr_present,
    }
}

/// Sends an email using SMTP credentials stored in the Secret Vault.
/// Credentials are passed to `python3` via stdin JSON (never argv or env).
fn send_via_smtp_vault(to_addr: &str, subject: &str, body: &str) -> Result<(), String> {
    let host = crate::secrets::read_secret_internal("SMTP_HOST")
        .ok_or_else(|| "SMTP_HOST not set in Secret Vault".to_string())?;
    let user = crate::secrets::read_secret_internal("SMTP_USER")
        .ok_or_else(|| "SMTP_USER not set in Secret Vault".to_string())?;
    let pass = crate::secrets::read_secret_internal("SMTP_PASS")
        .ok_or_else(|| "SMTP_PASS not set in Secret Vault".to_string())?;
    let port: u16 = crate::secrets::read_secret_internal("SMTP_PORT")
        .and_then(|s| s.parse().ok())
        .unwrap_or(587);
    let from_addr =
        crate::secrets::read_secret_internal("SMTP_FROM").unwrap_or_else(|| user.clone());

    let py = r#"
import json, smtplib, ssl, sys
from email.message import EmailMessage
p = json.loads(sys.stdin.read())
msg = EmailMessage()
msg["From"] = p["from"]
msg["To"] = p["to"]
msg["Subject"] = p["subject"]
msg.set_content(p["body"])
ctx = ssl.create_default_context()
if int(p["port"]) == 465:
    with smtplib.SMTP_SSL(p["host"], int(p["port"]), context=ctx, timeout=20) as s:
        s.login(p["user"], p["pass"])
        s.send_message(msg)
else:
    with smtplib.SMTP(p["host"], int(p["port"]), timeout=20) as s:
        s.ehlo(); s.starttls(context=ctx); s.ehlo()
        s.login(p["user"], p["pass"])
        s.send_message(msg)
"#;

    let payload = json!({
        "host": host,
        "port": port,
        "user": user,
        "pass": pass,
        "from": from_addr,
        "to": to_addr,
        "subject": subject,
        "body": body,
    })
    .to_string();

    let py_bin = if cfg!(windows) { "python" } else { "python3" };
    let mut child = Command::new(py_bin)
        .args(["-c", py])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed launching SMTP helper ({py_bin}): {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(payload.as_bytes())
            .map_err(|e| format!("failed passing SMTP payload: {e}"))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("SMTP wait failed: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "SMTP send failed".to_string()
        } else {
            err
        });
    }
    Ok(())
}

#[tauri::command]
pub fn messages_send(
    state: State<'_, CommsDbState>,
    workspace_id: String,
    person_id: String,
    channel: Option<String>,
    body: String,
    subject: Option<String>,
) -> Result<MessageRecord, String> {
    if !valid_id(&workspace_id) || !valid_id(&person_id) {
        return Err("invalid workspace_id or person_id".to_string());
    }
    let clean_body = body.trim();
    if clean_body.is_empty() || clean_body.len() > 16 * 1024 {
        return Err("message body must be 1-16384 bytes".to_string());
    }
    let ch = channel.unwrap_or_else(|| "internal".to_string());
    if !ALLOWED_CHANNELS.contains(&ch.as_str()) {
        return Err("unsupported channel".to_string());
    }

    let status = if ch == "internal" {
        "sent".to_string()
    } else if ch == "email" {
        let recipient = {
            let conn = state.conn.lock().map_err(|_| "comms db lock poisoned")?;
            let found: Result<String, _> = conn.query_row(
                "SELECT email FROM people WHERE workspace_id = ?1 AND id = ?2",
                params![workspace_id, person_id],
                |r| r.get(0),
            );
            found.ok().filter(|s| !s.trim().is_empty())
        };
        if let Some(to_addr) = recipient.or_else(|| {
            if person_id.contains('@') {
                Some(person_id.clone())
            } else {
                None
            }
        }) {
            if smtp_status().configured {
                let subj = subject
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Message from KOVA AGENT");
                match send_via_smtp_vault(&to_addr, subj, clean_body) {
                    Ok(()) => "sent".to_string(),
                    Err(err) => {
                        crate::audit::record_event(
                            "comms",
                            "email_send_failed",
                            "system",
                            json!({ "workspaceId": workspace_id, "personId": person_id, "error": err }),
                        );
                        "failed".to_string()
                    }
                }
            } else {
                "queued".to_string()
            }
        } else {
            "queued".to_string()
        }
    } else {
        "queued".to_string()
    };

    let ts = now_epoch_ms();
    let seq = COMMS_SEQ.fetch_add(1, Ordering::Relaxed);
    let rec = MessageRecord {
        id: format!("msg-{ts}-{seq}"),
        workspace_id,
        person_id,
        channel: ch,
        direction: "outbound".to_string(),
        body: clean_body.to_string(),
        delivery_status: status,
        created_at: ts,
    };
    let conn = state.conn.lock().map_err(|_| "comms db lock poisoned")?;
    conn.execute(
        "INSERT INTO messages (id, workspace_id, person_id, channel, direction, body, delivery_status, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            rec.id,
            rec.workspace_id,
            rec.person_id,
            rec.channel,
            rec.direction,
            rec.body,
            rec.delivery_status,
            rec.created_at
        ],
    )
    .map_err(|e| e.to_string())?;
    crate::audit::record_event(
        "comms",
        "message_send",
        "user",
        json!({ "workspaceId": rec.workspace_id, "channel": rec.channel, "status": rec.delivery_status }),
    );
    Ok(rec)
}

#[tauri::command]
pub fn meetings_list(
    state: State<'_, CommsDbState>,
    workspace_id: String,
) -> Result<Vec<MeetingRecord>, String> {
    if !valid_id(&workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let conn = state.conn.lock().map_err(|_| "comms db lock poisoned")?;
    let mut stmt = conn
        .prepare(
            "SELECT id, workspace_id, title, status, participants, notes, created_at
             FROM meetings WHERE workspace_id = ?1 ORDER BY created_at DESC LIMIT 200",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![workspace_id], |r| {
            let p_json: String = r.get(4)?;
            let participants: Vec<String> = serde_json::from_str(&p_json).unwrap_or_default();
            Ok(MeetingRecord {
                id: r.get(0)?,
                workspace_id: r.get(1)?,
                title: r.get(2)?,
                status: r.get(3)?,
                participants,
                notes: r.get(5)?,
                created_at: r.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn meetings_create(
    state: State<'_, CommsDbState>,
    workspace_id: String,
    title: String,
    participants: Option<Vec<String>>,
) -> Result<MeetingRecord, String> {
    if !valid_id(&workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let clean_title = title.trim();
    if clean_title.is_empty() || clean_title.chars().count() > 140 {
        return Err("meeting title must be 1-140 chars".to_string());
    }
    let list: Vec<String> = participants
        .unwrap_or_default()
        .into_iter()
        .take(MAX_PARTICIPANTS)
        .map(|s| s.trim().chars().take(64).collect::<String>())
        .filter(|s| !s.is_empty())
        .collect();
    let p_json = serde_json::to_string(&list).map_err(|e| e.to_string())?;
    let ts = now_epoch_ms();
    let seq = COMMS_SEQ.fetch_add(1, Ordering::Relaxed);
    let rec = MeetingRecord {
        id: format!("mtg-{ts}-{seq}"),
        workspace_id,
        title: clean_title.to_string(),
        status: "scheduled".to_string(),
        participants: list,
        notes: String::new(),
        created_at: ts,
    };
    let conn = state.conn.lock().map_err(|_| "comms db lock poisoned")?;
    conn.execute(
        "INSERT INTO meetings (id, workspace_id, title, status, participants, notes, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            rec.id,
            rec.workspace_id,
            rec.title,
            rec.status,
            p_json,
            rec.notes,
            rec.created_at
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(rec)
}

#[tauri::command]
pub fn meetings_add_note(
    state: State<'_, CommsDbState>,
    workspace_id: String,
    meeting_id: String,
    note: String,
) -> Result<bool, String> {
    if !valid_id(&workspace_id) || !valid_id(&meeting_id) {
        return Err("invalid workspace_id or meeting_id".to_string());
    }
    let clean_note = note.trim();
    if clean_note.is_empty() || clean_note.len() > MAX_NOTE_BYTES {
        return Err("note must be 1-8192 bytes".to_string());
    }
    let conn = state.conn.lock().map_err(|_| "comms db lock poisoned")?;
    let updated = conn
        .execute(
            "UPDATE meetings SET notes = CASE WHEN notes = '' THEN ?1 ELSE notes || '\n' || ?1 END
             WHERE workspace_id = ?2 AND id = ?3",
            params![clean_note, workspace_id, meeting_id],
        )
        .map_err(|e| e.to_string())?;
    Ok(updated > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_queries_stay_isolated() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");
        conn.execute(
            "INSERT INTO messages (id, workspace_id, person_id, channel, direction, body, delivery_status, created_at)
             VALUES ('m1', 'company', 'turjo', 'internal', 'outbound', 'secret co', 'sent', 1)",
            [],
        )
        .expect("insert");
        let personal_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM messages WHERE workspace_id = 'personal'",
                [],
                |r| r.get(0),
            )
            .expect("count");
        assert_eq!(personal_count, 0);
    }
}
