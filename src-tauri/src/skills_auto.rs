//! Self-Writing Skills Engine (inspired by Hermes Agent + Harness²).
//!
//! Promotes repeated winning Harness² reflections into reusable, progressive-
//! disclosure `SKILL.md` drafts compatible with `agentskills.io`. Strictly
//! sanitizes domain slugs and never overwrites existing skills unless explicitly
//! requested.

use crate::governor::{search_reflections_internal, ReflectionEntry};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;

const MAX_DRAFT_LESSONS: usize = 12;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SkillDraft {
    pub slug: String,
    pub domain: String,
    pub win_count: usize,
    pub relative_path: String,
    pub markdown: String,
    /// Provenance of the lessons behind this draft. Reflections are currently
    /// drawn from the *global* reflection store (up to 200 entries) with no
    /// workspace/repository filter, so users must review before exporting into a
    /// trusted repository. See issue #231.
    pub provenance: String,
}

fn sanitize_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= 48 {
            break;
        }
    }
    let trimmed = out.trim_end_matches('-').to_string();
    if trimmed.is_empty() {
        "general".to_string()
    } else {
        trimmed
    }
}

fn is_winning_outcome(outcome: &str) -> bool {
    let lc = outcome.trim().to_ascii_lowercase();
    matches!(
        lc.as_str(),
        "win" | "fixed" | "pass" | "passed" | "learned" | "ok"
    )
}

pub fn render_skill_markdown(slug: &str, domain: &str, lessons: &[String]) -> String {
    let mut md = format!(
        "---\n\
         name: kova-{slug}\n\
         description: Proven {domain} playbook auto-promoted from {count} winning KOVA AGENT Harness² reflection(s). Load when working on {domain} tasks.\n\
         ---\n\n\
         # {domain} Playbook\n\n\
         > Auto-drafted from repeated winning reflections. Review and refine before merging.\n\n\
         ## Verified Lessons\n",
        count = lessons.len()
    );
    for lesson in lessons {
        let clean = lesson.replace(['\r', '\n'], " ");
        md.push_str(&format!("- {clean}\n"));
    }
    md
}

/// Groups winning Harness² reflections by sanitized domain slug and returns
/// progressive-disclosure `SKILL.md` drafts for every domain meeting `min_wins`.
pub fn draft_skill_candidates(entries: &[ReflectionEntry], min_wins: usize) -> Vec<SkillDraft> {
    let threshold = min_wins.max(1);
    let mut grouped: BTreeMap<String, (String, Vec<String>)> = BTreeMap::new();
    for entry in entries {
        if !is_winning_outcome(&entry.outcome) {
            continue;
        }
        let lesson = entry.lesson.trim();
        if lesson.is_empty() {
            continue;
        }
        let domain_label = if entry.domain.trim().is_empty() {
            "general"
        } else {
            entry.domain.trim()
        };
        let slug = sanitize_slug(domain_label);
        let slot = grouped
            .entry(slug)
            .or_insert_with(|| (domain_label.to_string(), Vec::new()));
        if slot.1.len() < MAX_DRAFT_LESSONS
            && !slot.1.iter().any(|l| l.eq_ignore_ascii_case(lesson))
        {
            slot.1.push(lesson.to_string());
        }
    }

    let mut drafts = Vec::new();
    for (slug, (domain, lessons)) in grouped {
        if lessons.len() >= threshold {
            let markdown = render_skill_markdown(&slug, &domain, &lessons);
            drafts.push(SkillDraft {
                relative_path: format!("skills/auto/{slug}/SKILL.md"),
                slug,
                domain,
                win_count: lessons.len(),
                markdown,
                provenance: format!(
                    "global reflection store ({} winning lesson(s); no workspace/repo filter - review before exporting)",
                    lessons.len()
                ),
            });
        }
    }
    drafts.sort_by(|a, b| {
        b.win_count
            .cmp(&a.win_count)
            .then_with(|| a.slug.cmp(&b.slug))
    });
    drafts
}

/// Skill suggestions are intentionally **global**: `search_reflections_internal`
/// reads the shared reflection store (up to 200 entries) with no workspace or
/// repository filter, so a draft may mix lessons from unrelated projects. Each
/// `SkillDraft` carries a `provenance` string stating this; callers must surface
/// it (and the markdown's lesson list) for user review before writing into a
/// trusted repository. Workspace/repository scoping is tracked as a possible
/// future enhancement (issue #231) and would require a scoped reflection query
/// plus frontend payload coordination.
///
/// When `domain` is `Some`, only reflections from that domain are considered,
/// enabling auto-selection of the right skill for the current task domain
/// (issue #258 — Agent Skills lane).
pub fn suggest_skills_internal(
    min_wins: usize,
    domain: Option<&str>,
) -> Result<Vec<SkillDraft>, String> {
    let entries = search_reflections_internal(None, domain, 200)?;
    Ok(draft_skill_candidates(&entries, min_wins))
}

/// Scans stored Harness² reflections and suggests reusable `SKILL.md` drafts
/// for domains with repeated winning outcomes (default `min_wins = 2`).
///
/// When `domain` is provided, only reflections from that domain are considered,
/// enabling the agent to auto-select the right skill for the current task domain
/// (issue #258 — Agent Skills lane).
#[tauri::command]
pub fn skills_suggest_from_reflections(
    min_wins: Option<usize>,
    domain: Option<String>,
) -> Result<Vec<SkillDraft>, String> {
    suggest_skills_internal(min_wins.unwrap_or(2), domain.as_deref())
}

