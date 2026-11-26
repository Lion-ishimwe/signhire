#!/usr/bin/env bash
# Switch the live site to a release (blue/green). Root only.
#
#   switch.sh <release-name>     e.g. switch.sh v3-20260918-1500
#
# Layout:  /opt/signhire/releases/<name>/{api,web}
#          /opt/signhire/current -> releases/<name>      (symlink)
#          /var/www/signhire     -> /opt/signhire/current/web
#          /opt/signhire/shared/.env                      (one env for all)
#
# Steps: repoint the symlink, restart the API, wait for /api/health. If the
# API does not come up healthy within 60 s, switch straight back to the
# previous release and exit 1. Every switch is logged and emailed.
set -uo pipefail
BASE=/opt/signhire
NAME=${1:-}
LOG=/var/log/signhire-switch.log
DEPLOY_DIR=$(cd "$(dirname "$0")" && pwd)
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$LOG"; }

[ -n "$NAME" ] || { echo "usage: switch.sh <release-name>"; ls "$BASE/releases" 2>/dev/null; exit 2; }
[ -d "$BASE/releases/$NAME/api/src" ] && [ -f "$BASE/releases/$NAME/web/index.html" ] || { log "release $NAME is incomplete or missing"; exit 2; }
[ "$(id -u)" = "0" ] || { echo "run as root"; exit 2; }

PREV=$(basename "$(readlink -f "$BASE/current" 2>/dev/null || echo none)")
if [ "$PREV" = "$NAME" ]; then
  log "already on $NAME, restarting API only"
fi

point_to() {
  ln -sfn "$BASE/releases/$1" "$BASE/current.tmp" && mv -Tf "$BASE/current.tmp" "$BASE/current"
  echo "$1" > "$BASE/current-release"
}

healthy() {
  for _ in $(seq 1 30); do
    code=$(curl -s -m 3 -o /dev/null -w "%{http_code}" http://127.0.0.1:4330/api/health)
    [ "$code" = "200" ] && return 0
    sleep 2
  done
  return 1
}

log "switching $PREV -> $NAME (by ${SUDO_USER:-root})"
point_to "$NAME"
systemctl restart signhire-api
if healthy; then
  log "switched to $NAME, API healthy"
  node "$DEPLOY_DIR/notify-mail.js" "Switched to release $NAME" "The live site now runs release $NAME (previously $PREV). API healthy." >/dev/null 2>&1 || true
  exit 0
fi

log "API unhealthy on $NAME, rolling back to $PREV"
journalctl -u signhire-api --since "-2 min" --no-pager | tail -20 >> "$LOG"
if [ "$PREV" != "none" ] && [ -d "$BASE/releases/$PREV" ]; then
  point_to "$PREV"
  systemctl restart signhire-api
  if healthy; then log "rolled back to $PREV, API healthy"; else log "ROLLBACK FAILED: API still unhealthy on $PREV"; fi
fi
node "$DEPLOY_DIR/notify-mail.js" "Switch to $NAME FAILED" "The API did not become healthy on release $NAME; rolled back to $PREV. See $LOG." >/dev/null 2>&1 || true
exit 1
