#!/usr/bin/env bash
# Builds what the web server serves (deploy/self-host/web) and the API process (deploy/self-host/dist/api-server.mjs).
#   bash deploy/self-host/build.sh
# Only the BROWSER-SAFE values are given to the web build. The service key is never exported to it.
set -euo pipefail
SELFHOST_DIR="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$SELFHOST_DIR/../.." && pwd)"
. "$SELFHOST_DIR/lib.sh"; load_env
SITE="${SITE_ADDRESS:-localhost}"
case "$SITE" in
  :80)       URL="http://localhost" ;;
  localhost) URL="https://localhost" ;;
  *)         URL="https://$SITE" ;;
esac
[ -n "${ANON_KEY:-}" ] && [ "$ANON_KEY" != "copy-from-supabase-docker-env" ] || die "ANON_KEY is not set in deploy/self-host/.env"
cd "$ROOT"
# Vite only exposes variables that start with VITE_, but we also remove every secret from this process before building, so that
# nothing can slip in by accident (for example through a future config change).
( unset SERVICE_ROLE_KEY META_APP_SECRET WHATSAPP_VERIFY_TOKEN WHATSAPP_ACCESS_TOKEN BACKUP_PASSPHRASE
  export VITE_SUPABASE_URL="$URL" VITE_SUPABASE_PUBLISHABLE_KEY="$ANON_KEY"
  npm run build )
rm -rf "$SELFHOST_DIR/web"; mkdir -p "$SELFHOST_DIR/web"; cp -r dist/. "$SELFHOST_DIR/web/"
npm run selfhost:api
# last line of defence: the server-only key must not appear anywhere in what the browser downloads
if [ -n "${SERVICE_ROLE_KEY:-}" ] && [ "$SERVICE_ROLE_KEY" != "copy-from-supabase-docker-env" ] && grep -rqF -- "$SERVICE_ROLE_KEY" "$SELFHOST_DIR/web"; then
  rm -rf "$SELFHOST_DIR/web"; die "the service key was found in the web build and the build was discarded"
fi
echo "built: web files in deploy/self-host/web, API in deploy/self-host/dist/api-server.mjs"
