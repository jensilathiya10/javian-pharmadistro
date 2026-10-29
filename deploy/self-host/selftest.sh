#!/usr/bin/env bash
# Tests the parts of the self-host scripts that do NOT need Docker: syntax, encryption round trip, retention, the migration order/listing, and that
# the service key is kept out of the web build helper. Run:  bash deploy/self-host/selftest.sh
set -uo pipefail
SELFHOST_DIR="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$SELFHOST_DIR/../.." && pwd)"
. "$SELFHOST_DIR/lib.sh"
pass=0; failn=0
ok()   { pass=$((pass + 1)); echo "  ok   $1"; }
bad()  { failn=$((failn + 1)); echo "  FAIL $1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT

echo "syntax"
for s in lib backup restore migrate build check-backup-age selftest; do check "$s.sh parses" "bash -n '$SELFHOST_DIR/$s.sh'"; done

echo "encryption"
export BACKUP_PASSPHRASE="a-long-test-passphrase-not-real"
printf 'invoice data %s\n' "$(seq 1 2000 | tr '\n' ' ')" > "$T/plain"
encrypt_stream < "$T/plain" > "$T/enc"
check "encrypted file differs from the original and hides its text" "! grep -q 'invoice data' '$T/enc' && ! cmp -s '$T/plain' '$T/enc'"
check "right passphrase restores the exact bytes" "decrypt_stream < '$T/enc' | cmp -s - '$T/plain'"
check "wrong passphrase does not give the data back" "! (BACKUP_PASSPHRASE='another-wrong-passphrase-123' decrypt_stream < '$T/enc' 2>/dev/null | cmp -s - '$T/plain')"
encrypt_stream < "$T/plain" > "$T/enc2"
check "same data encrypts differently each time (random salt)" "! cmp -s '$T/enc' '$T/enc2'"
( cd "$T" && sha256sum enc > enc.sha256 ); printf 'X' | dd of="$T/enc" bs=1 seek=100 conv=notrunc 2>/dev/null
check "a damaged file fails its checksum" "! (cd '$T' && sha256sum -c enc.sha256 >/dev/null 2>&1)"
check "short passphrase is refused" "! (BACKUP_PASSPHRASE=short; require_passphrase) 2>/dev/null"

echo "retention (today = 2026-10-29)"
D="$T/backups"; mkdir -p "$D"
mk() { : > "$D/javian-$1.dump.enc"; : > "$D/javian-$1.sha256"; }
for d in 29 28 27 26 25 24 23 22 21 20; do mk "202610${d}T020000Z"; mk "202610${d}T140000Z"; done       # two a day for 10 days
for m in 09 08 07 06 05 04 03 02 01; do mk "2026${m}15T020000Z"; done                                      # one a month
mk "20251001T020000Z"; mk "20240101T020000Z"                                                                  # very old
: > "$D/notes.txt"; : > "$D/javian-keepme.txt"
prune_backups "$D" 20261029 > "$T/prune.log"
left() { ls -1 "$D" | grep -c '\.dump\.enc$'; }
check "the newest backup of each of the last 7 days is kept" "[ -f '$D/javian-20261029T140000Z.dump.enc' ] && [ -f '$D/javian-20261023T140000Z.dump.enc' ]"
check "the older duplicate on a recent day is removed" "[ ! -f '$D/javian-20261029T020000Z.dump.enc' ] && [ ! -f '$D/javian-20261027T020000Z.dump.enc' ]"
check "a backup older than a year is removed" "[ ! -f '$D/javian-20240101T020000Z.dump.enc' ]"
check "monthly backups inside the year are kept" "[ -f '$D/javian-20260315T020000Z.dump.enc' ] && [ -f '$D/javian-20260915T020000Z.dump.enc' ]"
check "unrelated files are never touched" "[ -f '$D/notes.txt' ] && [ -f '$D/javian-keepme.txt' ]"
check "its checksum file goes with a removed backup" "[ ! -f '$D/javian-20261029T020000Z.sha256' ]"
check "a sensible number of backups remain (less than the 22 we started with)" "[ \"\$(left)\" -lt 22 ] && [ \"\$(left)\" -gt 10 ]"

echo "migrations"
mapfile -t lst < <(bash "$SELFHOST_DIR/migrate.sh" list | awk '{print $2}')
check "all migration files are listed" "[ ${#lst[@]} -eq \$(ls '$ROOT'/supabase/migrations/*.sql | wc -l) ]"
is_sorted() { local prev=""; for x in "${lst[@]}"; do [[ -z "$prev" || ! "$x" < "$prev" ]] || return 1; prev="$x"; done; }
check "they are listed in numeric order" "is_sorted"
check "the demo seed is never in the list" "! printf '%s\n' '${lst[*]}' | grep -qi seed"
check "the grants file (0009) comes after the tables it grants on" "[ \"\$(printf '%s\n' '${lst[*]}' | tr ' ' '\n' | grep -n 0009_grants | cut -d: -f1)\" -gt \"\$(printf '%s\n' '${lst[*]}' | tr ' ' '\n' | grep -n 0003_ | cut -d: -f1)\" ]"

echo "secrets hygiene"
check ".env.example has only placeholders (no real-looking key or passphrase)" "! grep -E '^(ANON_KEY|SERVICE_ROLE_KEY|BACKUP_PASSPHRASE)=' '$SELFHOST_DIR/.env.example' | grep -vE '=(copy-from-supabase-docker-env)?\$' "
check ".env is git-ignored" "git -C '$ROOT' check-ignore -q deploy/self-host/.env"
check "backups, web and dist folders are git-ignored" "git -C '$ROOT' check-ignore -q deploy/self-host/backups/x && git -C '$ROOT' check-ignore -q deploy/self-host/web/x && git -C '$ROOT' check-ignore -q deploy/self-host/dist/x"
check "the compose file never passes the service key to the web container" "! grep -n 'caddy:' -A22 '$SELFHOST_DIR/docker-compose.yml' | grep -q SERVICE_ROLE"

echo; echo "passed: $pass   failed: $failn"
[ "$failn" -eq 0 ]
