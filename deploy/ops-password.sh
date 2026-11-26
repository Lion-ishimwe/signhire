#!/usr/bin/env bash
# Change the password of the operations page (https://signhire.rw/ops/).
# Root only. Run over SSH on the server:
#
#   sudo /opt/signhire/deploy/ops-password.sh            prompts for a new password (not shown while typing)
#   sudo /opt/signhire/deploy/ops-password.sh --generate  makes a strong random one
#
# The new password is written to /root/signhire-ops-credentials.txt and
# nginx is reloaded; the change is immediate, no restart of the app.
set -euo pipefail
[ "$(id -u)" = "0" ] || { echo "run as root (sudo)"; exit 2; }
USER_NAME=ops
if [ "${1:-}" = "--generate" ]; then
  PASS=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)
else
  read -r -s -p "New password for user '$USER_NAME': " PASS; echo
  read -r -s -p "Repeat it: " PASS2; echo
  [ "$PASS" = "$PASS2" ] || { echo "passwords do not match"; exit 1; }
  [ ${#PASS} -ge 10 ] || { echo "use at least 10 characters"; exit 1; }
fi
printf '%s:%s\n' "$USER_NAME" "$(openssl passwd -apr1 "$PASS")" > /etc/nginx/.htpasswd-ops
chmod 640 /etc/nginx/.htpasswd-ops; chown root:www-data /etc/nginx/.htpasswd-ops
printf 'Signhire operations page\nURL:      https://signhire.rw/ops/\nUser:     %s\nPassword: %s\nChanged:  %s\n' "$USER_NAME" "$PASS" "$(date -u +%FT%TZ)" > /root/signhire-ops-credentials.txt
chmod 600 /root/signhire-ops-credentials.txt
nginx -t >/dev/null 2>&1 && systemctl reload nginx
echo "ops page password changed. It is stored in /root/signhire-ops-credentials.txt (sudo cat to read it)."
