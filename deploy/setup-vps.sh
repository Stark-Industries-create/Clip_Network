#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu VPS for Clip Network, run as root from the repository root:
#
#   sudo ./deploy/setup-vps.sh app.example.com you@example.com
#
# Arguments: the public domain (its DNS A record must already point at this server) and an email
# for Let's Encrypt certificate notices, also used as the legal contact unless LEGAL_EMAIL is set.
# Safe to re-run: existing secrets in .env.production are kept.
#
# Public site on its own domain: set SITE_DOMAIN to serve the landing, pricing, docs and legal pages on
# it (for example the apex) while the app stays on the first argument (for example app.<apex>). Both need
# DNS records pointing at this server; www.<SITE_DOMAIN> is redirected to SITE_DOMAIN.
#
#   sudo SITE_DOMAIN=example.com ./deploy/setup-vps.sh app.example.com you@example.com
#
# Deploy user: everything after this setup (deploy/deploy.sh, deploy/rollback.sh, the nightly backup
# and the GitHub Actions deploy) runs as a non-root user, DEPLOY_USER (default "deploy"), which this
# script creates, adds to the docker group and makes the owner of the repository. Pass the public
# half of the GitHub Actions deploy key to authorise it for SSH:
#
#   sudo DEPLOY_SSH_PUBKEY="ssh-ed25519 AAAA... github-actions" ./deploy/setup-vps.sh app.example.com you@example.com
#
# Then set the repository variable VPS_USER=deploy. Note that docker group membership is equivalent
# to root on this host: protect that key like a root key and keep it for deploys only.
#
# Quickest start for a beta: keep media on this server's disk (MinIO, set up for you, no Cloudflare
# account needed):
#
#   sudo STORAGE=local-minio ./deploy/setup-vps.sh app.example.com you@example.com
#
# For launch, store media in Cloudflare R2 instead. Create the bucket and a bucket-scoped R2 API token first (see
# PRODUCTION_DEPLOYMENT_GUIDE.md) and pass them on the first run:
#
#   sudo R2_ACCOUNT_ID=... R2_BUCKET=clip-network-media R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... \
#     ./deploy/setup-vps.sh app.example.com you@example.com
#
# Without them, .env.production is written with placeholders and the script stops before starting
# the stack; fill in the S3_* lines and run it again.
set -euo pipefail

APP_DOMAIN="${1:-}"
SITE_DOMAIN="${SITE_DOMAIN:-}"
ACME_EMAIL="${2:-}"
LEGAL_EMAIL="${LEGAL_EMAIL:-$ACME_EMAIL}"
DEPLOY_USER="${DEPLOY_USER:-deploy}"
DEPLOY_SSH_PUBKEY="${DEPLOY_SSH_PUBKEY:-}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$REPO_DIR/.env.production"
COMPOSE=(docker compose -f "$REPO_DIR/docker-compose.prod.yml" --env-file "$ENV_FILE")

