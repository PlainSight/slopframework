#!/usr/bin/env bash
# Build and copy to a VM over SSH, then restart the services.
#   deploy/deploy.sh user@host [/srv/slop]
# The remote user needs write access to the install root. nginx config is
# copied into ROOT/nginx; install it once as described in deploy/nginx.conf.
set -euo pipefail
HOST="${1:?usage: deploy.sh user@host [root]}"
ROOT="${2:-/srv/slop}"
cd "$(dirname "$0")/.."
deploy/build.sh "$ROOT"
ssh "$HOST" "mkdir -p '$ROOT'"
if command -v rsync >/dev/null; then
  # --delete keeps data/ and logs/ because they are excluded.
  rsync -az --delete --exclude data/ --exclude logs/ --exclude run/ dist/ "$HOST:$ROOT/"
else
  scp -rq dist/. "$HOST:$ROOT/"
fi
ssh "$HOST" "'$ROOT/start.sh' restart && (sudo -n nginx -t 2>/dev/null && sudo -n systemctl reload nginx 2>/dev/null || echo 'reload nginx manually if its config changed')"
echo "deployed to $HOST:$ROOT"
