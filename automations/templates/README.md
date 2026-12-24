# Automation Templates — Read-Only Triage Pack

Three safe, read-only templates for daily team automation. They only call `gh ... list` / `git` read commands and print markdown; none of them edit issues, PRs, labels, branches, or files.

| Template | Script | Purpose |
| --- | --- | --- |
| Daily issue triage | [`issue-triage.sh`](issue-triage.sh) | Lists open issues that are unassigned, stale, or labeled blocked/needs-info/waiting. |
| PR review digest | [`pr-review-digest.sh`](pr-review-digest.sh) | Groups open PRs by `lane:*` label and shows review decision, mergeability, and CI status. |
| Stale-branch report | [`stale-branches.sh`](stale-branches.sh) | Reports remote branches merged into `origin/main` and branches with old commits. Report only — never deletes. |

## Requirements

- `bash`, `jq`, `git` (stale-branches also uses `gh` for the stale-PR section).
- GitHub CLI authenticated for `Ahnaf-Code55/KOVA-AGENT`:

```bash
gh auth status
```

## Run

```bash
bash automations/templates/issue-triage.sh
bash automations/templates/pr-review-digest.sh
bash automations/templates/stale-branches.sh
```

Environment overrides:

```bash
KOVA_REPO=Ahnaf-Code55/KOVA-AGENT STALE_DAYS=14 bash automations/templates/issue-triage.sh
BASE_REF=origin/main STALE_DAYS=30 bash automations/templates/stale-branches.sh
```

## Sample output

```text
# Issue triage — Ahnaf-Code55/KOVA-AGENT — 2026-12-25T00:00:00Z
Open issues: 12

## Unassigned
  #58 Improve README quickstart (updated 2026-12-20T10:15:00Z)

## Stale (no update in 14+ days)
  #41 Windows tray icon missing on first launch (updated 2026-11-30T08:00:00Z)

## Blocked (label blocked / needs-info / waiting)
  #63 Waiting for provider quota (labels: needs-info)
```

```text
# PR review digest — Ahnaf-Code55/KOVA-AGENT — 2026-12-25T00:00:00Z
Open PRs: 4

## lane:frontend
  #129 [open] fix(frontend): rahat bug cleanup (#126, #127, #128) — @Ahnaf-Code55 — review=none — mergeable=MERGEABLE

## unlabeled
  (none)

## CI status
  #129 passing — fix(frontend): rahat bug cleanup (#126, #127, #128)
```

```text
# Stale branch report — 2026-12-25T00:00:00Z
Base: origin/main · stale threshold: 30 days · report only (no deletions)

## Merged into origin/main
  origin/fix/rahat-frontend-bugs-126-127-128

## Stale (last commit older than 30 days)
  (none)

## Open PRs not updated in 30+ days
  (none)
```

## Scheduling

- **Linux/macOS cron (weekday mornings; run from inside the git clone):**

```cron
0 9 * * 1-5 cd /path/to/KOVA-AGENT && bash automations/templates/issue-triage.sh >> ~/kova-triage.log 2>&1
15 9 * * 1-5 cd /path/to/KOVA-AGENT && bash automations/templates/pr-review-digest.sh >> ~/kova-pr-digest.log 2>&1
30 9 * * 1 cd /path/to/KOVA-AGENT && bash automations/templates/stale-branches.sh >> ~/kova-stale-branches.log 2>&1
```

`stale-branches.sh` must run with the working directory inside the KOVA-AGENT git checkout (it reads remote-tracking refs and runs `git fetch` to refresh `refs/remotes/origin/*`; if the fetch fails it warns and uses cached refs).

- **KOVA routines:** add an enabled routine in `automations/routines.example.json` (see [`../ROUTINES.md`](../ROUTINES.md)); the backend emits `routine:tick` and a host runs the chosen script.

## Safety

- No repo/GitHub data is modified: `gh issue list`, `gh pr list`, `git branch -r --merged`, `git for-each-ref`. `stale-branches.sh` runs `git fetch` only to refresh local remote-tracking refs.
- There are no delete, close, merge, label-edit, or push commands in these scripts.
