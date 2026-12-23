#!/usr/bin/env sh
# Send a test event to the local KOVA AGENT Rust webhook server.
# Usage: ./send-webhook.sh <hook-id> [--payload <path>] [--body '<json>'] [--url <base-url>]
# Secret is read from KOVA_WEBHOOK_SECRET and is never printed.
set -eu

usage() {
  echo "usage: $0 <hook-id> [--payload <path>] [--body '<json>'] [--url <base-url>]" >&2
}

if [ "$#" -lt 1 ]; then
  usage
  exit 2
fi

HOOK_ID="$1"
shift
PAYLOAD_FILE=""
BODY=""
BASE_URL="${KOVA_WEBHOOK_URL:-http://127.0.0.1:47821}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --payload)
      [ "$#" -ge 2 ] || { usage; exit 2; }
      PAYLOAD_FILE="$2"
      shift 2
      ;;
    --body)
      [ "$#" -ge 2 ] || { usage; exit 2; }
      BODY="$2"
      shift 2
      ;;
    --url)
      [ "$#" -ge 2 ] || { usage; exit 2; }
      BASE_URL="$2"
      shift 2
      ;;
    *)
      echo "unknown argument: $1" >&2
      usage
      exit 2
      ;;
  esac
done

case "$HOOK_ID" in
  ""|*[!A-Za-z0-9_-]*)
    echo "invalid hook id: use 1-128 characters from A-Z a-z 0-9 - _" >&2
    exit 2
    ;;
esac

if [ "${#HOOK_ID}" -gt 128 ]; then
  echo "invalid hook id: maximum length is 128" >&2
  exit 2
fi

SECRET="${KOVA_WEBHOOK_SECRET:-}"
if [ -z "$SECRET" ]; then
  echo "missing secret: set KOVA_WEBHOOK_SECRET" >&2
  exit 2
fi

if [ -n "$PAYLOAD_FILE" ]; then
  if [ ! -f "$PAYLOAD_FILE" ]; then
    echo "payload file not found: $PAYLOAD_FILE" >&2
    exit 2
  fi
  BODY="$(cat "$PAYLOAD_FILE")"
fi

if [ -z "$BODY" ]; then
  BODY="{}"
fi

URL="${BASE_URL%/}/hooks/${HOOK_ID}"
TMP_BODY="$(mktemp)"
trap 'rm -f "$TMP_BODY"' EXIT

STATUS="$(curl -sS -o "$TMP_BODY" -w '%{http_code}' -X POST "$URL" \
  -H "Content-Type: application/json" \
  -H "x-md-webhook-secret: $SECRET" \
  --data-binary "$BODY" || true)"

if [ -z "$STATUS" ] || [ "$STATUS" = "000" ]; then
  echo "HTTP no-response (is the KOVA webhook server running at $BASE_URL?)" >&2
  exit 1
fi

printf 'HTTP %s ' "$STATUS"
cat "$TMP_BODY"
printf '\n'

case "$STATUS" in
  2*) exit 0 ;;
  *) exit 1 ;;
esac
