# Signhire — EC2 deployment runbook

Target: one Ubuntu box (EC2, us-east-2) hosting **web + API + MySQL** on a
single HTTPS origin. This is the only hosting: Railway, Vercel and Render were
retired in August 2026 and must not be used again. Rollback is the previous
release on the same server (see "Rollback" below).

Placeholders used throughout: `<SERVER_IP>` (EC2 public IP), `<SSH_USER>`
(usually `ubuntu`), `<NAME>` (your DuckDNS name, e.g. `signhire`).

---

## Phase 0 — before touching the server (10 min)

1. **AWS security group**: inbound rules must allow TCP **80** and **443**
   from 0.0.0.0/0 (22 you already have). EC2 console → instance → Security.
2. **Temp hostname**: create a free account at https://www.duckdns.org,
   add a subdomain `<NAME>`, set its IP to `<SERVER_IP>`.
   (DuckDNS is on the Public Suffix List, so Let's Encrypt issues
   certificates for it without rate-limit trouble — sslip/nip often fail.)

## Phase 1 — server prep (run over SSH)

```bash
# Node 22 + MySQL + certbot
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs mysql-server nginx certbot python3-certbot-nginx rclone
node -v && mysql --version

# Service user + directories
sudo useradd -r -m -s /usr/sbin/nologin signhire || true
sudo mkdir -p /opt/signhire /var/www/signhire
```

## Phase 2 — upload the code (from your Windows PC, Git Bash)

The local repo has unpushed commits — deploy the working tree directly:

```bash
cd /c/Users/lio/Projects/signhire
tar --exclude='node_modules' --exclude='.git' --exclude='api/.env' -czf /tmp/signhire.tgz .
scp /tmp/signhire.tgz <SSH_USER>@<SERVER_IP>:/tmp/
```

Back on the server:

```bash
sudo tar -xzf /tmp/signhire.tgz -C /opt/signhire
cd /opt/signhire/api && sudo npm ci --omit=dev
cd /opt/signhire/web && sudo npm ci && sudo npm run build
sudo cp -r dist/* /var/www/signhire/
sudo chown -R signhire:signhire /opt/signhire
```

> The web build must NOT set `VITE_API_URL` — with it unset the app calls
> `/api` on the same origin, which is exactly what nginx serves. (The stray
> `web/src/.env` file is ignored by Vite; env files only count in `web/`.)

## Phase 3 — MySQL: create locally (historical: data was copied from the old host once)

```bash
sudo mysql <<'SQL'
CREATE DATABASE signhire CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'signhire'@'localhost' IDENTIFIED BY '<strong-random-password>';
GRANT ALL PRIVILEGES ON signhire.* TO 'signhire'@'localhost';
FLUSH PRIVILEGES;
SQL

# A new server is restored from the newest cloud backup instead (see
# "Backups, health and drills"): download the dump with rclone, then
gunzip -c signhire-<stamp>.sql.gz | mysql -u signhire -p signhire
mysql -u signhire -p -e "SELECT COUNT(*) AS users FROM signhire.users;"
```

## Phase 4 — configure and start

```bash
# API env
sudo cp /opt/signhire/deploy/env.production.example /opt/signhire/api/.env
sudo nano /opt/signhire/api/.env        # fill DB password, JWT, SMTP, APP_URL
sudo chown signhire:signhire /opt/signhire/api/.env && sudo chmod 600 /opt/signhire/api/.env

# systemd
sudo cp /opt/signhire/deploy/signhire-api.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now signhire-api
systemctl status signhire-api --no-pager     # expect: active (running)

# nginx + HTTPS
sudo cp /opt/signhire/deploy/nginx-signhire.conf /etc/nginx/sites-available/signhire
sudo sed -i 's/<yourname>.duckdns.org/<NAME>.duckdns.org/' /etc/nginx/sites-available/signhire
sudo ln -s /etc/nginx/sites-available/signhire /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d <NAME>.duckdns.org     # auto-configures the 443 block
```

## Phase 5 — verify

