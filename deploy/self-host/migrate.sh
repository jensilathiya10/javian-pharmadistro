#!/usr/bin/env bash
# Applies supabase/migrations/*.sql, in order, to the self-hosted database. Each file runs once, inside its own transaction.
#   bash deploy/self-host/migrate.sh list     # show what would run (no database needed)
#   bash deploy/self-host/migrate.sh          # apply the ones not applied yet
# A file that was already applied but has CHANGED since is an error: after real data exists, never edit an old migration; add a new numbered file.
# It never runs supabase/seed.sql (demo data is never loaded here).
# STATUS: file ordering and the "changed after applied" guard are tested (selftest.sh). Applying to the real Supabase database image is NOT TESTED.
set -euo pipefail
SELFHOST_DIR="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$SELFHOST_DIR/../.." && pwd)"
. "$SELFHOST_DIR/lib.sh"; load_env
DB_CONTAINER="${DB_CONTAINER:-supabase-db}"; DB_USER="${DB_USER:-supabase_admin}"; DB_NAME="${DB_NAME:-postgres}"
MODE="${1:-apply}"
mapfile -t files < <(ls -1 "$ROOT"/supabase/migrations/*.sql | LC_ALL=C sort)
[ "${#files[@]}" -gt 0 ] || die "no migration files found"

if [ "$MODE" = "list" ]; then
  for f in "${files[@]}"; do printf '%s  %s\n' "$(sha256_of "$f" | cut -c1-12)" "$(basename "$f")"; done
  exit 0
fi

docker ps --format '{{.Names}}' | grep -qx "$DB_CONTAINER" || die "database container '$DB_CONTAINER' is not running (start the Supabase stack first)"
psqlc() { docker exec -i "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -q -t -A "$@"; }
psqlc -c "create table if not exists public.javian_migrations (name text primary key, sha256 text not null, applied_at timestamptz not null default now());" >/dev/null
# the tracking table is internal bookkeeping: nobody using the app's API may read or change it
psqlc -c "alter table public.javian_migrations enable row level security;" >/dev/null

applied=0
for f in "${files[@]}"; do
  name="$(basename "$f")"; sum="$(sha256_of "$f")"
  prev="$(psqlc -c "select sha256 from public.javian_migrations where name = '$name';")"
  if [ -n "$prev" ]; then
    [ "$prev" = "$sum" ] || die "$name was applied earlier but the file has CHANGED. Do not edit applied migrations: restore the original or add a new numbered file."
    echo "skip   $name (already applied)"; continue
  fi
  echo "apply  $name"
  { cat "$f"; printf "\ninsert into public.javian_migrations (name, sha256) values ('%s', '%s');\n" "$name" "$sum"; } \
    | docker exec -i "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -q --single-transaction -f - >/dev/null
  applied=$((applied + 1))
done
echo "done: $applied new, $(( ${#files[@]} - applied )) already applied."
