#!/usr/bin/env bash
# Read-only PR review digest grouped by lane label and CI status.
# Never comments, approves, merges, or pushes.
set -euo pipefail

REPO="${KOVA_REPO:-Ahnaf-Code55/KOVA-AGENT}"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

gh pr list --repo "$REPO" --state open --limit 200 \
  --json number,title,author,isDraft,reviewDecision,labels,updatedAt,mergeable,statusCheckRollup \
  > "$TMP"

echo "# PR review digest — $REPO — $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "Open PRs: $(jq length "$TMP")"
echo

LANES="$(jq -r '[.[] | .labels[]?.name | select(startswith("lane:"))] | unique | .[]' "$TMP" | sort)"
if [ -n "$LANES" ]; then
  while IFS= read -r lane; do
    [ -n "$lane" ] || continue
    echo "## $lane"
    jq -r --arg lane "$lane" '
      [ .[] | select(any(.labels[]?; .name == $lane)) ] | sort_by(.number)
      | if length == 0 then "  (none)" else
          .[] | "  #\(.number) [\(if .isDraft then "draft" else "open" end)] \(.title) — @\(.author.login) — review=\(if .reviewDecision == "" then "none" else .reviewDecision end) — mergeable=\(.mergeable // "unknown")"
        end' "$TMP"
    echo
  done <<<"$LANES"
fi

echo "## unlabeled"
jq -r '
  [ .[] | select(([.labels[]?.name | select(startswith("lane:"))] | length) == 0) ] | sort_by(.number)
  | if length == 0 then "  (none)" else
      .[] | "  #\(.number) [\(if .isDraft then "draft" else "open" end)] \(.title) — @\(.author.login) — review=\(if .reviewDecision == "" then "none" else .reviewDecision end) — mergeable=\(.mergeable // "unknown")"
    end' "$TMP"
echo

echo "## CI status"
jq -r '
  [ .[] | {
      number,
      title,
      ci: (if (.statusCheckRollup | length) == 0 then "no-checks"
           elif any(.statusCheckRollup[]; (.conclusion // .state // "") as $s
             | ($s == "FAILURE" or $s == "ERROR" or $s == "TIMED_OUT" or $s == "CANCELLED" or $s == "STARTUP_FAILURE" or $s == "ACTION_REQUIRED")) then "failing"
           elif any(.statusCheckRollup[]; (.status // .state // "") as $s
             | ($s == "IN_PROGRESS" or $s == "QUEUED" or $s == "PENDING" or $s == "EXPECTED")) then "pending"
           else "passing" end)
    }]
  | sort_by(.number) | .[]
  | "  #\(.number) \(.ci) — \(.title)"' "$TMP"