if [[ $EUID -ne 0 ]]; then echo "Run as root (sudo)." >&2; exit 1; fi
if [[ ! "$APP_DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]]; then
  echo "Usage: $0 <app-domain> <email>   e.g. $0 app.example.com you@example.com" >&2; exit 1
fi
if [[ -n "$SITE_DOMAIN" && ( ! "$SITE_DOMAIN" =~ ^[a-z0-9.-]+.[a-z]{2,}$ || "$SITE_DOMAIN" == "$APP_DOMAIN" ) ]]; then
  echo "SITE_DOMAIN must be a domain name other than the app's (e.g. SITE_DOMAIN=example.com with app.example.com)." >&2; exit 1
fi
DOMAINS=("$APP_DOMAIN")
if [[ -n "$SITE_DOMAIN" ]]; then DOMAINS+=("$SITE_DOMAIN" "www.$SITE_DOMAIN"); fi
if [[ ! "$ACME_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; then
  echo "Give a valid email for certificate notices as the second argument." >&2; exit 1
fi

step() { printf '\n==> %s\n' "$*"; }

step "Installing Caddy, the firewall and (if missing) Docker"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl git openssl ufw caddy
# Hostinger's "Ubuntu 24.04 with Docker" template already ships Docker CE; Ubuntu's docker.io conflicts
# with it, so Docker is only installed when it is missing.
if docker compose version >/dev/null 2>&1 && docker buildx version >/dev/null 2>&1; then
  echo "    Docker is already installed ($(docker --version))."
else
  apt-get install -y docker.io docker-compose-v2 docker-buildx
fi
systemctl enable --now docker

step "Swap: 4 GB when the server has none, so a memory spike slows the server down instead of killing Postgres"
if [[ -z "$(swapon --noheadings --show)" ]]; then
  fallocate -l 4G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=4096 status=none
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo 'vm.swappiness=10' > /etc/sysctl.d/99-clip-network-swap.conf
  sysctl -q -p /etc/sysctl.d/99-clip-network-swap.conf
  echo "    Added /swapfile (4 GB)."
else
  echo "    Swap is already set up."
fi

step "Checking that ${DOMAINS[*]} point at this server"
SERVER_IP="$(curl -4 -fsS https://api.ipify.org || true)"
for domain in "${DOMAINS[@]}"; do
  DOMAIN_IP="$(getent ahostsv4 "$domain" | awk 'NR==1 {print $1}' || true)"
  if [[ -n "$SERVER_IP" && "$DOMAIN_IP" != "$SERVER_IP" ]]; then
    echo "WARNING: $domain resolves to '${DOMAIN_IP:-nothing}', but this server is $SERVER_IP."
    echo "Create an A record for $domain -> $SERVER_IP first, or HTTPS certificates will fail."
  fi
done

step "Firewall: allow SSH, HTTP and HTTPS only"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
ufw status | sed 's/^/    /'

step "Writing .env.production"
if [[ ! -f "$ENV_FILE" ]]; then
  hex() { openssl rand -hex "$1"; }
  POSTGRES_PASSWORD="$(hex 24)"
  sed -e "s|__APP_DOMAIN__|$APP_DOMAIN|g" \
      -e "s|__LEGAL_EMAIL__|$LEGAL_EMAIL|g" \
      -e "s|__ENCRYPTION_MASTER_KEY__|$(hex 32)|g" \
      -e "s|__POSTGRES_PASSWORD__|$POSTGRES_PASSWORD|g" \
      "$REPO_DIR/deploy/env.production.example" > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  # Size the containers to this server's RAM and cores (first run only; edit .env.production later).
  MEM_GB=$(( $(awk '/MemTotal/ {print $2}' /proc/meminfo) / 1024 / 1024 ))
  CORES="$(nproc)"
  if (( MEM_GB < 6 )); then
    SIZES=(2g 768mb 512m 512m 384m 1)
    echo "WARNING: about ${MEM_GB} GB of RAM. Clip rendering needs 8 GB or more to be comfortable." >&2
  elif (( MEM_GB < 12 )); then
    SIZES=(4g 1500mb 1g 768m 512m 1)
  else
    SIZES=(10g 4gb 2g 1g 1g 2)
  fi
  WORKER_CPU_COUNT=$(( CORES > 1 ? CORES - 1 : 1 ))
  sed -i -e "s|^WORKER_MEM_LIMIT=.*|WORKER_MEM_LIMIT=${SIZES[0]}|" \
         -e "s|^WORKER_SHM_SIZE=.*|WORKER_SHM_SIZE=${SIZES[1]}|" \
         -e "s|^POSTGRES_MEM_LIMIT=.*|POSTGRES_MEM_LIMIT=${SIZES[2]}|" \
         -e "s|^API_MEM_LIMIT=.*|API_MEM_LIMIT=${SIZES[3]}|" \
         -e "s|^WEB_MEM_LIMIT=.*|WEB_MEM_LIMIT=${SIZES[4]}|" \
         -e "s|^WORKER_CONCURRENCY=.*|WORKER_CONCURRENCY=${SIZES[5]}|" \
         -e "s|^WORKER_CPUS=.*|WORKER_CPUS=${WORKER_CPU_COUNT}.0|" "$ENV_FILE"
  echo "    Sized for ${MEM_GB} GB RAM and ${CORES} cores (worker ${SIZES[0]}, ${WORKER_CPU_COUNT} CPUs)."
  echo "    Created with new secrets. Back this file up somewhere safe: losing ENCRYPTION_MASTER_KEY"
  echo "    makes saved integration keys and connected social accounts unreadable."
else
  echo "    Kept the existing file (secrets unchanged)."
fi
# R2 settings given on the command line fill the placeholders (values are never printed).
for name in R2_ACCOUNT_ID R2_BUCKET R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY; do
  value="${!name:-}"
  if [[ -n "$value" ]]; then
    [[ "$value" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "$name contains unexpected characters." >&2; exit 1; }
    sed -i "s|__${name}__|$value|g" "$ENV_FILE"
  fi
done
unset value
env_value() { grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2-; }
# SITE_DOMAIN on the command line puts the public pages on that domain (kept on later runs without it).
if [[ -n "$SITE_DOMAIN" ]]; then
  if grep -qE '^PUBLIC_SITE_URL=' "$ENV_FILE"; then sed -i "s|^PUBLIC_SITE_URL=.*|PUBLIC_SITE_URL=https://$SITE_DOMAIN|" "$ENV_FILE"; else echo "PUBLIC_SITE_URL=https://$SITE_DOMAIN" >> "$ENV_FILE"; fi
else
  SITE_DOMAIN="$(env_value PUBLIC_SITE_URL | sed -E 's|^https?://||; s|/.*$||')"
  if [[ -n "$SITE_DOMAIN" ]]; then DOMAINS+=("$SITE_DOMAIN" "www.$SITE_DOMAIN"); fi
fi
# STORAGE=local-minio on the command line switches a new install to on-disk media.
if [[ "${STORAGE:-}" == "local-minio" ]]; then
  if grep -qE '^STORAGE=' "$ENV_FILE"; then sed -i 's|^STORAGE=.*|STORAGE=local-minio|' "$ENV_FILE"; else echo 'STORAGE=local-minio' >> "$ENV_FILE"; fi
fi
STORAGE_MODE="$(env_value STORAGE)"; STORAGE_MODE="${STORAGE_MODE:-r2}"
if [[ "$STORAGE_MODE" == "local-minio" ]]; then
  # Media on this server: MinIO behind Caddy at https://<domain>/<bucket>/. Fill the S3_* lines once.
  if grep -qE '^S3_[A-Z_]+=.*__R2_[A-Z_]+__' "$ENV_FILE"; then
    sed -i -e "s|^S3_ENDPOINT=.*|S3_ENDPOINT=https://$APP_DOMAIN|" \
           -e "s|^S3_BUCKET=.*|S3_BUCKET=clip-network-media|" \
           -e "s|^S3_REGION=.*|S3_REGION=us-east-1|" \
           -e "s|^S3_ACCESS_KEY_ID=.*|S3_ACCESS_KEY_ID=clipnetwork$(openssl rand -hex 6)|" \
           -e "s|^S3_SECRET_ACCESS_KEY=.*|S3_SECRET_ACCESS_KEY=$(openssl rand -hex 24)|" "$ENV_FILE"
    echo "    Media will be stored on this server (MinIO). Generated its keys."
  fi
  COMPOSE+=(--profile local-storage)
fi
S3_ENDPOINT_VALUE="$(env_value S3_ENDPOINT)"
# Older installs served MinIO on the app's own domain (S3_ENDPOINT = PUBLIC_APP_URL).
if [[ "$STORAGE_MODE" != "local-minio" && "$S3_ENDPOINT_VALUE" != *".r2.cloudflarestorage.com"* ]] &&
  { grep -qE '^MINIO_ROOT_USER=.+' "$ENV_FILE" || [[ "$S3_ENDPOINT_VALUE" == "$(env_value PUBLIC_APP_URL)" ]]; }; then
  cat >&2 <<'MIGRATE'

This server still stores media in MinIO. Move it to Cloudflare R2 before continuing:
  1. Create the R2 bucket and API token (PRODUCTION_DEPLOYMENT_GUIDE.md, "File storage").
  2. Copy the media and switch .env.production to R2 (a backup of the file is kept):
       R2_ACCOUNT_ID=... R2_BUCKET=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... \
         ./scripts/migrate-minio-to-r2.sh
  3. Run this script again.
MIGRATE
  exit 1
fi
if [[ "$STORAGE_MODE" != "local-minio" ]] && grep -qE '__R2_[A-Z_]+__' "$ENV_FILE"; then
  cat >&2 <<R2

Cloudflare R2 is not configured yet. Edit the S3_* lines in $ENV_FILE (account endpoint, bucket and
the bucket-scoped API token), or run this again with R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and
R2_SECRET_ACCESS_KEY set. See PRODUCTION_DEPLOYMENT_GUIDE.md, "File storage (Cloudflare R2)".
R2
  exit 1
fi
BUCKET="$(env_value S3_BUCKET)"
S3_HOST="$(printf '%s' "$S3_ENDPOINT_VALUE" | sed -E 's|^https?://||; s|/.*$||')"
if [[ "$STORAGE_MODE" == "local-minio" ]]; then
  # MinIO checks signatures against the Host the browser used (this domain), so Caddy keeps it.
  S3_UPSTREAM="127.0.0.1:9000"; S3_UPSTREAM_HOST="{host}"
else
  # R2 URLs are signed for the R2 host, so that host is sent upstream.
  S3_UPSTREAM="https://$S3_HOST"; S3_UPSTREAM_HOST="$S3_HOST"
fi

step "Creating the non-root deploy user '$DEPLOY_USER' (member of the docker group)"
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash "$DEPLOY_USER"
fi
usermod -aG docker "$DEPLOY_USER"
DEPLOY_HOME="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$DEPLOY_HOME/.ssh"
if [[ -n "$DEPLOY_SSH_PUBKEY" ]]; then
  touch "$DEPLOY_HOME/.ssh/authorized_keys"
  grep -qxF "$DEPLOY_SSH_PUBKEY" "$DEPLOY_HOME/.ssh/authorized_keys" || printf '%s\n' "$DEPLOY_SSH_PUBKEY" >> "$DEPLOY_HOME/.ssh/authorized_keys"
  chown "$DEPLOY_USER:$DEPLOY_USER" "$DEPLOY_HOME/.ssh/authorized_keys"
  chmod 600 "$DEPLOY_HOME/.ssh/authorized_keys"
  echo "    Authorised the given SSH key for $DEPLOY_USER."
else
  echo "    No DEPLOY_SSH_PUBKEY given: add the GitHub Actions deploy key to $DEPLOY_HOME/.ssh/authorized_keys."
fi
# The deploy user pulls, builds and backs up from the repository, so it owns it (and .env.production).
mkdir -p "$REPO_DIR/backups"
chown -R "$DEPLOY_USER:$DEPLOY_USER" "$REPO_DIR"
# Root may still run git here (re-running this script after a git pull); git refuses a repository owned by
# another user unless it is listed as safe.
git config --system --get-all safe.directory 2>/dev/null | grep -qxF "$REPO_DIR" || git config --system --add safe.directory "$REPO_DIR"
touch /var/log/clip-network-backup.log
chown "$DEPLOY_USER:$DEPLOY_USER" /var/log/clip-network-backup.log

step "Configuring Caddy for ${DOMAINS[*]}"
if [[ -n "$SITE_DOMAIN" ]]; then SITE_SECTION=(-e "s|__SITE_DOMAIN__|$SITE_DOMAIN|g"); else SITE_SECTION=(-e '/^# BEGIN site$/,/^# END site$/d'); fi
sed "${SITE_SECTION[@]}" -e "s|__APP_DOMAIN__|$APP_DOMAIN|g" -e "s|__ACME_EMAIL__|$ACME_EMAIL|g" -e "s|__S3_BUCKET__|$BUCKET|g" -e "s|__S3_UPSTREAM__|$S3_UPSTREAM|g" -e "s|__S3_UPSTREAM_HOST__|$S3_UPSTREAM_HOST|g" \
  "$REPO_DIR/deploy/Caddyfile.template" > /etc/caddy/Caddyfile
mkdir -p /var/log/caddy && chown caddy:caddy /var/log/caddy
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl enable caddy >/dev/null
systemctl reload caddy || systemctl restart caddy

if [[ "$STORAGE_MODE" == "local-minio" ]]; then
  step "Building MinIO from source, starting it and creating the media bucket"
  "${COMPOSE[@]}" up -d --build minio
  for _ in $(seq 1 30); do
    curl -fsS http://127.0.0.1:9000/minio/health/live >/dev/null 2>&1 && break
    sleep 2
  done
  "${COMPOSE[@]}" exec -T minio sh -c 'mc alias set local http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && mc mb --ignore-existing "local/$1"' sh "$BUCKET"
fi

step "Building and starting the stack (the first build takes 10-20 minutes)"
"${COMPOSE[@]}" up -d --build

step "Waiting for the API to become healthy"
READY=0
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:8080/api/readyz >/dev/null 2>&1; then READY=1; break; fi
  sleep 5
done
"${COMPOSE[@]}" ps
if (( ! READY )); then
  echo "The API did not become ready within 5 minutes. See what went wrong with:" >&2
  echo "  ${COMPOSE[*]} logs --tail 100 api" >&2
  exit 1
fi

step "Installing the nightly backup (03:30 server time): database dump, off-site copies of it and of the R2 media"
# Retention (BACKUP_RETENTION_DAYS) and off-site targets (BACKUP_RCLONE_REMOTE / BACKUP_RESTIC_*) are
# read from .env.production by the script.
cat > /etc/cron.d/clip-network-backup <<CRON
30 3 * * * $DEPLOY_USER cd $REPO_DIR && BACKUP_DIR=$REPO_DIR/backups ./scripts/backup-postgres.sh >> /var/log/clip-network-backup.log 2>&1
CRON
chmod 644 /etc/cron.d/clip-network-backup
cat > /etc/logrotate.d/clip-network <<ROTATE
/var/log/clip-network-backup.log {
  weekly
  rotate 8
  compress
  missingok
  notifempty
  copytruncate
}
ROTATE

if ! grep -qE '^(BACKUP_RCLONE_REMOTE|BACKUP_RESTIC_REPOSITORY)=.+' "$ENV_FILE"; then
  echo "WARNING: no off-site backup is configured. Database dumps stay on this server's disk and the" >&2
  echo "media has no second copy. Set BACKUP_RCLONE_REMOTE or BACKUP_RESTIC_REPOSITORY before launch." >&2
fi
if [[ "$STORAGE_MODE" == "local-minio" ]]; then
  echo "NOTE: media is stored on this server's disk (MinIO volume). Watch free space with 'df -h' and move" >&2
  echo "to Cloudflare R2 before the beta grows (scripts/migrate-minio-to-r2.sh)." >&2
fi
for domain in "${DOMAINS[@]}"; do
  if getent ahostsv6 "$domain" >/dev/null 2>&1 && ! ip -6 addr show scope global 2>/dev/null | grep -q inet6; then
    echo "WARNING: $domain has an AAAA (IPv6) record but this server has no public IPv6 address." >&2
    echo "Delete the AAAA record in your DNS (Hostinger adds a parking one), or certificates may fail." >&2
  fi
done

cat <<DONE

Clip Network is running at https://$APP_DOMAIN${SITE_DOMAIN:+ (public site: https://$SITE_DOMAIN)}

Next:
  1. Open https://$APP_DOMAIN/register and create your own account. The first account on a new
     install can always sign up, even in private-beta mode (WAITLIST_MODE=on).
  2. Make that account the platform admin (this also marks its email verified, so it works before
     email sending is set up):
       ${COMPOSE[*]} exec api node apps/api/dist/provision-admin.js your@email.com
     Sign in again, then turn on two-step sign-in when the admin pages ask for it.
  3. In the app: Admin > Connected services. Add Resend for email first (waitlist invites and
     password resets need it), then Dodo Payments when you want to take payments, and each platform's
     OAuth keys. Register these redirect URIs with the platforms:
       https://$APP_DOMAIN/social-accounts
       https://$APP_DOMAIN/auth/google
  4. Deploy updates later as $DEPLOY_USER (not root): sudo -iu $DEPLOY_USER $REPO_DIR/deploy/deploy.sh
     Undo a bad deploy with: sudo -iu $DEPLOY_USER $REPO_DIR/deploy/rollback.sh
     For GitHub Actions deploys set the repository variable VPS_USER=$DEPLOY_USER.
  5. Copy $ENV_FILE to a password manager or other safe place now. Backups do not include it,
     and without ENCRYPTION_MASTER_KEY a restored database cannot decrypt its saved keys.
  6. Set BACKUP_RCLONE_REMOTE (or BACKUP_RESTIC_REPOSITORY) in .env.production for off-site
     backups (install rclone or restic first). With rclone the R2 media bucket is copied too:
     R2 keeps a single copy of each file, so this is your protection against deleting one.
DONE
