#!/usr/bin/env bash
# One-time setup of the WebRTC relay (coturn) for the live wall / spotlight.
# Run as root on the Signhire host:  sudo bash deploy/setup-turn.sh
#
# What it does:
#  - writes /etc/turnserver.conf (listening on 3478 udp/tcp and 5349 tls,
#    relay ports 49152-49400 udp, HMAC short-lived credentials)
#  - copies the signhire.rw certificate for TLS and installs a certbot
#    renewal hook that keeps the copy fresh
#  - generates the shared secret once and appends TURN_HOST / TURN_SECRET to
#    /opt/signhire/shared/.env (the API mints credentials from it; restart
#    the API afterwards: systemctl restart signhire-api)
#  - restarts coturn
#
# Still to do by hand in the AWS console (security group of the instance):
#    inbound  3478/udp, 3478/tcp, 5349/tcp, 49152-49400/udp   from 0.0.0.0/0
set -euo pipefail

HOST=${TURN_HOST:-signhire.rw}
ENV_FILE=${ENV_FILE:-/opt/signhire/shared/.env}
CERT_DIR=/etc/letsencrypt/live/$HOST
PRIV=$(hostname -I | awk '{print $1}')
PUB=$(curl -s https://checkip.amazonaws.com)

[ "$(id -u)" = 0 ] || { echo "run with sudo"; exit 1; }
command -v turnserver >/dev/null || { export DEBIAN_FRONTEND=noninteractive; apt-get install -y -q coturn; }
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE"; exit 2; }

# Secret: reuse the one already in the env file so re-running is harmless
SECRET=$(grep -E '^TURN_SECRET=' "$ENV_FILE" | cut -d= -f2- | tr -d '"\r' || true)
if [ -z "$SECRET" ]; then
  SECRET=$(openssl rand -hex 32)
  printf '\n# WebRTC relay for the live wall / spotlight (coturn on this host)\nTURN_HOST=%s\nTURN_SECRET=%s\n' "$HOST" "$SECRET" >> "$ENV_FILE"
  echo "TURN_HOST/TURN_SECRET appended to $ENV_FILE"
fi

# TLS: coturn runs as 'turnserver' and cannot read letsencrypt's private key
mkdir -p /etc/coturn
if [ -f "$CERT_DIR/fullchain.pem" ]; then
  install -o turnserver -g turnserver -m 640 "$CERT_DIR/fullchain.pem" /etc/coturn/fullchain.pem
  install -o turnserver -g turnserver -m 640 "$CERT_DIR/privkey.pem" /etc/coturn/privkey.pem
  mkdir -p /etc/letsencrypt/renewal-hooks/deploy
  cat > /etc/letsencrypt/renewal-hooks/deploy/coturn.sh <<HOOK
#!/bin/sh
# Keep the TURN relay certificate in step with certbot renewals ($HOST).
install -o turnserver -g turnserver -m 640 $CERT_DIR/fullchain.pem /etc/coturn/fullchain.pem
install -o turnserver -g turnserver -m 640 $CERT_DIR/privkey.pem /etc/coturn/privkey.pem
systemctl restart coturn
HOOK
  chmod 755 /etc/letsencrypt/renewal-hooks/deploy/coturn.sh
  TLS_LINES="tls-listening-port=5349
cert=/etc/coturn/fullchain.pem
pkey=/etc/coturn/privkey.pem
no-tlsv1
no-tlsv1_1"
else
  echo "no certificate for $HOST: TLS listener skipped (udp/tcp 3478 still work)"
  TLS_LINES="no-tls
no-dtls"
fi

[ -f /etc/turnserver.conf.dist ] || cp /etc/turnserver.conf /etc/turnserver.conf.dist
cat > /etc/turnserver.conf <<CONF
# Signhire live wall / spotlight relay (WebRTC TURN). Credentials are
# short-lived HMAC tokens minted by the API (GET /api/rtc/ice) from
# static-auth-secret. Written by deploy/setup-turn.sh; the stock file is
# kept as /etc/turnserver.conf.dist.
listening-port=3478
listening-ip=$PRIV
relay-ip=$PRIV
external-ip=$PUB/$PRIV
min-port=49152
max-port=49400
$TLS_LINES
fingerprint
use-auth-secret
static-auth-secret=$SECRET
realm=$HOST
no-multicast-peers
no-cli
no-rfc5780
no-stun-backward-compatibility
no-software-attribute
stale-nonce=600
user-quota=12
total-quota=600
max-bps=600000
# never relay into private networks (the relay must only reach other clients)
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
syslog
CONF
chown root:turnserver /etc/turnserver.conf
chmod 640 /etc/turnserver.conf

# Ubuntu/Debian keep the daemon disabled until this flag is set
if grep -q '^#\?TURNSERVER_ENABLED' /etc/default/coturn 2>/dev/null; then
  sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn
else
  echo 'TURNSERVER_ENABLED=1' >> /etc/default/coturn
fi

systemctl enable coturn >/dev/null 2>&1 || true
systemctl restart coturn
sleep 2
systemctl is-active coturn
ss -lunp | grep -E ":3478" | head -1
ss -ltnp | grep -E ":3478|:5349" | head -2
echo "relay memory: $(ps -o rss= -C turnserver | awk '{s+=$1} END {print int(s/1024)" MB"}')"
echo "done — now open 3478/udp, 3478/tcp, 5349/tcp and 49152-49400/udp in the security group, then: systemctl restart signhire-api"
