#!/usr/bin/env bash
# Read-only stale-branch and merged-branch report.
# Never deletes or prunes branches.
set -euo pipefail

BASE="${BASE_REF:-origin/main}"
BASE_SHORT="${BASE#origin/}"
STALE_DAYS="${STALE_DAYS:-30}"
REPO="${KOVA_REPO:-Ahnaf-Code55/KOVA-AGENT}"
CUTOFF=$(( $(date -u +%s) - STALE_DAYS * 86400 ))

if ! git fetch --quiet origin 'refs/heads/*:refs/remotes/origin/*'; then
  echo "warning: git fetch failed; using cached remote refs" >&2
fi

echo "# Stale branch report — $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "Base: $BASE · stale threshold: ${STALE_DAYS} days · report only (no deletions)"
echo

echo "## Merged into $BASE"
MERGED="$(git for-each-ref --merged="$BASE" --format='%(refname:short)%09%(symref)' refs/remotes/origin \
  | awk -F '\t' -v base="$BASE" -v short="$BASE_SHORT" '
      $2 != "" { next }
      $1 == base || $1 == "origin/HEAD" || $1 == "origin/master" || $1 == "origin/" short { next }
      $1 != "" { print "  " $1 }')"
if [ -z "$MERGED" ]; then
  echo "  (none)"
else
  echo "$MERGED"
fi
echo

echo "## Stale (last commit older than ${STALE_DAYS} days)"
STALE="$(git for-each-ref --format='%(refname:short)%09%(committerdate:unix)%09%(committerdate:short)%09%(authorname)%09%(symref)' refs/remotes/origin \
  | awk -F '\t' -v cutoff="$CUTOFF" -v base="$BASE" -v short="$BASE_SHORT" '
      $5 != "" { next }
      $1 == base || $1 == "origin/HEAD" || $1 == "origin/master" || $1 == "origin/" short { next }
      $1 != "" && $2 < cutoff { print "  " $1 " — last commit " $3 " by " $4 }')"
if [ -z "$STALE" ]; then
  echo "  (none)"
else
  echo "$STALE"
fi
echo

echo "## Open PRs not updated in ${STALE_DAYS}+ days"
if command -v gh >/dev/null 2>&1; then
  gh pr list --repo "$REPO" --state open --limit 200 --json number,title,headRefName,updatedAt \
    | jq -r --argjson cutoff "$CUTOFF" '
        [ .[] | select((.updatedAt | fromdateiso8601) < $cutoff) ]
        | sort_by(.updatedAt)
        | if length == 0 then "  (none)" else
            .[] | "  #\(.number) \(.headRefName) — updated \(.updatedAt) — \(.title)"
          end'
else
  echo "  (gh CLI not installed)"
fi