/// Writes an auto-drafted skill safely under `<repo_cwd>/skills/auto/<slug>/SKILL.md`.
/// Refuses traversal, rejects symlinks escaping `repo_cwd`, and refuses to
/// overwrite existing files unless `overwrite` is explicitly `true`.
#[tauri::command]
pub fn skills_write_draft(
    repo_cwd: String,
    slug: String,
    markdown: String,
    overwrite: Option<bool>,
) -> Result<String, String> {
    let clean_slug = sanitize_slug(&slug);
    let root = fs::canonicalize(repo_cwd.trim()).map_err(|e| format!("invalid repo_cwd: {e}"))?;
    if !root.is_dir() {
        return Err("repo_cwd is not a directory".to_string());
    }
    if markdown.trim().is_empty() || markdown.len() > 64 * 1024 {
        return Err("skill markdown must be 1..=65536 bytes".to_string());
    }
    let mut dir = root;
    for part in ["skills", "auto", clean_slug.as_str()] {
        dir.push(part);
        match fs::create_dir(&dir) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if !fs::symlink_metadata(&dir)
                    .map_err(|e| e.to_string())?
                    .is_dir()
                {
                    return Err("target skills path is not a directory".to_string());
                }
            }
            Err(e) => return Err(format!("skills mkdir failed: {e}")),
        }
    }
    let target = dir.join("SKILL.md");
    if overwrite.unwrap_or(false) {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let temp = dir.join(format!(".skill-{}-{stamp}.tmp", std::process::id()));
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|e| format!("skill temp file failed: {e}"))?;
        let result = file.write_all(markdown.as_bytes()).and_then(|()| {
            drop(file);
            fs::rename(&temp, &target)
        });
        if let Err(e) = result {
            let _ = fs::remove_file(&temp);
            return Err(format!("skill write failed: {e}"));
        }
    } else {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .map_err(|e| format!("skill file already exists or cannot be created: {e}"))?;
        if let Err(e) = file.write_all(markdown.as_bytes()) {
            drop(file);
            let _ = fs::remove_file(&target);
            return Err(format!("skill write failed: {e}"));
        }
    }
    Ok(format!("skills/auto/{clean_slug}/SKILL.md"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refl(id: &str, domain: &str, outcome: &str, lesson: &str) -> ReflectionEntry {
        ReflectionEntry {
            id: id.into(),
            task_id: format!("t-{id}"),
            agent_id: "kova-worker".into(),
            domain: domain.into(),
            outcome: outcome.into(),
            lesson: lesson.into(),
            created_at: 100,
        }
    }

    #[test]
    fn drafts_only_domains_meeting_min_wins_and_dedups_lessons() {
        let entries = vec![
            refl(
                "1",
                "Rust Backend!",
                "win",
                "Always check exit status of git stash create",
            ),
            refl(
                "2",
                "Rust Backend!",
                "fixed",
                "Always check exit status of git stash create",
            ),
            refl(
                "3",
                "Rust Backend!",
                "passed",
                "Run cargo clippy with -D warnings",
            ),
            refl("4", "CSS Layout", "regression", "Do not use fixed widths"),
            refl("5", "Docs", "win", "Keep README links verified"),
            refl("6", "Docs", "not passed", "Unverified lesson"),
        ];
        let drafts = draft_skill_candidates(&entries, 2);
        assert_eq!(drafts.len(), 1);
        assert_eq!(drafts[0].slug, "rust-backend");
        assert_eq!(drafts[0].win_count, 2);
        assert_eq!(drafts[0].relative_path, "skills/auto/rust-backend/SKILL.md");
        assert!(drafts[0].markdown.contains("name: kova-rust-backend"));
        assert!(drafts[0].markdown.contains("cargo clippy"));
    }

    #[test]
    fn write_draft_sanitizes_slug_and_refuses_silent_overwrite() {
        let dir = std::env::temp_dir().join(format!("kova-skill-draft-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("mkdir");
        let md = render_skill_markdown("rust", "rust", &["Check errors".into()]);

        let rel = skills_write_draft(
            dir.to_string_lossy().to_string(),
            "../../evil/Rust!!".into(),
            md.clone(),
            Some(false),
        )
        .expect("write draft");
        assert_eq!(rel, "skills/auto/evil-rust/SKILL.md");
        assert!(dir.join(&rel).is_file());

        let err = skills_write_draft(
            dir.to_string_lossy().to_string(),
            "../../evil/Rust!!".into(),
            md,
            Some(false),
        )
        .expect_err("must refuse silent overwrite");
        assert!(err.contains("already exists"));
        skills_write_draft(
            dir.to_string_lossy().to_string(),
            "evil-rust".into(),
            "Updated lesson".into(),
            Some(true),
        )
        .expect("explicit overwrite");
        assert_eq!(
            fs::read_to_string(dir.join(&rel)).unwrap(),
            "Updated lesson"
        );
        assert!(skills_write_draft(
            dir.to_string_lossy().to_string(),
            "invalid".into(),
            " ".into(),
            Some(false),
        )
        .is_err());
        assert!(!dir.join("skills/auto/invalid").exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
