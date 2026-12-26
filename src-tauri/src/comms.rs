use crate::util::{now_epoch_ms_i64 as now_epoch_ms, no_window};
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
         );

         CREATE TABLE IF NOT EXISTS groups (
           workspace_id TEXT NOT NULL,
           id           TEXT NOT NULL,
           name         TEXT NOT NULL,
           room_id      TEXT NOT NULL,
           members      TEXT NOT NULL DEFAULT '[]',
           created_at   INTEGER NOT NULL,
           updated_at   INTEGER NOT NULL,
           PRIMARY KEY (workspace_id, id)
         );
         CREATE INDEX IF NOT EXISTS idx_groups_workspace
           ON groups(workspace_id, updated_at DESC);",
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
        let _ = conn.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;",
        );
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
    let mut child = no_window(Command::new(py_bin))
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

// ---------------------------------------------------------------------------
// Shared groups (Issue #161)
//
// A group is a named roster tied to one relay room: group name + room id +
// typed (person | agent) member ids, all scoped to a workspace.
//
// Contract decision: membership is INFORMATIONAL. It records who belongs to the
// group and which room they meet in; it does NOT gate relay access, and rooms
// stay workspace-visible exactly as before. Agents "join" by being listed as an
// `agent` member of the group whose `roomId` they answer in; agents respond in
// that room through the normal relay path. Enforcing access (only members may
// post/read) is deliberately deferred until the frontend integrates this
// contract and the team agrees to flip it on — see docs/BACKEND-API.md §7.
// ---------------------------------------------------------------------------

const MAX_GROUP_MEMBERS: usize = 64;
const MAX_GROUP_NAME_CHARS: usize = 120;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GroupMember {
    pub kind: String, // "person" | "agent"
    pub id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GroupRecord {
    pub workspace_id: String,
    pub id: String,
    pub name: String,
    pub room_id: String,
    pub members: Vec<GroupMember>,
    pub created_at: i64,
    pub updated_at: i64,
}

fn clean_group_name(name: &str) -> Result<String, String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > MAX_GROUP_NAME_CHARS {
        return Err(format!("group name must be 1-{MAX_GROUP_NAME_CHARS} chars"));
    }
    Ok(n.to_string())
}

/// Validates members against records that actually exist **in this workspace**:
/// people are checked on the comms connection, agents against the AI-team roster
/// already resolved by the caller, so a member from another workspace is
/// reported as unknown rather than silently accepted.
fn validate_group_members(
    conn: &Connection,
    workspace_id: &str,
    members: &[GroupMember],
    known_agents: &[String],
) -> Result<Vec<GroupMember>, String> {
    if members.len() > MAX_GROUP_MEMBERS {
        return Err(format!("at most {MAX_GROUP_MEMBERS} members per group"));
    }
    let mut seen = std::collections::BTreeSet::new();
    let mut clean = Vec::with_capacity(members.len());
    for m in members {
        let kind = m.kind.trim().to_ascii_lowercase();
        if kind != "person" && kind != "agent" {
            return Err(format!("unsupported member kind: {}", m.kind.trim()));
        }
        let id = m.id.trim();
        if !valid_id(id) {
            return Err(format!("invalid member id: {id}"));
        }
        let key = format!("{kind}/{id}");
        if !seen.insert(key.clone()) {
            return Err(format!("duplicate member: {key}"));
        }
        match kind.as_str() {
            "person" => {
                let found: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM people WHERE workspace_id = ?1 AND id = ?2",
                        params![workspace_id, id],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if found == 0 {
                    return Err(format!("unknown person member: {id}"));
                }
            }
            _ => {
                if !known_agents.iter().any(|a| a == id) {
                    return Err(format!("unknown agent member: {id}"));
                }
            }
        }
        clean.push(GroupMember {
            kind,
            id: id.to_string(),
        });
    }
    Ok(clean)
}

