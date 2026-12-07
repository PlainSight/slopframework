#!/usr/bin/env bash
# Process manager for the VM. Lives in the install root (e.g. /srv/slop).
#   ./start.sh start|stop|restart|status
# Data (sqlite databases, identity key) goes in ./data, logs in ./logs.
set -uo pipefail
cd "$(dirname "$0")"
ROOT="$(pwd)"
mkdir -p data logs run

start_one() { # name, command...
  local name="$1"; shift
  if [ -f "run/$name.pid" ] && kill -0 "$(cat "run/$name.pid")" 2>/dev/null; then
    echo "$name already running (pid $(cat "run/$name.pid"))"; return
  fi
  nohup "$@" >>"logs/$name.log" 2>&1 &
  echo $! >"run/$name.pid"
  echo "started $name (pid $!)"
}

stop_one() {
  local name="$1"
  if [ -f "run/$name.pid" ]; then
    local pid; pid="$(cat "run/$name.pid")"
    if kill "$pid" 2>/dev/null; then
      for _ in $(seq 1 50); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
      echo "stopped $name"
    fi
    rm -f "run/$name.pid"
  fi
}

games() { [ -f games.list ] && cat games.list; }

case "${1:-}" in
  start)
    start_one identity "$ROOT/bin/identity" -addr 127.0.0.1:8100 -db data/identity.db -key data/identity.key
    sleep 0.5
    while read -r name port; do
      [ -n "$name" ] || continue
      start_one "$name" "$ROOT/bin/$name" -addr "127.0.0.1:$port" -db "data/$name.db" -identity http://127.0.0.1:8100
    done < <(games)
    ;;
  stop)
    while read -r name _; do [ -n "$name" ] && stop_one "$name"; done < <(games)
    stop_one identity
    ;;
  restart) "$0" stop; "$0" start ;;
  status)
    for f in run/*.pid; do
      [ -e "$f" ] || continue
      n="$(basename "$f" .pid)"
      if kill -0 "$(cat "$f")" 2>/dev/null; then echo "$n: running (pid $(cat "$f"))"; else echo "$n: dead"; fi
    done
    ;;
  *) echo "usage: $0 start|stop|restart|status"; exit 1 ;;
esac
