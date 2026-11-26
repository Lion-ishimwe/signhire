#!/usr/bin/env bash
# One-time migration of a classic install (/opt/signhire/api +
# /var/www/signhire) to the release layout used by release.sh/switch.sh,
# plus the operations page. Root only. Safe to re-run: every step checks
# what already exists.
#
#   migrate-to-releases.sh <v1-archive.tgz|none> <v2-name>
#     v1 archive: the pre-v2 code snapshot (api/src, api/package*.json,
#     signhire/ web build) to install as the pinned fallback release.
set -euo pipefail
BASE=/opt/signhire
V1_TGZ=${1:-none}
V2_NAME=${2:-v2-$(date -u +%Y%m%d-%H%M)}
DEPLOY="$BASE/deploy"
[ "$(id -u)" = "0" ] || { echo "run as root"; exit 2; }

echo "== shared env"
mkdir -p "$BASE/releases" "$BASE/shared"
if [ ! -f "$BASE/shared/.env" ]; then
  cp "$BASE/api/.env" "$BASE/shared/.env"
  chown signhire:signhire "$BASE/shared/.env" && chmod 600 "$BASE/shared/.env"
fi

echo "== release $V2_NAME from the current install"
REL="$BASE/releases/$V2_NAME"
if [ ! -d "$REL" ]; then
  mkdir -p "$REL/api" "$REL/web"
  cp -r "$BASE/api/src" "$REL/api/src"
  cp "$BASE/api/package.json" "$BASE/api/package-lock.json" "$REL/api/"
  cp -r "$BASE/api/node_modules" "$REL/api/node_modules"
  cp -r "$(readlink -f /var/www/signhire)/." "$REL/web/"
  ln -sfn "$BASE/shared/.env" "$REL/api/.env"
  chown -R signhire:signhire "$REL"; chmod -R o+rX "$REL/web"
fi

if [ "$V1_TGZ" != "none" ] && [ -f "$V1_TGZ" ]; then
  V1="$BASE/releases/v1-20260827"
  echo "== fallback release $(basename "$V1") from $V1_TGZ"
  if [ ! -d "$V1" ]; then
    TMP=$(mktemp -d); tar -xzf "$V1_TGZ" -C "$TMP"
    mkdir -p "$V1/api" "$V1/web"
    cp -r "$TMP/api/src" "$V1/api/src"; cp "$TMP/api/package.json" "$TMP/api/package-lock.json" "$V1/api/"
    cp -r "$TMP/signhire/." "$V1/web/"
    rm -rf "$TMP"
    ln -sfn "$BASE/shared/.env" "$V1/api/.env"
    (cd "$V1/api" && npm ci --omit=dev --no-audit --no-fund 2>&1 | tail -1)
    chown -R signhire:signhire "$V1"; chmod -R o+rX "$V1/web"
  fi
fi

echo "== current symlink"
ln -sfn "$BASE/releases/$V2_NAME" "$BASE/current"
echo "$V2_NAME" > "$BASE/current-release"

echo "== web root -> current release"
if [ ! -L /var/www/signhire ]; then
  mv /var/www/signhire /var/www/signhire.pre-releases
  ln -s "$BASE/current/web" /var/www/signhire
fi
chmod o+rx "$BASE" "$BASE/releases"

echo "== operations user + sudo right"
id signhire-ops >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin signhire-ops
cat > /etc/sudoers.d/signhire-ops <<'EOF'
signhire-ops ALL=(root) NOPASSWD: /opt/signhire/deploy/switch.sh
EOF
chmod 440 /etc/sudoers.d/signhire-ops
visudo -cf /etc/sudoers.d/signhire-ops >/dev/null

echo "== ops credentials + nginx"
if [ ! -f /etc/nginx/.htpasswd-ops ]; then
  PASS=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)
  printf 'ops:%s\n' "$(openssl passwd -apr1 "$PASS")" > /etc/nginx/.htpasswd-ops
  chmod 640 /etc/nginx/.htpasswd-ops; chown root:www-data /etc/nginx/.htpasswd-ops
  printf 'Signhire operations page\nURL:      https://signhire.rw/ops/\nUser:     ops\nPassword: %s\n' "$PASS" > /root/signhire-ops-credentials.txt
  chmod 600 /root/signhire-ops-credentials.txt
fi
SITE=/etc/nginx/sites-enabled/signhire
if ! grep -q "location /ops/" "$SITE"; then
  perl -0pi -e 's|(\n\s*# SPA fallback)|\n    # Operations page (release switcher), independent of the app\n    location /ops/ {\n        auth_basic "Signhire operations";\n        auth_basic_user_file /etc/nginx/.htpasswd-ops;\n        proxy_pass http://127.0.0.1:4399/;\n        proxy_set_header Host \$host;\n    }\n$1|' "$SITE"
fi
nginx -t

echo "== services"
cp "$DEPLOY/signhire-api.service" /etc/systemd/system/signhire-api.service
cp "$DEPLOY/signhire-ops.service" /etc/systemd/system/signhire-ops.service
systemctl daemon-reload
systemctl enable --now signhire-ops >/dev/null
systemctl restart signhire-api
for _ in $(seq 1 30); do [ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:4330/api/health)" = "200" ] && break; sleep 2; done
systemctl reload nginx
echo "API: $(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:4330/api/health)  ops: $(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:4399/)"
echo "live release: $(cat "$BASE/current-release")  ->  $(readlink -f "$BASE/current")"
echo "== done. Credentials for the ops page: sudo cat /root/signhire-ops-credentials.txt"