fn validate_group_room(known_rooms: &[String], room_id: &str) -> Result<(), String> {
    if !valid_id(room_id) {
        return Err(format!("invalid room_id: {room_id}"));
    }
    if !known_rooms.iter().any(|r| r == room_id) {
        return Err(format!("room not found in workspace: {room_id}"));
    }
    Ok(())
}

fn get_group(
    conn: &Connection,
    workspace_id: &str,
    id: &str,
) -> Result<Option<GroupRecord>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT workspace_id, id, name, room_id, members, created_at, updated_at
             FROM groups WHERE workspace_id = ?1 AND id = ?2",
        )
        .map_err(|e| e.to_string())?;
    let mut rows = stmt
        .query_map(params![workspace_id, id], row_to_group)
        .map_err(|e| e.to_string())?;
    match rows.next() {
        Some(row) => Ok(Some(row.map_err(|e| e.to_string())?)),
        None => Ok(None),
    }
}

fn row_to_group(r: &rusqlite::Row<'_>) -> rusqlite::Result<GroupRecord> {
    let members_json: String = r.get(4)?;
    Ok(GroupRecord {
        workspace_id: r.get(0)?,
        id: r.get(1)?,
        name: r.get(2)?,
        room_id: r.get(3)?,
        members: serde_json::from_str(&members_json).unwrap_or_default(),
        created_at: r.get(5)?,
        updated_at: r.get(6)?,
    })
}

fn list_groups(conn: &Connection, workspace_id: &str) -> Result<Vec<GroupRecord>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT workspace_id, id, name, room_id, members, created_at, updated_at
             FROM groups WHERE workspace_id = ?1 ORDER BY updated_at DESC LIMIT 200",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![workspace_id], row_to_group)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

