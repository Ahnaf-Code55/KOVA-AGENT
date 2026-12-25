//! Natural-Language Routine Scheduler (vs Hermes).
//!
//! Converts human-readable schedules (`"every 15m"`, `"every 2h"`,
//! `"daily at 09:00"`, `"weekdays at 08:30"`, `"weekly on monday 10:00"`) into
//! deterministic structured schedules with next-run calculation, pause/resume
//! toggles, and Relay/Activity-Center delivery targets.

use crate::util::{hive_root, now_epoch_ms, read_json_capped, write_json_atomic};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;

const MAX_SCHEDULES_BYTES: u64 = 512 * 1024;
const MAX_SCHEDULES: usize = 64;

#[derive(Default)]
pub struct SchedulerLock(pub Mutex<()>);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParsedSchedule {
    pub raw: String,
    pub kind: String, // interval | daily | weekdays | weekly
    pub interval_secs: Option<u64>,
    pub hour: Option<u8>,
    pub minute: Option<u8>,
    pub weekday: Option<String>,
    pub summary: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledMission {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub schedule: ParsedSchedule,
    pub target: String, // relay:<room> | notification | job_queue
    pub paused: bool,
    pub next_run_ms: u64,
    pub updated_at: u64,
}

fn parse_hhmm(raw: &str) -> Result<(u8, u8), String> {
    let (h_s, m_s) = raw
        .trim()
        .split_once(':')
        .ok_or_else(|| format!("expected HH:MM time, got '{raw}'"))?;
    let h: u8 = h_s
        .trim()
        .parse()
        .map_err(|_| format!("invalid hour in '{raw}'"))?;
    let m: u8 = m_s
        .trim()
        .parse()
        .map_err(|_| format!("invalid minute in '{raw}'"))?;
    if h >= 24 || m >= 60 {
        return Err(format!("time out of range in '{raw}'"));
    }
    Ok((h, m))
}

pub fn parse_natural_schedule(input: &str) -> Result<ParsedSchedule, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return Err("schedule must be 1..=80 chars".to_string());
    }
    let lc = trimmed.to_ascii_lowercase();

    if let Some(rest) = lc.strip_prefix("every ") {
        let rest = rest.trim();
        let (num_str, mult) = if let Some(n) = rest.strip_suffix("minutes").or_else(|| rest.strip_suffix("min")).or_else(|| rest.strip_suffix('m')) {
            (n.trim(), 60u64)
        } else if let Some(n) = rest.strip_suffix("hours").or_else(|| rest.strip_suffix("hour")).or_else(|| rest.strip_suffix('h')) {
            (n.trim(), 3600u64)
        } else if let Some(n) = rest.strip_suffix("days").or_else(|| rest.strip_suffix("day")).or_else(|| rest.strip_suffix('d')) {
            (n.trim(), 86_400u64)
        } else {
            return Err(format!("unsupported interval unit in '{trimmed}' (use m, h, or d)"));
        };
        let qty: u64 = num_str
            .parse()
            .map_err(|_| format!("invalid interval number in '{trimmed}'"))?;
        if qty == 0 || qty > 365 {
            return Err("interval quantity must be 1..=365".to_string());
        }
        let secs = qty.saturating_mul(mult).max(60);
        return Ok(ParsedSchedule {
            raw: trimmed.to_string(),
            kind: "interval".to_string(),
            interval_secs: Some(secs),
            hour: None,
            minute: None,
            weekday: None,
            summary: format!("Every {secs}s"),
        });
    }

    if let Some(rest) = lc.strip_prefix("daily at ") {
        let (h, m) = parse_hhmm(rest)?;
        return Ok(ParsedSchedule {
            raw: trimmed.to_string(),
            kind: "daily".to_string(),
            interval_secs: Some(86_400),
            hour: Some(h),
            minute: Some(m),
            weekday: None,
            summary: format!("Daily at {h:02}:{m:02} UTC"),
        });
    }

    if let Some(rest) = lc.strip_prefix("weekdays at ") {
        let (h, m) = parse_hhmm(rest)?;
        return Ok(ParsedSchedule {
            raw: trimmed.to_string(),
            kind: "weekdays".to_string(),
            interval_secs: Some(86_400),
            hour: Some(h),
            minute: Some(m),
            weekday: None,
            summary: format!("Weekdays at {h:02}:{m:02} UTC"),
        });
    }

    if let Some(rest) = lc.strip_prefix("weekly on ") {
        let parts: Vec<&str> = rest.split_whitespace().collect();
        if parts.len() < 2 {
            return Err("expected 'weekly on <weekday> HH:MM'".to_string());
        }
        let day = parts[0];
        let valid_days = [
            "monday",
            "tuesday",
            "wednesday",
            "thursday",
            "friday",
            "saturday",
            "sunday",
        ];
        if !valid_days.contains(&day) {
            return Err(format!("invalid weekday '{day}'"));
        }
        let (h, m) = parse_hhmm(parts[parts.len() - 1])?;
        return Ok(ParsedSchedule {
            raw: trimmed.to_string(),
            kind: "weekly".to_string(),
            interval_secs: Some(7 * 86_400),
            hour: Some(h),
            minute: Some(m),
            weekday: Some(day.to_string()),
            summary: format!("Every {day} at {h:02}:{m:02} UTC"),
        });
    }

    Err(format!(
        "unrecognized schedule '{trimmed}' — try 'every 15m', 'every 2h', 'daily at 09:00', 'weekdays at 08:30', or 'weekly on monday 10:00'"
    ))
}

