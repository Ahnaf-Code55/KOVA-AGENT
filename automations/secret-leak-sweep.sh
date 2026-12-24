#!/usr/bin/env bash
# Secret-leak sweep (#139): grep app logs, data dirs, audit JSONL, SQLite DBs and
# build artifacts for a vault canary string. Read-only; exits 1 if any hit is found.
#
# Usage: bash automations/secret-leak-sweep.sh KOVA_CANARY_987654
set -euo pipefail

CANARY="${1:-KOVA_CANARY_987654}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

TARGETS=(
  "$HOME/.local/share/kova-agent"
  "$HOME/.config/kova-agent"
  "$HOME/.cache/kova-agent"
  "$REPO/target/debug"
  "$REPO/target/release"
  "$REPO/evals/evidence"
)

hits=0
checked=0
for t in "${TARGETS[@]}"; do
  [ -e "$t" ] || continue
  # grep -a treats binary files as text so SQLite/audit blobs are covered.
  while IFS= read -r hit; do
    [ -n "$hit" ] || continue
    echo "HIT: $hit"
    hits=$((hits + 1))
  done < <(grep -ral -- "$CANARY" "$t" 2>/dev/null || true)
  checked=$((checked + 1))
done

echo "scanned $checked locations for canary: $CANARY"
if [ "$hits" -gt 0 ]; then
  echo "FAIL: $hits file(s) contain the canary — escalate immediately (#139)"
  exit 1
fi
echo "PASS: zero hits"
