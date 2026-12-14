#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
case "${1:---open}" in
  --service) exec ./runtime/bin/node app.mjs ;;
  --open)
    url=http://127.0.0.1:17842/
    systemctl --user start streamturn.service
    for _ in {1..30}; do
      if curl --noproxy '*' -fs --max-time 1 -o /dev/null "$url"; then
        exec google-chrome "$url"
      fi
      sleep 0.3
    done
    message="StreamTurn is not ready. Check systemctl --user status streamturn.service and open $url in Chrome."
    printf '%s\n' "$message" >&2
    if command -v notify-send >/dev/null; then notify-send StreamTurn "$message"; fi
    exit 1 ;;
  *) echo 'Usage: bash start.sh [--open|--service]' >&2; exit 2 ;;
esac