fn insert_group(
    conn: &Connection,
    workspace_id: &str,
    name: &str,
    room_id: &str,
    members: &[GroupMember],
) -> Result<GroupRecord, String> {
    let ts = now_epoch_ms();
    let seq = COMMS_SEQ.fetch_add(1, Ordering::Relaxed);
    let rec = GroupRecord {
        workspace_id: workspace_id.to_string(),
        id: format!("grp-{ts}-{seq}"),
        name: name.to_string(),
        room_id: room_id.to_string(),
        members: members.to_vec(),
        created_at: ts,
        updated_at: ts,
    };
    let members_json = serde_json::to_string(&rec.members).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO groups (workspace_id, id, name, room_id, members, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            rec.workspace_id,
            rec.id,
            rec.name,
            rec.room_id,
            members_json,
            rec.created_at,
            rec.updated_at
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(rec)
}

fn update_group(
    conn: &Connection,
    workspace_id: &str,
    id: &str,
    name: &str,
    room_id: &str,
    members: &[GroupMember],
) -> Result<GroupRecord, String> {
    let mut rec = get_group(conn, workspace_id, id)?
        .ok_or_else(|| format!("group not found: {id}"))?;
    rec.name = name.to_string();
    rec.room_id = room_id.to_string();
    rec.members = members.to_vec();
    rec.updated_at = now_epoch_ms();
    let members_json = serde_json::to_string(&rec.members).map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE groups SET name = ?1, room_id = ?2, members = ?3, updated_at = ?4
         WHERE workspace_id = ?5 AND id = ?6",
        params![
            rec.name,
            rec.room_id,
            members_json,
            rec.updated_at,
            workspace_id,
            id
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(rec)
}

/// Resolves the workspace's relay rooms and AI-team agent ids. Called before
/// taking the comms lock so no two database locks are ever held at once.
fn resolve_group_refs(
    db: State<'_, crate::db::DbState>,
    relay: State<'_, crate::relay::RelayState>,
    workspace_id: &str,
) -> Result<(Vec<String>, Vec<String>), String> {
    let rooms = crate::relay::relay_list_rooms(relay, workspace_id.to_string())?;
    let agents = crate::db::ai_team_list(db, workspace_id.to_string())?
        .into_iter()
        .map(|a| a.id)
        .collect::<Vec<_>>();
    Ok((rooms, agents))
}

#[tauri::command]
pub fn groups_list(
    state: State<'_, CommsDbState>,
    workspace_id: String,
) -> Result<Vec<GroupRecord>, String> {
    if !valid_id(&workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let conn = state.conn.lock().map_err(|_| "comms db lock poisoned")?;
    list_groups(&conn, &workspace_id)
}

#[tauri::command]
pub fn groups_create(
    comms: State<'_, CommsDbState>,
    db: State<'_, crate::db::DbState>,
    relay: State<'_, crate::relay::RelayState>,
    workspace_id: String,
    name: String,
    room_id: String,
    members: Vec<GroupMember>,
) -> Result<GroupRecord, String> {
    if !valid_id(&workspace_id) {
        return Err("invalid workspace_id".to_string());
    }
    let name = clean_group_name(&name)?;
    let (rooms, agents) = resolve_group_refs(db, relay, &workspace_id)?;
    validate_group_room(&rooms, &room_id)?;

    let conn = comms.conn.lock().map_err(|_| "comms db lock poisoned")?;
    let members = validate_group_members(&conn, &workspace_id, &members, &agents)?;
    insert_group(&conn, &workspace_id, &name, &room_id, &members)
}

// Flat argument list mirrors the flat `invoke('groups_update', { ... })` payload
// the other comms commands use; a patch struct would break that consistency.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn groups_update(
    comms: State<'_, CommsDbState>,
    db: State<'_, crate::db::DbState>,
    relay: State<'_, crate::relay::RelayState>,
    workspace_id: String,
    id: String,
    name: Option<String>,
    room_id: Option<String>,
    members: Option<Vec<GroupMember>>,
) -> Result<GroupRecord, String> {
    if !valid_id(&workspace_id) || !valid_id(&id) {
        return Err("invalid workspace_id or group id".to_string());
    }
    let (rooms, agents) = resolve_group_refs(db, relay, &workspace_id)?;

    let conn = comms.conn.lock().map_err(|_| "comms db lock poisoned")?;
    let existing = get_group(&conn, &workspace_id, &id)?
        .ok_or_else(|| format!("group not found: {id}"))?;
    let name = match name {
        Some(v) => clean_group_name(&v)?,
        None => existing.name,
    };
    let room_id = room_id.unwrap_or(existing.room_id);
    validate_group_room(&rooms, &room_id)?;
    let members = match members {
        Some(v) => validate_group_members(&conn, &workspace_id, &v, &agents)?,
        None => existing.members,
    };
    update_group(&conn, &workspace_id, &id, &name, &room_id, &members)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed_person(conn: &Connection, workspace: &str, id: &str) {
        conn.execute(
            "INSERT INTO people (workspace_id, id, name, role, email, channel, updated_at)
             VALUES (?1, ?2, ?3, 'role', '', 'internal', 1)",
            params![workspace, id, id],
        )
        .expect("seed person");
    }

    fn person(id: &str) -> GroupMember {
        GroupMember {
            kind: "person".into(),
            id: id.into(),
        }
    }

    fn agent(id: &str) -> GroupMember {
        GroupMember {
            kind: "agent".into(),
            id: id.into(),
        }
    }

    #[test]
    fn groups_round_trip_and_workspace_isolation() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");
        seed_person(&conn, "company", "ada");

        let members = validate_group_members(
            &conn,
            "company",
            &[person("ada"), agent("atlas")],
            &["atlas".to_string()],
        )
        .expect("valid members");
        let rec = insert_group(&conn, "company", "Core Team", "room-a", &members).expect("insert");

        let in_company = list_groups(&conn, "company").expect("list company");
        assert_eq!(in_company.len(), 1);
        assert_eq!(in_company[0].id, rec.id);
        assert_eq!(in_company[0].name, "Core Team");
        assert_eq!(in_company[0].room_id, "room-a");
        assert_eq!(in_company[0].members.len(), 2);
        assert_eq!(in_company[0].members[0].kind, "person");

        // Personal workspace must not see company's groups.
        assert!(
            list_groups(&conn, "personal").expect("list personal").is_empty(),
            "cross-workspace leak"
        );
        assert!(
            get_group(&conn, "personal", &rec.id)
                .expect("lookup")
                .is_none(),
            "group must not be readable from another workspace"
        );
    }

    #[test]
    fn groups_reject_invalid_members_and_rooms() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");
        seed_person(&conn, "company", "ada");
        seed_person(&conn, "personal", "mallory"); // exists, but other workspace
        let agents = vec!["atlas".to_string()];

        let err = validate_group_members(&conn, "company", &[person("ghost")], &agents)
            .expect_err("unknown person");
        assert!(err.contains("unknown person member: ghost"), "{err}");

        // A member that exists only in another workspace is not valid here.
        let err = validate_group_members(&conn, "company", &[person("mallory")], &agents)
            .expect_err("cross-workspace person");
        assert!(err.contains("unknown person member: mallory"), "{err}");

        let err =
            validate_group_members(&conn, "company", &[agent("nobody")], &agents).expect_err("agent");
        assert!(err.contains("unknown agent member: nobody"), "{err}");

        let err = validate_group_members(
            &conn,
            "company",
            &[GroupMember {
                kind: "robot".into(),
                id: "x1".into(),
            }],
            &agents,
        )
        .expect_err("kind");
        assert!(err.contains("unsupported member kind"), "{err}");

        let err = validate_group_members(&conn, "company", &[person("ada"), person("ada")], &agents)
            .expect_err("duplicate");
        assert!(err.contains("duplicate member: person/ada"), "{err}");

        let too_many = (0..MAX_GROUP_MEMBERS + 1)
            .map(|i| person(&format!("p{i}")))
            .collect::<Vec<_>>();
        let err = validate_group_members(&conn, "company", &too_many, &agents).expect_err("cap");
        assert!(err.contains("at most 64 members"), "{err}");

        // Room must exist in the workspace.
        validate_group_room(&["room-a".to_string()], "room-a").expect("known room");
        let err = validate_group_room(&["room-a".to_string()], "room-b").expect_err("unknown room");
        assert!(err.contains("room not found in workspace: room-b"), "{err}");
        let err = validate_group_room(&["room-a".to_string()], "../escape").expect_err("bad id");
        assert!(err.contains("invalid room_id"), "{err}");

        // A valid member set still round-trips.
        let clean = validate_group_members(&conn, "company", &[person("ada"), agent("atlas")], &agents)
            .expect("valid");
        assert_eq!(clean.len(), 2);
    }

    #[test]
    fn groups_update_rewrites_fields_and_stays_scoped() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");
        seed_person(&conn, "company", "ada");
        seed_person(&conn, "company", "bob");

        let members = validate_group_members(&conn, "company", &[person("ada")], &[]).expect("m");
        let rec = insert_group(&conn, "company", "Old", "room-a", &members).expect("insert");

        let updated_members =
            validate_group_members(&conn, "company", &[person("bob")], &[]).expect("m2");
        let updated =
            update_group(&conn, "company", &rec.id, "New", "room-b", &updated_members).expect("update");
        assert_eq!(updated.name, "New");
        assert_eq!(updated.room_id, "room-b");
        assert_eq!(updated.members.len(), 1);
        assert_eq!(updated.members[0].id, "bob");

        // Update from another workspace must not find the group.
        let err = update_group(&conn, "personal", &rec.id, "X", "room-a", &[])
            .expect_err("cross-workspace update");
        assert!(err.contains("group not found"), "{err}");

        let err = update_group(&conn, "company", "grp-missing", "X", "room-a", &[])
            .expect_err("missing");
        assert!(err.contains("group not found"), "{err}");

        // Unchanged rows stay put for other workspaces.
        let company = list_groups(&conn, "company").expect("list");
        assert_eq!(company.len(), 1);
        assert!(list_groups(&conn, "personal").expect("personal").is_empty());
    }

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
