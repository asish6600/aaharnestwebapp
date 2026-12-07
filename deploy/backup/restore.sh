#!/bin/sh
# Hardened AaharNest backup restore script.
# Usage: restore.sh /var/backups/aaharnest/<TIMESTAMP>
# - Verifies archive integrity before restoring.
# - Passes MONGO_URL via a temporary 0600 --config YAML file (never via CLI args).
# - Restores WITHOUT --drop; existing documents with the same _id are kept.
# - Encrypted env config (env.gpg) is restored separately via gpg -d with your external key/passphrase.
set -eu
umask 077

[ -n "${1:-}" ] || { echo "Usage: restore.sh <backup-dir>" >&2; exit 1; }
SRC="$1"
[ -d "$SRC" ] || { echo "Restore error: backup directory not found: $SRC" >&2; exit 1; }

if [ -n "${AAHARNEST_ENV:-}" ]; then
  ENV_FILE="$AAHARNEST_ENV"
elif [ -f "/home/aaharnest/app/.env" ]; then
  ENV_FILE="/home/aaharnest/app/.env"
else
  ENV_FILE="/home/aaharnest/app/backend/.env"
fi

[ -r "$ENV_FILE" ] || { echo "Restore error: ENV_FILE is not readable." >&2; exit 1; }

read_env_val() {
  key="$1"
  awk -F= -v k="$key" '
    $0 ~ "^[[:space:]]*" k "=" {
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
  ' "$ENV_FILE"
}

MONGO_URL="$(read_env_val MONGO_URL)"
[ -n "$MONGO_URL" ] || { echo "Restore error: MONGO_URL missing in env config." >&2; exit 1; }

STORAGE_ROOT="$(read_env_val STORAGE_LOCAL_ROOT)"
if [ -z "$STORAGE_ROOT" ]; then
  if [ -d "/var/lib/aaharnest/storage" ]; then
    STORAGE_ROOT="/var/lib/aaharnest/storage"
  else
    STORAGE_ROOT="/home/aaharnest/app/server/storage"
  fi
fi

ARCHIVE=""
for candidate in "$SRC"/mongo-*.archive.gz; do
  if [ -f "$candidate" ]; then
    ARCHIVE="$candidate"
    break
  fi
done
[ -n "$ARCHIVE" ] && [ -s "$ARCHIVE" ] || { echo "Restore error: mongo-*.archive.gz not found or empty in $SRC." >&2; exit 1; }

gzip -t "$ARCHIVE"

TMP_MONGO_CFG=""
cleanup() {
  if [ -n "$TMP_MONGO_CFG" ] && [ -e "$TMP_MONGO_CFG" ]; then
    rm -f "$TMP_MONGO_CFG"
  fi
}
trap cleanup EXIT HUP INT TERM

TMP_MONGO_CFG=$(mktemp /tmp/aaharnest-mongorestore.XXXXXX)
chmod 600 "$TMP_MONGO_CFG"
YAML_URI=$(printf '%s' "$MONGO_URL" | sed "s/'/''/g")
printf "uri: '%s'\n" "$YAML_URI" > "$TMP_MONGO_CFG"

mongorestore --config="$TMP_MONGO_CFG" --gzip --archive="$ARCHIVE"
rm -f "$TMP_MONGO_CFG"
TMP_MONGO_CFG=""

if [ -f "$SRC/storage.tar.gz" ]; then
  gzip -t "$SRC/storage.tar.gz"
  tar -tzf "$SRC/storage.tar.gz" >/dev/null
  mkdir -p "$STORAGE_ROOT"
  tar -C "$STORAGE_ROOT" --skip-old-files -xzf "$SRC/storage.tar.gz"
fi

if [ -f "$SRC/env.gpg" ]; then
  echo "Restore note: encrypted environment backup exists at $SRC/env.gpg. Decrypt separately with external key when needed (gpg -d)."
fi

echo "restore finished from $SRC"
