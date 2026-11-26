#!/usr/bin/env bash
# Monthly restore drill: prove the newest cloud backup actually restores.
# Downloads it, loads it into a throwaway database (never the live one),
# counts key tables against production, drops the throwaway DB, emails the
# result. Runs from root's crontab, e.g. the 1st of each month at 03:00 UTC:
#   0 3 1 * * /opt/signhire/deploy/restore-drill.sh >> /var/log/signhire-restore-drill.log 2>&1
set -uo pipefail
DEPLOY_DIR=$(cd "$(dirname "$0")" && pwd)
RCLONE_CONF=${RCLONE_CONF:-/home/ubuntu/.config/rclone/rclone.conf}
DRILL_DB=signhire_restoredrill
TMP=/tmp/signhire-restore-drill
mkdir -p /var/lib/signhire "$TMP"

finish() {
  mysql -e "DROP DATABASE IF EXISTS $DRILL_DB" 2>/dev/null
  rm -rf "$TMP"
}
fail() {
  finish
  echo "$(date -u +%FT%TZ) FAILED: $*"
  node "$DEPLOY_DIR/notify-mail.js" "Restore drill FAILED" "The monthly restore drill failed on $(hostname).

Reason: $*

The backups may not be restorable. Check /var/log/signhire-restore-drill.log." || true
  exit 1
}

newest=$(rclone --config "$RCLONE_CONF" lsf "onedrive:SignhireBackups/" 2>/dev/null | grep '^signhire-' | sort | tail -1)
[ -n "$newest" ] || fail "no backup found on OneDrive"
rclone --config "$RCLONE_CONF" copy "onedrive:SignhireBackups/$newest" "$TMP/" || fail "download of $newest failed"
gzip -t "$TMP/$newest" || fail "$newest is not a valid gzip archive"

mysql -e "DROP DATABASE IF EXISTS $DRILL_DB; CREATE DATABASE $DRILL_DB CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci" || fail "could not create $DRILL_DB"
gunzip -c "$TMP/$newest" | mysql "$DRILL_DB" || fail "loading $newest into $DRILL_DB failed"

counts() { mysql -N -e "SELECT (SELECT COUNT(*) FROM $1.users), (SELECT COUNT(*) FROM $1.exams), (SELECT COUNT(*) FROM $1.attempts), (SELECT COUNT(*) FROM $1.answers), (SELECT COUNT(*) FROM $1.companies)" 2>/dev/null | tr '\t' ' '; }
restored=$(counts "$DRILL_DB"); live=$(counts signhire)
[ -n "$restored" ] || fail "restored database has no readable tables"
tables=$(mysql -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$DRILL_DB'")

finish
date -u +"%FT%TZ ok ($newest, $tables tables)" > /var/lib/signhire/last-restore-drill
echo "$(date -u +%FT%TZ) restore drill ok: $newest, $tables tables"
node "$DEPLOY_DIR/notify-mail.js" "Restore drill OK" "The newest cloud backup restores correctly.

Backup file: $newest
Tables restored: $tables
Row counts (users, exams, attempts, answers, companies):
  restored: $restored
  live now: $live

The throwaway database was dropped afterwards; the live database was not touched." || true
