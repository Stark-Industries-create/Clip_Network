#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu VPS for Clip Network, run as root from the repository root:
#
#   sudo ./deploy/setup-vps.sh app.example.com you@example.com
#
# Arguments: the public domain (its DNS A record must already point at this server) and an email
# for Let's Encrypt certificate notices, also used as the legal contact unless LEGAL_EMAIL is set.
# Safe to re-run: existing secrets in .env.production are kept.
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
# Media is stored in Cloudflare R2. Create the bucket and a bucket-scoped R2 API token first (see
# PRODUCTION_DEPLOYMENT_GUIDE.md) and pass them on the first run:
#
#   sudo R2_ACCOUNT_ID=... R2_BUCKET=clip-network-media R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... \
#     ./deploy/setup-vps.sh app.example.com you@example.com
#
# Without them, .env.production is written with placeholders and the script stops before starting
# the stack; fill in the S3_* lines and run it again.
set -euo pipefail

APP_DOMAIN="${1:-}"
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
if [[ ! "$ACME_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; then
  echo "Give a valid email for certificate notices as the second argument." >&2; exit 1
fi

step() { printf '\n==> %s\n' "$*"; }

step "Installing Docker, Caddy and the firewall from Ubuntu's repositories"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl git openssl ufw docker.io docker-compose-v2 caddy
systemctl enable --now docker

step "Checking that $APP_DOMAIN points at this server"
SERVER_IP="$(curl -4 -fsS https://api.ipify.org || true)"
DOMAIN_IP="$(getent ahostsv4 "$APP_DOMAIN" | awk 'NR==1 {print $1}' || true)"
if [[ -n "$SERVER_IP" && "$DOMAIN_IP" != "$SERVER_IP" ]]; then
  echo "WARNING: $APP_DOMAIN resolves to '${DOMAIN_IP:-nothing}', but this server is $SERVER_IP."
  echo "Create an A record for $APP_DOMAIN -> $SERVER_IP first, or HTTPS certificates will fail."
fi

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
S3_ENDPOINT_VALUE="$(env_value S3_ENDPOINT)"
# Older installs served MinIO on the app's own domain (S3_ENDPOINT = PUBLIC_APP_URL).
if [[ "$S3_ENDPOINT_VALUE" != *".r2.cloudflarestorage.com"* ]] &&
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
if grep -qE '__R2_[A-Z_]+__' "$ENV_FILE"; then
  cat >&2 <<R2

Cloudflare R2 is not configured yet. Edit the S3_* lines in $ENV_FILE (account endpoint, bucket and
the bucket-scoped API token), or run this again with R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and
R2_SECRET_ACCESS_KEY set. See PRODUCTION_DEPLOYMENT_GUIDE.md, "File storage (Cloudflare R2)".
R2
  exit 1
fi
BUCKET="$(env_value S3_BUCKET)"
S3_HOST="$(printf '%s' "$S3_ENDPOINT_VALUE" | sed -E 's|^https?://||; s|/.*$||')"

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
touch /var/log/clip-network-backup.log
chown "$DEPLOY_USER:$DEPLOY_USER" /var/log/clip-network-backup.log

step "Configuring Caddy for https://$APP_DOMAIN"
sed -e "s|__APP_DOMAIN__|$APP_DOMAIN|g" -e "s|__ACME_EMAIL__|$ACME_EMAIL|g" -e "s|__S3_BUCKET__|$BUCKET|g" -e "s|__S3_HOST__|$S3_HOST|g" \
  "$REPO_DIR/deploy/Caddyfile.template" > /etc/caddy/Caddyfile
mkdir -p /var/log/caddy && chown caddy:caddy /var/log/caddy
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl enable caddy >/dev/null
systemctl reload caddy || systemctl restart caddy

step "Building and starting the stack (the first build takes 10-20 minutes)"
"${COMPOSE[@]}" up -d --build

step "Waiting for the API to become healthy"
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:8080/api/readyz >/dev/null 2>&1; then break; fi
  sleep 5
done
"${COMPOSE[@]}" ps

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
  echo "R2 media has no second copy. Set BACKUP_RCLONE_REMOTE or BACKUP_RESTIC_REPOSITORY before launch." >&2
fi

cat <<DONE

Clip Network is running at https://$APP_DOMAIN

Next:
  1. Open https://$APP_DOMAIN/register and create your own account (verify the email, or sign in
     with Google once it is set up).
  2. Make that account the platform admin:
       ${COMPOSE[*]} exec api node apps/api/dist/provision-admin.js your@email.com
  3. In the app: Control Center > Integrations. Add Stripe (then "Test key and create plan prices"
     and "Create webhook"), Resend for email, and each platform's OAuth keys. Register these
     redirect URIs with the platforms:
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
