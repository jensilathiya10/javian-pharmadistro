#!/usr/bin/env bash
# Exit code 1 if the last backup failed or is older than MAX_AGE_HOURS (default 26). Run it from the scheduler a few hours after the backup.
# Show the result somewhere you will actually see it (scheduler history, an email-sending wrapper you already have, or just run it every morning).
set -euo pipefail
SELFHOST_DIR="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$SELFHOST_DIR/../.." && pwd)"
. "$SELFHOST_DIR/lib.sh"; load_env
BACKUP_DIR="${BACKUP_DIR:-$ROOT/deploy/self-host/backups}"; MAX="${MAX_AGE_HOURS:-26}"
st="$BACKUP_DIR/last_backup_status.txt"
[ -f "$st" ] || { echo "ALERT: no backup has ever been recorded in $BACKUP_DIR"; exit 1; }
head -c 2 "$st" | grep -q "OK" || { echo "ALERT: the last backup FAILED: $(cat "$st")"; exit 1; }
age_h=$(( ( $(date -u +%s) - $(date -u -r "$st" +%s) ) / 3600 ))
[ "$age_h" -le "$MAX" ] || { echo "ALERT: the last successful backup is $age_h hours old (limit $MAX)"; exit 1; }
echo "backup OK ($age_h hours old): $(cat "$st")"
