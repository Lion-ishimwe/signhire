#!/usr/bin/env bash
# Install an uploaded build as a new release and switch to it. Root only.
#
#   release.sh /tmp/signhire-v3.tgz [name]
#
# The archive is what the PC packages: api/src, api/package.json,
# api/package-lock.json, web/dist, deploy, docs. A release keeps its own
# node_modules (copied from the current release when the lock file is
# unchanged, otherwise npm ci), shares the single .env, and only becomes
# live through switch.sh, which rolls back by itself if the API is unhealthy.
# The 5 most recent releases are kept; older ones are deleted.
set -euo pipefail
BASE=/opt/signhire
TGZ=${1:-}
NAME=${2:-v3-$(date -u +%Y%m%d-%H%M)}
KEEP=5
[ -f "$TGZ" ] || { echo "usage: release.sh <archive.tgz> [name]"; exit 2; }
[ "$(id -u)" = "0" ] || { echo "run as root"; exit 2; }

REL="$BASE/releases/$NAME"
[ -e "$REL" ] && { echo "release $NAME already exists"; exit 2; }
mkdir -p "$BASE/releases" "$BASE/shared"
[ -f "$BASE/shared/.env" ] || { echo "missing $BASE/shared/.env"; exit 2; }

TMP=$(mktemp -d)
tar -xzf "$TGZ" -C "$TMP"
mkdir -p "$REL/api" "$REL/web"
cp -r "$TMP/api/src" "$REL/api/src"
cp "$TMP/api/package.json" "$TMP/api/package-lock.json" "$REL/api/"
cp -r "$TMP/web/dist/." "$REL/web/"
[ -d "$TMP/deploy" ] && cp -r "$TMP/deploy" "$BASE/deploy.new" && rm -rf "$BASE/deploy" && mv "$BASE/deploy.new" "$BASE/deploy" && chmod +x "$BASE"/deploy/*.sh
[ -d "$TMP/docs" ] && rm -rf "$BASE/docs" && cp -r "$TMP/docs" "$BASE/docs"
rm -rf "$TMP"
ln -sfn "$BASE/shared/.env" "$REL/api/.env"

# dependencies: reuse when the lock file is identical, else install
CUR=$(readlink -f "$BASE/current" 2>/dev/null || true)
if [ -n "$CUR" ] && [ -f "$CUR/api/package-lock.json" ] && cmp -s "$CUR/api/package-lock.json" "$REL/api/package-lock.json"; then
  echo "dependencies unchanged, reusing node_modules from $(basename "$CUR")"
  cp -r "$CUR/api/node_modules" "$REL/api/node_modules"
else
  echo "installing dependencies"
  (cd "$REL/api" && npm ci --omit=dev --no-audit --no-fund 2>&1 | tail -2)
fi
chown -R signhire:signhire "$REL"
chmod -R o+rX "$REL/web"
echo "release $NAME installed"

"$BASE/deploy/switch.sh" "$NAME"
status=$?

# prune old releases (never the current one or the pinned fallback v1-*)
ls -1dt "$BASE"/releases/*/ | grep -v "/v1-" | tail -n +$((KEEP + 1)) | while read -r d; do
  [ "$(readlink -f "$d")" = "$(readlink -f "$BASE/current")" ] && continue
  echo "pruning $(basename "$d")"; rm -rf "$d"
done
exit $status