/// Converts Unix days since `1970-01-01` (Thursday = 3) into UTC weekday
/// index where `Monday = 0 .. Sunday = 6`.
fn days_to_weekday(days_since_epoch: u64) -> u64 {
    (days_since_epoch + 3) % 7
}

fn weekday_to_index(day: &str) -> Option<u64> {
    match day {
        "monday" => Some(0),
        "tuesday" => Some(1),
        "wednesday" => Some(2),
        "thursday" => Some(3),
        "friday" => Some(4),
        "saturday" => Some(5),
        "sunday" => Some(6),
        _ => None,
    }
}

/// Deterministic next-run epoch ms estimate (UTC).
/// - `weekdays` advances past Saturday/Sunday.
/// - `weekly` jumps to the next actual requested weekday at `HH:MM` UTC.
pub fn next_run_epoch_ms(sched: &ParsedSchedule, now_ms: u64) -> u64 {
    let day_ms = 86_400_000u64;
    let time_offset =
        (sched.hour.unwrap_or(9) as u64 * 3600 + sched.minute.unwrap_or(0) as u64 * 60) * 1000;
    let day_index = now_ms / day_ms;
    let day_start = day_index * day_ms;

    match sched.kind.as_str() {
        "interval" => now_ms.saturating_add(sched.interval_secs.unwrap_or(900) * 1000),
        "daily" => {
            let mut next = day_start.saturating_add(time_offset);
            if next <= now_ms {
                next = next.saturating_add(day_ms);
            }
            next
        }
        "weekdays" => {
            let mut next_day = day_index;
            let mut next = day_start.saturating_add(time_offset);
            if next <= now_ms {
                next_day += 1;
                next = next.saturating_add(day_ms);
            }
            while days_to_weekday(next_day) >= 5 {
                next_day += 1;
                next = next.saturating_add(day_ms);
            }
            next
        }
        "weekly" => {
            let target_wd = sched
                .weekday
                .as_deref()
                .and_then(weekday_to_index)
                .unwrap_or(0);
            let cur_wd = days_to_weekday(day_index);
            let offset_days = (target_wd + 7 - cur_wd) % 7;
            let mut next = day_start
                .saturating_add(offset_days * day_ms)
                .saturating_add(time_offset);
            if next <= now_ms {
                next = next.saturating_add(7 * day_ms);
            }
            next
        }
        _ => now_ms.saturating_add(900_000),
    }
}