```bash
curl -s -o /dev/null -w '%{http_code} in %{time_total}s\n' \
  -X POST https://<NAME>.duckdns.org/api/auth/login \
  -H 'Content-Type: application/json' -d '{"email":"x@x.x","password":"x"}'
# expect: 401 in well under 1s — that means web→nginx→API→local MySQL all work
```

Then in a browser: `https://<NAME>.duckdns.org` → sign in → **run a proctored
mock exam with 2–3 real people** (camera + screen share + the live wall +
submit). This rehearsal is the actual acceptance test.

## Phase 6 — backups (45-min cadence, OneDrive)

Copy `%APPDATA%\rclone\rclone.conf` from the PC to the server at
`/home/signhire/.config/rclone/rclone.conf`, then follow the header
comments in `deploy/backup-signhire.sh` (password file + crontab line).

## Phase 7 — real domain later (5 min, anytime)

1. DNS: point `exams.yourdomain.com` (A record) at `<SERVER_IP>`.
2. `sudo sed -i 's/server_name .*/server_name <NAME>.duckdns.org exams.yourdomain.com;/' /etc/nginx/sites-available/signhire`
3. `sudo certbot --nginx -d exams.yourdomain.com`
4. Set `APP_URL=https://exams.yourdomain.com` in `/opt/signhire/api/.env`,
   then `sudo systemctl restart signhire-api`.
5. Only now send candidate invite emails.

## Updating the app (releases, since Sep 2026)

The server keeps every deployed version side by side and points the live
site at one of them:

```
/opt/signhire/releases/<name>/{api,web}   one folder per version
/opt/signhire/current -> releases/<name>  the live one (symlink)
/opt/signhire/shared/.env                 the single configuration file
/var/www/signhire -> current/web          nginx serves the live build
```

Deploy from the PC (build first: `cd web && npm run build`):

```bash
cd /c/Users/lio/Projects/signhire
tar --force-local --exclude='api/node_modules' --exclude='api/.env' --exclude='api/.env.*' \
  -czf /c/Users/lio/AppData/Local/Temp/signhire-v2.tgz api/src api/package.json api/package-lock.json web/dist deploy docs
scp /c/Users/lio/AppData/Local/Temp/signhire-v2.tgz cms-prod:/tmp/
ssh cms-prod 'sudo /opt/signhire/deploy/release.sh /tmp/signhire-v2.tgz'
```

`release.sh` installs the archive as a new release (dependencies reused when
the lock file is unchanged), then `switch.sh` repoints `current`, restarts
the API and waits for `/api/health`. If the API is not healthy within 60 s
the switch rolls back to the previous release on its own. Every switch is
logged in `/var/log/signhire-switch.log` and emailed. DB migrations run
automatically at API start-up and are additive, so older releases keep
working on a newer database. The 5 newest releases are kept, plus the
pinned `v1-*` fallback.

## Rollback (one click)

Open **https://signhire.rw/ops/** (user `ops`; password in
`/root/signhire-ops-credentials.txt` on the server) and press
"Switch to this release" on any earlier release. From the shell:

```bash
ssh cms-prod 'sudo /opt/signhire/deploy/switch.sh <release-name>'
```

The ops page is a separate tiny service (`signhire-ops`, port 4399, behind
nginx basic auth), so it works even when the app itself is broken.

Change its password any time (prompts, or `--generate` for a random one):

```bash
ssh -t cms-prod 'sudo /opt/signhire/deploy/ops-password.sh'
```

## Backups, health and drills (root crontab)

- `backup-signhire.sh` every 45 min: dump → OneDrive (Google Drive dropped 2026-10-18: quota full), keep 40, email on failure.
- `health-report.sh` daily 05:00 UTC: one-page health email (service, probe, disk, memory, backup age, certificate).
- `restore-drill.sh` monthly: restores the newest backup into a throwaway DB and reports.
- GitHub Actions `uptime.yml` probes the site every 30 min from outside; `ci.yml` runs the test suite on every push.

Alerts go to `ALERT_EMAIL` in `.env`.
