#!/usr/bin/env bash
# Daily one-page health email: service, API, disk, memory, swap, backup age,
# certificate days, database size, exams today. Any WARN line puts a warning
# in the subject. Runs from root's crontab, e.g. daily at 05:00 UTC (07:00 Kigali):
#   0 5 * * * /opt/signhire/deploy/health-report.sh >> /var/log/signhire-health.log 2>&1
set -uo pipefail
DEPLOY_DIR=$(cd "$(dirname "$0")" && pwd)
RCLONE_CONF=${RCLONE_CONF:-/home/ubuntu/.config/rclone/rclone.conf}
DOMAIN=${DOMAIN:-signhire.rw}
REPORT=/tmp/signhire-health.txt
warns=0
line() { echo "$*" >> "$REPORT"; }
warn() { warns=$((warns + 1)); echo "WARN  $*" >> "$REPORT"; }
ok()   { echo "ok    $*" >> "$REPORT"; }
: > "$REPORT"
line "Signhire health, $(date -u +'%Y-%m-%d %H:%M UTC') on $(hostname)"
line ""

# service + API
if systemctl is-active --quiet signhire-api; then ok "API service active (restarts: $(systemctl show signhire-api -p NRestarts --value), memory: $(( $(systemctl show signhire-api -p MemoryCurrent --value) / 1048576 )) MB)"; else warn "API service is NOT active"; fi
code=$(curl -s -m 10 -o /dev/null -w "%{http_code}" -X POST "https://$DOMAIN/api/auth/login" -H "Content-Type: application/json" -d '{"email":"x@x.x","password":"x"}')
[ "$code" = "401" ] && ok "HTTPS login probe answers ($code)" || warn "HTTPS login probe returned $code (expected 401)"
[ "$(cat /opt/signhire/current-release 2>/dev/null || echo -)" != "-" ] && ok "release: $(cat /opt/signhire/current-release)"

# disk / memory / swap
disk=$(df --output=pcent / | tail -1 | tr -dc '0-9')
[ "$disk" -lt 80 ] && ok "disk used ${disk}%" || warn "disk used ${disk}%"
memfree=$(free -m | awk '/^Mem:/{print $7}')
[ "$memfree" -gt 100 ] && ok "memory available ${memfree} MB" || warn "memory available only ${memfree} MB"
swapused=$(free -m | awk '/^Swap:/{print $3}')
[ "$swapused" -lt 1024 ] && ok "swap used ${swapused} MB" || warn "swap used ${swapused} MB"

# backups: newest on OneDrive + last local success marker
newest=$(rclone --config "$RCLONE_CONF" lsf --format tp "onedrive:SignhireBackups/" 2>/dev/null | grep 'signhire-' | sort | tail -1)
if [ -n "$newest" ]; then
  ts=$(echo "$newest" | cut -d';' -f1); age=$(( ( $(date +%s) - $(date -d "$ts" +%s) ) / 60 ))
  [ "$age" -le 120 ] && ok "newest cloud backup ${age} min old (${newest#*;})" || warn "newest cloud backup is ${age} min old (${newest#*;})"
else
  warn "could not list cloud backups"
fi
lastok=$(cat /var/lib/signhire/last-backup-ok 2>/dev/null || echo none)
line "      last backup success marker: $lastok"
drill=$(cat /var/lib/signhire/last-restore-drill 2>/dev/null || echo "never")
line "      last restore drill: $drill"

# certificate
exp=$(echo | openssl s_client -servername "$DOMAIN" -connect "$DOMAIN:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
if [ -n "$exp" ]; then days=$(( ( $(date -d "$exp" +%s) - $(date +%s) ) / 86400 )); [ "$days" -gt 14 ] && ok "certificate valid ${days} more days" || warn "certificate expires in ${days} days"; else warn "could not read certificate"; fi

# database
line ""
line "Database: $(mysql -N -e "SELECT CONCAT(ROUND(SUM(data_length+index_length)/1048576,1),' MB') FROM information_schema.tables WHERE table_schema='signhire'" 2>/dev/null)"
line "Users: $(mysql -N -e "SELECT COUNT(*) FROM signhire.users WHERE deleted_at IS NULL" 2>/dev/null)   Attempts total: $(mysql -N -e "SELECT COUNT(*) FROM signhire.attempts" 2>/dev/null)   In progress now: $(mysql -N -e "SELECT COUNT(*) FROM signhire.attempts WHERE status IN ('in_progress','grace')" 2>/dev/null)"
line "Exams opening in the next 7 days: $(mysql -N -e "SELECT COUNT(*) FROM signhire.exams WHERE status='published' AND deleted_at IS NULL AND opens_at BETWEEN NOW() AND DATE_ADD(NOW(), INTERVAL 7 DAY)" 2>/dev/null)"
line "API errors in the last 24h: $(journalctl -u signhire-api --since '-24 hours' --no-pager 2>/dev/null | grep -ci 'error')"

subject="Daily health: all good"
[ "$warns" -gt 0 ] && subject="Daily health: $warns WARNING(S)"
node "$DEPLOY_DIR/notify-mail.js" "$subject" "@$REPORT"
cat "$REPORT"
