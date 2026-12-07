#!/bin/sh
# Dispatch one AaharNest scheduled job to the local API (replaces Emergent webhook-cron).
# Usage: aaharnest-cron.sh <job>   job = seo-monitor | seo-sync | geo-perplexity | payments-expire
# Reads WEBHOOK_CRON_SECRET from .env and passes the bearer header via a temporary 0600 curl config
# so secrets never appear in ps / process command-line arguments.
set -eu
umask 077

[ -n "${1:-}" ] || { echo "Usage: aaharnest-cron.sh <job>" >&2; exit 1; }
JOB="$1"
case "$JOB" in
  seo-monitor|seo-sync|geo-perplexity|payments-expire) ;;
  *) echo "Unknown cron job: $JOB" >&2; exit 1 ;;
esac

if [ -n "${AAHARNEST_ENV:-}" ]; then
  ENV_FILE="$AAHARNEST_ENV"
elif [ -f "/home/aaharnest/app/.env" ]; then
  ENV_FILE="/home/aaharnest/app/.env"
else
  ENV_FILE="/home/aaharnest/app/backend/.env"
fi

[ -r "$ENV_FILE" ] || { echo "Cron error: ENV_FILE is not readable." >&2; exit 1; }

API="${AAHARNEST_API:-http://127.0.0.1:3000}"
SECRET=$(awk -F= '
  $0 ~ "^[[:space:]]*WEBHOOK_CRON_SECRET=" {
    sub(/^[^=]*=/, "", $0)
    sub(/\r$/, "", $0)
    sub(/[[:space:]]+#.*$/, "", $0)
    gsub(/^[[:space:]]+|[[:space:]]+$/, "", $0)
    if ((substr($0, 1, 1) == "\"" && substr($0, length($0), 1) == "\"") ||
        (substr($0, 1, 1) == "\047" && substr($0, length($0), 1) == "\047")) {
      $0 = substr($0, 2, length($0) - 2)
    }
    print $0
    exit
  }
' "$ENV_FILE")

[ -n "$SECRET" ] || { echo "WEBHOOK_CRON_SECRET missing" >&2; exit 1; }

RUN_ID="$JOB-$(date -u +%Y%m%dT%H%M)"
TMP_CURL_CFG=""
cleanup() {
  if [ -n "$TMP_CURL_CFG" ] && [ -e "$TMP_CURL_CFG" ]; then
    rm -f "$TMP_CURL_CFG"
  fi
}
trap cleanup EXIT HUP INT TERM

TMP_CURL_CFG=$(mktemp /tmp/aaharnest-curl.XXXXXX)
chmod 600 "$TMP_CURL_CFG"
printf 'header = "Authorization: Bearer %s"\n' "$SECRET" > "$TMP_CURL_CFG"

curl -fsS -m 30 -X POST "$API/api/cron/$JOB" \
  -K "$TMP_CURL_CFG" \
  -H "X-Webhook-Id: $RUN_ID" \
  -H "Content-Type: application/json" \
  -d "{\"run_id\":\"$RUN_ID\"}" >/dev/null
