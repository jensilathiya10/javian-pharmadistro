#!/usr/bin/env bash
# Shared helpers for the self-host scripts. Source this file; do not run it.

# load deploy/self-host/.env without ever printing it
load_env() {
  local f="${1:-$SELFHOST_DIR/.env}"
  if [ -f "$f" ]; then set -a; . "$f"; set +a; fi
}

die() { echo "ERROR: $*" >&2; exit 1; }

# ---- encryption: AES-256, key from a passphrase (PBKDF2, 200k rounds). Confidentiality only; integrity is checked with sha256 + a restore test.
encrypt_stream() { openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE; }
decrypt_stream() { openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE; }

require_passphrase() {
  [ -n "${BACKUP_PASSPHRASE:-}" ] || die "BACKUP_PASSPHRASE is empty. Set it in deploy/self-host/.env (at least 16 characters) and keep a copy OFFLINE: without it backups cannot be opened."
  [ "${#BACKUP_PASSPHRASE}" -ge 16 ] || die "BACKUP_PASSPHRASE must be at least 16 characters."
}

sha256_of() { sha256sum "$1" | cut -d' ' -f1; }

# Backup file names look like  javian-20261029T020000Z.dump.enc  (UTC). Keep:
#   - the newest backup of each of the last 7 days
#   - the newest backup of each of the last 4 ISO weeks
#   - the newest backup of each of the last 12 months
# and delete the rest. Prints what it deletes. Never touches files that do not match the naming pattern.
prune_backups() {
  local dir="$1" now="${2:-$(date -u +%Y%m%d)}"
  local -A keep=()
  local f base stamp day week month
  local files
  mapfile -t files < <(ls -1 "$dir" 2>/dev/null | grep -E '^javian-[0-9]{8}T[0-9]{6}Z\.dump\.enc$' | sort -r)   # newest first
  local -A seen_day=() seen_week=() seen_month=()
  local now_epoch; now_epoch=$(date -u -d "${now:0:4}-${now:4:2}-${now:6:2}" +%s)
  for base in "${files[@]}"; do
    stamp="${base#javian-}"; stamp="${stamp%%T*}"
    local epoch; epoch=$(date -u -d "${stamp:0:4}-${stamp:4:2}-${stamp:6:2}" +%s)
    local age_days=$(( (now_epoch - epoch) / 86400 ))
    day="$stamp"; week=$(date -u -d "${stamp:0:4}-${stamp:4:2}-${stamp:6:2}" +%G-W%V); month="${stamp:0:6}"
    if [ "$age_days" -lt 7 ]  && [ -z "${seen_day[$day]:-}" ];     then keep[$base]=1; seen_day[$day]=1; fi
    if [ "$age_days" -lt 28 ] && [ -z "${seen_week[$week]:-}" ];   then keep[$base]=1; seen_week[$week]=1; fi
    if [ "$age_days" -lt 366 ] && [ -z "${seen_month[$month]:-}" ]; then keep[$base]=1; seen_month[$month]=1; fi
  done
  for base in "${files[@]}"; do
    if [ -z "${keep[$base]:-}" ]; then
      echo "pruning $base"
      rm -f -- "$dir/$base" "$dir/${base%.dump.enc}.storage.tar.enc" "$dir/${base%.dump.enc}.sha256"
    fi
  done
}
