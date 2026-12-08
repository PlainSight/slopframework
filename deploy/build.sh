#!/usr/bin/env bash
# Build a deployable dist/ directory:
#   dist/bin/        identity + one binary per game (linux, static)
#   dist/www/        directory page, /lib/slop/ client library, /games/<name>/ client files
#   dist/nginx/      slop.conf + per-game proxy locations
#   dist/games.list  "name port" lines read by start.sh
#   dist/start.sh    process manager for the VM
#
# Usage: deploy/build.sh [ROOT_ON_SERVER]   (default /srv/slop)
#   GOARCH=arm64 deploy/build.sh            for ARM VMs
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="${1:-/srv/slop}"
OUT=dist
export CGO_ENABLED=0 GOOS="${GOOS:-linux}" GOARCH="${GOARCH:-amd64}"

rm -rf "$OUT"
mkdir -p "$OUT/bin" "$OUT/www/lib" "$OUT/www/games" "$OUT/nginx"

echo "building binaries ($GOOS/$GOARCH)"
go build -trimpath -ldflags="-s -w" -o "$OUT/bin/identity" ./cmd/identity
for dir in games/*/; do
  name="$(basename "$dir")"
  if [ -d "cmd/$name" ]; then
    go build -trimpath -ldflags="-s -w" -o "$OUT/bin/$name" "./cmd/$name"
  else
    echo "warning: games/$name has no cmd/$name; no server binary built" >&2
  fi
done

echo "assembling static files"
cp -r web/. "$OUT/www/"
cp -r client/src "$OUT/www/lib/slop"
for dir in games/*/; do
  name="$(basename "$dir")"
  if [ -d "$dir/client" ]; then
    mkdir -p "$OUT/www/games/$name"
    cp -r "$dir/client/." "$OUT/www/games/$name/"
  fi
done

GOOS= GOARCH= go run ./cmd/genconf -root . -out "$OUT"
# tr strips CRs in case of a Windows checkout without .gitattributes applied.
sed "s#__ROOT__#$ROOT#g" deploy/nginx.conf | tr -d '\r' > "$OUT/nginx/slop.conf"
tr -d '\r' < deploy/start.sh > "$OUT/start.sh"
chmod +x "$OUT/start.sh"
echo "done: $OUT/ (install root $ROOT)"
