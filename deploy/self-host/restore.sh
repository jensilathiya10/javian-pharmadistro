#!/usr/bin/env bash
# Restore REHEARSAL: opens a backup into a NEW scratch database on the same server and checks it. It never touches the live database.
#   bash deploy/self-host/restore.sh backups/javian-20261029T020000Z.dump.enc
# Real disaster recovery (new machine) uses the same file: bring up a fresh official Supabase stack, run migrate.sh, then pg_restore (see README).
# STATUS: NOT TESTED against a real Supabase database container.
set -euo pipefail
SELFHOST_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SELFHOST_DIR/lib.sh"; load_env
DB_CONTAINER="${DB_CONTAINER:-supabase-db}"; DB_USER="${DB_USER:-supabase_admin}"; LIVE_DB="${DB_NAME:-postgres}"
file="${1:-}"; [ -n "$file" ] && [ -f "$file" ] || die "usage: restore.sh <backup file .dump.enc>"
require_passphrase
base="$(basename "$file")"
sumfile="$(dirname "$file")/${base%.dump.enc}.sha256"
if [ -f "$sumfile" ]; then ( cd "$(dirname "$file")" && grep " $base\$" "$(basename "$sumfile")" | sha256sum -c - ) || die "checksum mismatch: the backup file was changed or damaged"; else echo "note: no .sha256 file next to the backup; skipping the checksum"; fi

scratch="javian_restore_$(date -u +%Y%m%d%H%M%S)"
[ "$scratch" != "$LIVE_DB" ] || die "refusing to restore over the live database"
psqlc() { docker exec -i "$DB_CONTAINER" psql -U "$DB_USER" -v ON_ERROR_STOP=1 -q "$@"; }

echo "Creating scratch database $scratch ..."
psqlc -d "$LIVE_DB" -c "create database \"$scratch\";"
echo "Restoring (this can print harmless messages about Supabase-managed objects) ..."
set +e
decrypt_stream < "$file" | docker exec -i "$DB_CONTAINER" pg_restore -U "$DB_USER" -d "$scratch" --no-owner 2> "$file.restore.log"
rc=$?
set -e
echo "pg_restore finished with exit code $rc; messages saved in $file.restore.log ($(wc -l < "$file.restore.log") lines). READ THEM."
echo "---------- checks on the restored copy ----------"
psqlc -d "$scratch" < "$SELFHOST_DIR/verify-restore.sql"
echo "-------------------------------------------------"
echo "If the numbers match what you expect, the backup is good. Delete the scratch copy when done:"
echo "  docker exec -i $DB_CONTAINER psql -U $DB_USER -d $LIVE_DB -c 'drop database \"$scratch\";'"
