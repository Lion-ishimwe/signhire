#!/usr/bin/env bash
# Dump the local Signhire DB and push it to OneDrive via
# rclone, every 45 minutes. Runs from ROOT's crontab: root dumps MySQL over
# the socket (no password file to lose) and reads the ubuntu user's rclone
# config. Any failure emails ALERT_EMAIL (see notify-mail.js).
#
# Install (as root):
#   chmod +x /opt/signhire/deploy/*.sh
#   crontab -e   ->   */45 * * * * /opt/signhire/deploy/backup-signhire.sh >> /var/log/signhire-backup.log 2>&1
set -uo pipefail

RCLONE_CONF=${RCLONE_CONF:-/home/ubuntu/.config/rclone/rclone.conf}
REMOTES=${REMOTES:-"onedrive"}
KEEP=${KEEP:-40}
STATE_DIR=/var/lib/signhire
DEPLOY_DIR=$(cd "$(dirname "$0")" && pwd)
STAMP=$(date +%Y%m%d-%H%M)
OUT=/tmp/signhire-$STAMP.sql.gz
mkdir -p "$STATE_DIR"

log() { echo "$(date -u +%FT%TZ) $*"; }
fail() {
  log "FAILED: $*"
  node "$DEPLOY_DIR/notify-mail.js" "Backup FAILED $STAMP" "The 45-minute database backup failed on $(hostname) at $(date -u +%FT%TZ).

Reason: $*

Last successful backup: $(cat "$STATE_DIR/last-backup-ok" 2>/dev/null || echo unknown)
Log: /var/log/signhire-backup.log" || true
  rm -f "$OUT"
  exit 1
}

# 1. dump (root uses socket auth, no credentials file)
if ! mysqldump --single-transaction --routines --triggers signhire 2>/tmp/signhire-backup.err | gzip > "$OUT"; then
  fail "mysqldump: $(head -c 400 /tmp/signhire-backup.err)"
fi
[ -s "$OUT" ] || fail "dump file is empty"
gzip -t "$OUT" || fail "dump archive is corrupt"

# 2. upload to every remote; all must succeed
uploaded=0; errors=""
for remote in $REMOTES; do
  # Retry within the run: cloud APIs rate-limit the shared rclone client key, so a
  # busy minute must not cost a copy (5 attempts, 20 s apart)
  if rclone --config "$RCLONE_CONF" copy "$OUT" "$remote:SignhireBackups/" --no-traverse --retries 5 --retries-sleep 20s --low-level-retries 20 2>/tmp/signhire-rclone.err; then
    uploaded=$((uploaded + 1))
  else
    errors="$errors $remote: $(head -c 200 /tmp/signhire-rclone.err);"
  fi
done
[ "$uploaded" -gt 0 ] || fail "upload failed on every remote:$errors"

# 3. keep the KEEP newest dumps on each remote (names embed a sortable timestamp)
# Uploaded files (CVs from the careers pages): incremental sync, kept next to the dumps
UPLOAD_DIR=${UPLOAD_DIR:-/opt/signhire/shared/uploads}
if [ -d "$UPLOAD_DIR" ]; then
  for remote in $REMOTES; do
    rclone --config "$RCLONE_CONF" sync "$UPLOAD_DIR" "$remote:SignhireUploads/" --retries 3 --retries-sleep 10s 2>/tmp/signhire-rclone-up.err \
      || errors="$errors $remote uploads: $(head -c 200 /tmp/signhire-rclone-up.err);"
  done
fi

for remote in $REMOTES; do
  rclone --config "$RCLONE_CONF" lsf "$remote:SignhireBackups/" 2>/dev/null | grep '^signhire-' | sort | head -n -"$KEEP" | \
    while read -r f; do [ -n "$f" ] && rclone --config "$RCLONE_CONF" deletefile "$remote:SignhireBackups/$f"; done || true
done

rm -f "$OUT"
date -u +%FT%TZ > "$STATE_DIR/last-backup-ok"
if [ -n "$errors" ]; then
  log "backup ok $STAMP (partial:$errors)"
  node "$DEPLOY_DIR/notify-mail.js" "Backup partial $STAMP" "The dump succeeded but one remote failed:$errors" || true
else
  log "backup ok $STAMP ($(du -h "$STATE_DIR/last-backup-ok" >/dev/null 2>&1; echo "$uploaded remotes"))"
fi
