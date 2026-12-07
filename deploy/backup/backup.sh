#!/bin/sh
# Hardened nightly AaharNest backup:
# - Uses a temporary 0600 mongodump --config YAML file so DB credentials never appear in ps / CLI args.
# - Never places plaintext .env files inside backup archives.
# - Optionally encrypts .env using GPG (BACKUP_GPG_RECIPIENT or BACKUP_PASSPHRASE_FILE stored outside BACKUP_DIR).
# - Verifies generated archive integrity before retaining.
set -eu
umask 077

BACKUP_DIR="${BACKUP_DIR:-/var/backups/aaharnest}"
if [ -n "${AAHARNEST_ENV:-}" ]; then
  ENV_FILE="$AAHARNEST_ENV"
elif [ -f "/home/aaharnest/app/.env" ]; then
  ENV_FILE="/home/aaharnest/app/.env"
else
  ENV_FILE="/home/aaharnest/app/backend/.env"
fi

[ -r "$ENV_FILE" ] || { echo "Backup error: ENV_FILE is not readable." >&2; exit 1; }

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

STORAGE_ROOT="$(read_env_val STORAGE_LOCAL_ROOT)"
if [ -z "$STORAGE_ROOT" ]; then
  if [ -d "/var/lib/aaharnest/storage" ]; then
    STORAGE_ROOT="/var/lib/aaharnest/storage"
  else
    STORAGE_ROOT="/home/aaharnest/app/server/storage"
  fi
fi

MONGO_URL="$(read_env_val MONGO_URL)"
DB_NAME="$(read_env_val DB_NAME)"
[ -n "$MONGO_URL" ] || { echo "Backup error: MONGO_URL missing in env config." >&2; exit 1; }
[ -n "$DB_NAME" ] || { echo "Backup error: DB_NAME missing in env config." >&2; exit 1; }

TS=$(date -u +%Y%m%dT%H%M%SZ)
DEST="$BACKUP_DIR/$TS"
TMP_MONGO_CFG=""

cleanup() {
  if [ -n "$TMP_MONGO_CFG" ] && [ -e "$TMP_MONGO_CFG" ]; then
    rm -f "$TMP_MONGO_CFG"
  fi
}
trap cleanup EXIT HUP INT TERM

mkdir -p "$DEST"
chmod 700 "$BACKUP_DIR" "$DEST"

TMP_MONGO_CFG=$(mktemp /tmp/aaharnest-mongodump.XXXXXX)
chmod 600 "$TMP_MONGO_CFG"
# Escape single quotes for safe YAML literal value without passing URI on CLI
YAML_URI=$(printf '%s' "$MONGO_URL" | sed "s/'/''/g")
printf "uri: '%s'\n" "$YAML_URI" > "$TMP_MONGO_CFG"

MONGO_ARCHIVE="$DEST/mongo-$DB_NAME.archive.gz"
mongodump --config="$TMP_MONGO_CFG" --db="$DB_NAME" --gzip --archive="$MONGO_ARCHIVE"
rm -f "$TMP_MONGO_CFG"
TMP_MONGO_CFG=""
chmod 600 "$MONGO_ARCHIVE"

# Verify archive readability before retention
[ -s "$MONGO_ARCHIVE" ] || { echo "Backup error: MongoDB archive is empty." >&2; exit 1; }
gzip -t "$MONGO_ARCHIVE"

if [ -d "$STORAGE_ROOT" ]; then
  STORAGE_ARCHIVE="$DEST/storage.tar.gz"
  tar -C "$STORAGE_ROOT" -czf "$STORAGE_ARCHIVE" .
  chmod 600 "$STORAGE_ARCHIVE"
  gzip -t "$STORAGE_ARCHIVE"
  tar -tzf "$STORAGE_ARCHIVE" >/dev/null
fi

# Never write plaintext .env into backups; use authenticated GPG encryption when external key/passphrase is provided.
if [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
  command -v gpg >/dev/null 2>&1 || { echo "Backup error: gpg is required for BACKUP_GPG_RECIPIENT." >&2; exit 1; }
  gpg --batch --yes --encrypt --recipient "$BACKUP_GPG_RECIPIENT" --output "$DEST/env.gpg" "$ENV_FILE"
  chmod 600 "$DEST/env.gpg"
elif [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then
  command -v gpg >/dev/null 2>&1 || { echo "Backup error: gpg is required for BACKUP_PASSPHRASE_FILE." >&2; exit 1; }
  [ -r "$BACKUP_PASSPHRASE_FILE" ] || { echo "Backup error: BACKUP_PASSPHRASE_FILE is not readable." >&2; exit 1; }
  case "$BACKUP_PASSPHRASE_FILE" in
    "$BACKUP_DIR"/*)
      echo "Backup error: BACKUP_PASSPHRASE_FILE must be stored outside BACKUP_DIR." >&2
      exit 1
      ;;
  esac
  gpg --batch --yes --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 \
    --passphrase-file "$BACKUP_PASSPHRASE_FILE" --output "$DEST/env.gpg" "$ENV_FILE"
  chmod 600 "$DEST/env.gpg"
else
  echo "Backup notice: .env omitted from backup archive (configure BACKUP_PASSPHRASE_FILE or BACKUP_GPG_RECIPIENT for encrypted env backup)." >&2
fi

# Safety invariant check: fail if any unencrypted .env artifact landed in destination
if find "$DEST" -maxdepth 2 -name "*.env" | grep -q .; then
  echo "Backup security error: plaintext .env artifact detected in $DEST." >&2
  rm -f "$DEST"/*.env
  exit 1
fi

find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +
echo "backup ok (verified): $DEST"