/// Returns all unpaused missions whose `next_run_ms <= now_ms`.
/// When `advance` is `true`, advances each due mission to its next future run.
pub fn collect_due_missions(
    items: &mut [ScheduledMission],
    now_ms: u64,
    advance: bool,
) -> Vec<ScheduledMission> {
    let mut due = Vec::new();
    for m in items.iter_mut() {
        if !m.paused && m.next_run_ms <= now_ms {
            due.push(m.clone());
            if advance {
                m.next_run_ms = next_run_epoch_ms(&m.schedule, now_ms);
                m.updated_at = now_ms;
            }
        }
    }
    due
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn schedules_path() -> Result<PathBuf, String> {
    Ok(hive_root()?.join("schedules.json"))
}

fn read_schedules() -> Result<Vec<ScheduledMission>, String> {
    let path = schedules_path()?;
    let val = read_json_capped(&path, MAX_SCHEDULES_BYTES, json!({ "schedules": [] }))?;
    let arr = val
        .get("schedules")
        .cloned()
        .ok_or_else(|| format!("corrupt {}: missing 'schedules' field", path.display()))?;
    serde_json::from_value(arr).map_err(|e| format!("corrupt schedules.json: {e}"))
}

fn write_schedules(items: &[ScheduledMission]) -> Result<(), String> {
    let path = schedules_path()?;
    let val: Value = json!({ "schedules": items });
    write_json_atomic(&path, &val, MAX_SCHEDULES_BYTES)
}

#[tauri::command]
pub fn scheduler_parse(expression: String) -> Result<ParsedSchedule, String> {
    parse_natural_schedule(&expression)
}

#[tauri::command]
pub fn scheduler_list(lock: State<'_, SchedulerLock>) -> Result<Vec<ScheduledMission>, String> {
    let _g = lock.0.lock().map_err(|_| "scheduler lock poisoned")?;
    read_schedules()
}

#[tauri::command]
pub fn scheduler_upsert(
    lock: State<'_, SchedulerLock>,
    id: String,
    name: String,
    prompt: String,
    expression: String,
    target: Option<String>,
) -> Result<ScheduledMission, String> {
    if !valid_id(&id) {
        return Err("invalid schedule id".to_string());
    }
    let clean_name: String = name.trim().chars().take(80).collect();
    let clean_prompt: String = prompt.trim().chars().take(2000).collect();
    if clean_name.is_empty() || clean_prompt.is_empty() {
        return Err("name and prompt are required".to_string());
    }
    let schedule = parse_natural_schedule(&expression)?;
    let now = now_epoch_ms();
    let mission = ScheduledMission {
        id: id.clone(),
        name: clean_name,
        prompt: clean_prompt,
        next_run_ms: next_run_epoch_ms(&schedule, now),
        schedule,
        target: target
            .map(|s| s.trim().chars().take(64).collect())
            .filter(|s: &String| !s.is_empty())
            .unwrap_or_else(|| "notification".to_string()),
        paused: false,
        updated_at: now,
    };

    let _g = lock.0.lock().map_err(|_| "scheduler lock poisoned")?;
    let mut list = read_schedules()?;
    if let Some(pos) = list.iter().position(|m| m.id == id) {
        list[pos] = mission.clone();
    } else {
        if list.len() >= MAX_SCHEDULES {
            return Err(format!("schedule limit ({MAX_SCHEDULES}) reached"));
        }
        list.push(mission.clone());
    }
    write_schedules(&list)?;
    Ok(mission)
}

#[tauri::command]
pub fn scheduler_toggle(
    lock: State<'_, SchedulerLock>,
    id: String,
    paused: bool,
) -> Result<ScheduledMission, String> {
    let _g = lock.0.lock().map_err(|_| "scheduler lock poisoned")?;
    let mut list = read_schedules()?;
    let mission = list
        .iter_mut()
        .find(|m| m.id == id)
        .ok_or_else(|| format!("schedule '{id}' not found"))?;
    mission.paused = paused;
    mission.updated_at = now_epoch_ms();
    if !paused {
        mission.next_run_ms = next_run_epoch_ms(&mission.schedule, mission.updated_at);
    }
    let updated = mission.clone();
    write_schedules(&list)?;
    Ok(updated)
}

/// Removes one mission by id, returning the removed mission. Unknown ids use
/// the same not-found error shape as `scheduler_toggle` (Issue #219).
fn remove_schedule(
    items: &mut Vec<ScheduledMission>,
    id: &str,
) -> Result<ScheduledMission, String> {
    let pos = items
        .iter()
        .position(|m| m.id == id)
        .ok_or_else(|| format!("schedule '{id}' not found"))?;
    Ok(items.remove(pos))
}

/// Deletes a scheduled mission and persists the updated list (Issue #219).
/// Returns the remaining missions so callers can refresh in one round trip.
#[tauri::command]
pub fn scheduler_delete(
    lock: State<'_, SchedulerLock>,
    id: String,
) -> Result<Vec<ScheduledMission>, String> {
    if !valid_id(&id) {
        return Err("invalid schedule id".to_string());
    }
    let _g = lock.0.lock().map_err(|_| "scheduler lock poisoned")?;
    let mut list = read_schedules()?;
    remove_schedule(&mut list, &id)?;
    write_schedules(&list)?;
    Ok(list)
}

/// Lists unpaused missions due at or before `now_ms` (defaults to current clock).
/// When `advance` is `true`, updates each due mission's `nextRunMs` atomically.
#[tauri::command]
pub fn scheduler_due_missions(
    lock: State<'_, SchedulerLock>,
    now_ms: Option<u64>,
    advance: Option<bool>,
) -> Result<Vec<ScheduledMission>, String> {
    let now = now_ms.unwrap_or_else(now_epoch_ms);
    let should_advance = advance.unwrap_or(false);
    let _g = lock.0.lock().map_err(|_| "scheduler lock poisoned")?;
    let mut list = read_schedules()?;
    let due = collect_due_missions(&mut list, now, should_advance);
    if should_advance && !due.is_empty() {
        write_schedules(&list)?;
    }
    Ok(due)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_interval_daily_weekdays_and_weekly_schedules() {
        let s1 = parse_natural_schedule("every 15m").expect("15m");
        assert_eq!(s1.kind, "interval");
        assert_eq!(s1.interval_secs, Some(900));

        let s2 = parse_natural_schedule("daily at 09:30").expect("daily");
        assert_eq!(s2.kind, "daily");
        assert_eq!((s2.hour, s2.minute), (Some(9), Some(30)));

        let s3 = parse_natural_schedule("weekdays at 08:00").expect("weekdays");
        assert_eq!(s3.kind, "weekdays");

        let s4 = parse_natural_schedule("weekly on monday 10:15").expect("weekly");
        assert_eq!(s4.kind, "weekly");
        assert_eq!(s4.weekday.as_deref(), Some("monday"));

        assert!(parse_natural_schedule("every 0m").is_err());
        assert!(parse_natural_schedule("daily at 25:00").is_err());
        assert!(parse_natural_schedule("whenever").is_err());
    }

    #[test]
    fn next_run_epoch_ms_advances_cleanly_in_future() {
        let day_ms = 86_400_000u64;
        let s = parse_natural_schedule("every 15m").expect("15m");
        assert_eq!(next_run_epoch_ms(&s, 1_000), 901_000);

        let d = parse_natural_schedule("daily at 09:00").expect("daily");
        let day_start = day_ms * 100;
        assert!(next_run_epoch_ms(&d, day_start + 3_600_000) > day_start + 3_600_000);
        assert!(next_run_epoch_ms(&d, day_start + 40_000_000) > day_start + day_ms);
    }

    #[test]
    fn weekdays_skip_weekend_and_weekly_targets_exact_day() {
        let day_ms = 86_400_000u64;
        // Day 0 = Thursday 1970-01-01; day 1 = Friday; day 2 = Sat; day 3 = Sun; day 4 = Mon.
        assert_eq!(days_to_weekday(0), 3);
        assert_eq!(days_to_weekday(1), 4);
        assert_eq!(days_to_weekday(2), 5);
        assert_eq!(days_to_weekday(4), 0);

        let wd = parse_natural_schedule("weekdays at 08:30").expect("weekdays");
        let fri_after = day_ms + 10 * 3_600_000; // Friday 10:00 UTC
        let next_wd = next_run_epoch_ms(&wd, fri_after);
        assert_eq!(next_wd / day_ms, 4, "Friday 10:00 must jump to Monday (day 4)");
        assert_eq!(next_wd % day_ms, (8 * 3600 + 30 * 60) * 1000);

        let sat_early = 2 * day_ms + 3_600_000; // Saturday 01:00 UTC
        assert_eq!(next_run_epoch_ms(&wd, sat_early) / day_ms, 4);

        let wk_wed = parse_natural_schedule("weekly on wednesday 10:00").expect("weekly");
        let thu_0900 = 9 * 3_600_000; // Thursday 09:00 UTC -> next Wed is day 6
        assert_eq!(next_run_epoch_ms(&wk_wed, thu_0900) / day_ms, 6);
        let thu_exact_wed = 6 * day_ms + 10 * 3_600_000; // Wed 10:00 exact -> +7 days (day 13)
        assert_eq!(next_run_epoch_ms(&wk_wed, thu_exact_wed) / day_ms, 13);
    }

    #[test]
    fn weekdays_from_saturday_and_sunday_land_on_monday() {
        // Issue #199 completion: the live matrix could only fabricate `now`
        // for due-advance, so weekend starts are pinned here directly.
        let day_ms = 86_400_000u64;
        let at_0830 = (8 * 3600 + 30 * 60) * 1000;
        let wd = parse_natural_schedule("weekdays at 08:30").expect("weekdays");

        // Saturday 10:00 and Sunday 01:00 / 10:00 all land Monday (day 4) 08:30.
        for now_ms in [
            2 * day_ms + 10 * 3_600_000, // Sat 10:00
            3 * day_ms + 3_600_000,      // Sun 01:00
            3 * day_ms + 10 * 3_600_000, // Sun 10:00
        ] {
            let next = next_run_epoch_ms(&wd, now_ms);
            assert_eq!(next / day_ms, 4, "weekend start must land on Monday");
            assert_eq!(next % day_ms, at_0830);
        }

        // Friday before 08:30 stays same-day; Monday exact boundary advances to Tuesday.
        let fri_early = day_ms + 7 * 3_600_000; // Friday 07:00
        assert_eq!(next_run_epoch_ms(&wd, fri_early), day_ms + at_0830);
        let mon_exact = 4 * day_ms + at_0830; // Monday 08:30 exactly
        assert_eq!(next_run_epoch_ms(&wd, mon_exact), 5 * day_ms + at_0830);
        let mon_after = 4 * day_ms + 9 * 3_600_000; // Monday 09:00
        assert_eq!(next_run_epoch_ms(&wd, mon_after), 5 * day_ms + at_0830);
    }

    #[test]
    fn collect_due_missions_skips_paused_and_advances() {
        let sched = parse_natural_schedule("every 15m").expect("15m");
        let mut items = vec![
            ScheduledMission {
                id: "m1".to_string(),
                name: "Due".to_string(),
                prompt: "run".to_string(),
                schedule: sched.clone(),
                target: "notification".to_string(),
                paused: false,
                next_run_ms: 1_000,
                updated_at: 0,
            },
            ScheduledMission {
                id: "m2".to_string(),
                name: "Paused".to_string(),
                prompt: "skip".to_string(),
                schedule: sched.clone(),
                target: "notification".to_string(),
                paused: true,
                next_run_ms: 500,
                updated_at: 0,
            },
            ScheduledMission {
                id: "m3".to_string(),
                name: "Future".to_string(),
                prompt: "later".to_string(),
                schedule: sched,
                target: "job_queue".to_string(),
                paused: false,
                next_run_ms: 99_999,
                updated_at: 0,
            },
        ];
        let due = collect_due_missions(&mut items, 2_000, true);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].id, "m1");
        assert_eq!(items[0].next_run_ms, 902_000);
        assert_eq!(items[1].next_run_ms, 500);
        assert_eq!(items[2].next_run_ms, 99_999);
    }

    #[test]
    fn remove_schedule_deletes_existing_and_errors_on_missing() {
        // Issue #219: scheduler_delete removes exactly one mission by id and
        // uses the same not-found error shape as scheduler_toggle.
        let sched = parse_natural_schedule("every 15m").expect("15m");
        let mission = |id: &str| ScheduledMission {
            id: id.to_string(),
            name: id.to_string(),
            prompt: "run".to_string(),
            schedule: sched.clone(),
            target: "notification".to_string(),
            paused: false,
            next_run_ms: 1_000,
            updated_at: 0,
        };
        let mut items = vec![mission("keep-1"), mission("drop-me"), mission("keep-2")];

        let removed = remove_schedule(&mut items, "drop-me").expect("existing id removes");
        assert_eq!(removed.id, "drop-me");
        assert_eq!(
            items.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            vec!["keep-1", "keep-2"]
        );

        let err = remove_schedule(&mut items, "drop-me").expect_err("second delete must fail");
        assert_eq!(err, "schedule 'drop-me' not found");
        assert_eq!(items.len(), 2, "failed delete must not mutate the list");

        // Id validation untouched: scheduler_delete rejects these before lookup.
        assert!(valid_id("qa205-smoke"));
        assert!(!valid_id(""));
        assert!(!valid_id("has space"));
        assert!(!valid_id("slash/id"));
        assert!(!valid_id(&"x".repeat(65)));
    }
}
