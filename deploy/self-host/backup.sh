#!/usr/bin/env bash
# Encrypted backup of the whole database (and, if configured, the stored invoice PDFs).
#   bash deploy/self-host/backup.sh
# Schedule it daily (Linux: cron; Windows: Task Scheduler running Git Bash). It exits NON-ZERO on any failure and writes backups/last_backup_status.txt.
# STATUS: the encryption, naming, checksums and retention are tested (selftest.sh). The pg_dump step needs the running Supabase database container and is NOT TESTED yet.
set -euo pipefail
SELFHOST_DIR="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$SELFHOST_DIR/../.." && pwd)"
. "$SELFHOST_DIR/lib.sh"; load_env
DB_CONTAINER="${DB_CONTAINER:-supabase-db}"; DB_USER="${DB_USER:-supabase_admin}"; DB_NAME="${DB_NAME:-postgres}"
BACKUP_DIR="${BACKUP_DIR:-$ROOT/deploy/self-host/backups}"; mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR" 2>/dev/null || true
STATUS="$BACKUP_DIR/last_backup_status.txt"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"; out="$BACKUP_DIR/javian-$stamp.dump.enc"

fail() { echo "FAILED $stamp: $*" | tee "$STATUS" >&2; rm -f "$out" "$BACKUP_DIR/javian-$stamp.storage.tar.enc" "$BACKUP_DIR/javian-$stamp.sha256"; exit 1; }
trap 'fail "unexpected error on line $LINENO"' ERR

require_passphrase
docker ps --format '{{.Names}}' | grep -qx "$DB_CONTAINER" || fail "database container '$DB_CONTAINER' is not running"

# 1. database -> encrypted file (custom format, so pg_restore can pick parts and run in parallel)
docker exec "$DB_CONTAINER" pg_dump -U "$DB_USER" -d "$DB_NAME" --format=custom | encrypt_stream > "$out"
[ -s "$out" ] || fail "the backup file is empty"

# 2. prove the file can be opened and read BEFORE we trust it
decrypt_stream < "$out" | docker exec -i "$DB_CONTAINER" pg_restore --list > /dev/null || fail "the new backup could not be read back (wrong passphrase or corrupt dump)"

# 3. stored files (invoice PDFs), if a folder was configured
if [ -n "${STORAGE_DIR:-}" ] && [ -d "$STORAGE_DIR" ]; then
  tar -C "$STORAGE_DIR" -cf - . | encrypt_stream > "$BACKUP_DIR/javian-$stamp.storage.tar.enc"
fi

# 4. checksums, retention, status
( cd "$BACKUP_DIR" && sha256sum "javian-$stamp".*enc > "javian-$stamp.sha256" )
prune_backups "$BACKUP_DIR"
trap - ERR
echo "OK $stamp $(basename "$out") $(du -h "$out" | cut -f1)" | tee "$STATUS"
