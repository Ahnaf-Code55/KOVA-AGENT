#!/usr/bin/env bash
# Read-only daily issue triage summary for KOVA AGENT.
# Lists unassigned, stale, and blocked issues. Never edits issues.
set -euo pipefail

REPO="${KOVA_REPO:-Ahnaf-Code55/KOVA-AGENT}"
STALE_DAYS="${STALE_DAYS:-14}"
NOW="${NOW_EPOCH:-$(date -u +%s)}"
CUTOFF=$((NOW - STALE_DAYS * 86400))

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

gh issue list --repo "$REPO" --state open --limit 200 \
  --json number,title,assignees,labels,createdAt,updatedAt \
  > "$TMP"

echo "# Issue triage — $REPO — $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "Open issues: $(jq length "$TMP")"
echo

echo "## Unassigned"
jq -r '
  [ .[] | select((.assignees | length) == 0) ]
  | sort_by(.updatedAt) | reverse
  | if length == 0 then "  (none)" else
      .[] | "  #\(.number) \(.title)  (updated \(.updatedAt))"
    end' "$TMP"
echo

echo "## Stale (no update in ${STALE_DAYS}+ days)"
jq -r --argjson cutoff "$CUTOFF" '
  [ .[] | select((.updatedAt | fromdateiso8601) < $cutoff) ]
  | sort_by(.updatedAt)
  | if length == 0 then "  (none)" else
      .[] | "  #\(.number) \(.title)  (updated \(.updatedAt))"
    end' "$TMP"
echo

echo "## Blocked (label blocked / needs-info / waiting)"
jq -r '
  [ .[] | select(any(.labels[]?; (.name | test("blocked|needs-info|waiting"; "i")))) ]
  | sort_by(.number)
  | if length == 0 then "  (none)" else
      .[] | "  #\(.number) \(.title)  [\([.labels[].name] | join(", "))]"
    end' "$TMP"
