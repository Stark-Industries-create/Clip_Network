#!/usr/bin/env bash
# One-time move of an existing server's media from the bundled MinIO to Cloudflare R2. Run it on the
# VPS as the deploy user, from the repository root, after creating the R2 bucket and its API token:
#
#   R2_ACCOUNT_ID=... R2_BUCKET=clip-network-media R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... \
#     ./scripts/migrate-minio-to-r2.sh
#
# What it does:
#   1. Starts a temporary MinIO on the old minio_data volume (no published port) and copies every
#      object to R2 with rclone, keeping the object keys the database refers to.
#   2. Checks that every object arrived (rclone check, one way).
#   3. Saves a copy of .env.production and switches its S3_* lines to R2.
# The old volume is left untouched. Delete it yourself once the app works on R2:
#   docker volume rm <name printed below>
# Then run 'sudo ./deploy/setup-vps.sh <domain> <email>' once (points Caddy at R2) and deploy.
#
# Safe to re-run: rclone only sends files that are missing or changed. Secrets go to the containers
# through a private env file, never on a command line or in this output.
set -euo pipefail
umask 077

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$REPO_DIR/.env.production"
MINIO_IMAGE="pgsty/minio:RELEASE.2026-08-04T00-00-00Z@sha256:b6bfe7239bfc83fb90d31612d9704d86039dd714f7904b3f1ad68f211e602372"
RCLONE_IMAGE="rclone/rclone:1.68.2"
NAME="clip-network-minio-migrate"

log() { printf '[migrate] %s\n' "$*"; }
fail() { printf '[migrate] ERROR: %s\n' "$*" >&2; exit 1; }
env_value() { grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'; }

[[ -f "$ENV_FILE" ]] || fail ".env.production not found in $REPO_DIR."
for name in R2_ACCOUNT_ID R2_BUCKET R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY; do
  [[ -n "${!name:-}" ]] || fail "Set $name (see the comment at the top of this script)."
  [[ "${!name}" =~ ^[A-Za-z0-9._-]+$ ]] || fail "$name contains unexpected characters."
done

OLD_BUCKET="$(env_value S3_BUCKET)"; OLD_BUCKET="${OLD_BUCKET:-clip-network-media}"
# Newer installs have a separate MinIO root account; older ones used the S3 key as the root.
MINIO_USER="$(env_value MINIO_ROOT_USER)"; MINIO_USER="${MINIO_USER:-$(env_value S3_ACCESS_KEY_ID)}"
MINIO_PASSWORD="$(env_value MINIO_ROOT_PASSWORD)"; MINIO_PASSWORD="${MINIO_PASSWORD:-$(env_value S3_SECRET_ACCESS_KEY)}"
[[ -n "$MINIO_USER" && -n "$MINIO_PASSWORD" ]] || fail "No MinIO credentials found in .env.production."

mapfile -t VOLUMES < <(docker volume ls --format '{{.Name}}' | grep -E '(^|_)minio_data$' || true)
[[ ${#VOLUMES[@]} -eq 1 ]] || fail "Expected exactly one *_minio_data volume, found ${#VOLUMES[@]}: ${VOLUMES[*]:-none}."
VOLUME="${VOLUMES[0]}"
R2_ENDPOINT="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"

SECRETS="$(mktemp)"
cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker network rm "$NAME" >/dev/null 2>&1 || true
  rm -f "$SECRETS"
}
trap cleanup EXIT
cat > "$SECRETS" <<ENV
MINIO_ROOT_USER=$MINIO_USER
MINIO_ROOT_PASSWORD=$MINIO_PASSWORD
RCLONE_CONFIG_OLD_TYPE=s3
RCLONE_CONFIG_OLD_PROVIDER=Minio
RCLONE_CONFIG_OLD_ENDPOINT=http://$NAME:9000
RCLONE_CONFIG_OLD_ACCESS_KEY_ID=$MINIO_USER
RCLONE_CONFIG_OLD_SECRET_ACCESS_KEY=$MINIO_PASSWORD
RCLONE_CONFIG_R2_TYPE=s3
RCLONE_CONFIG_R2_PROVIDER=Cloudflare
RCLONE_CONFIG_R2_ENDPOINT=$R2_ENDPOINT
RCLONE_CONFIG_R2_ACCESS_KEY_ID=$R2_ACCESS_KEY_ID
RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=$R2_SECRET_ACCESS_KEY
RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
ENV

log "Starting a temporary MinIO on volume $VOLUME"
docker network create "$NAME" >/dev/null
docker run -d --name "$NAME" --network "$NAME" --env-file "$SECRETS" -v "$VOLUME:/data" "$MINIO_IMAGE" server /data >/dev/null

rclone() { docker run --rm --network "$NAME" --env-file "$SECRETS" "$RCLONE_IMAGE" "$@"; }
ready=0
for _ in $(seq 1 30); do
  if rclone lsd "old:" >/dev/null 2>&1; then ready=1; break; fi
  sleep 2
done
[[ $ready -eq 1 ]] || fail "The temporary MinIO did not start (check: docker logs $NAME)."

log "Copying bucket $OLD_BUCKET to R2 bucket $R2_BUCKET (only missing or changed files)"
rclone copy --transfers 8 --checkers 16 --stats 30s --stats-one-line "old:$OLD_BUCKET" "r2:$R2_BUCKET"
log "Checking that every object reached R2"
rclone check --one-way --size-only "old:$OLD_BUCKET" "r2:$R2_BUCKET" || fail "Some objects are missing in R2; run this script again."

BACKUP="$ENV_FILE.bak-$(date -u +%Y%m%dT%H%M%SZ)"
cp -p "$ENV_FILE" "$BACKUP"
APP_URL="$(env_value PUBLIC_APP_URL)"
sed -i \
  -e "s|^S3_ENDPOINT=.*|S3_ENDPOINT=$R2_ENDPOINT|" \
  -e "s|^S3_BUCKET=.*|S3_BUCKET=$R2_BUCKET|" \
  -e "s|^S3_ACCESS_KEY_ID=.*|S3_ACCESS_KEY_ID=$R2_ACCESS_KEY_ID|" \
  -e "s|^S3_SECRET_ACCESS_KEY=.*|S3_SECRET_ACCESS_KEY=$R2_SECRET_ACCESS_KEY|" \
  -e "s|^MINIO_ROOT_USER=|# Unused since the move to R2: MINIO_ROOT_USER=|" \
  -e "s|^MINIO_ROOT_PASSWORD=|# Unused since the move to R2: MINIO_ROOT_PASSWORD=|" \
  "$ENV_FILE"
if grep -qE '^S3_REGION=' "$ENV_FILE"; then
  sed -i "s|^S3_REGION=.*|S3_REGION=auto|" "$ENV_FILE"
else
  printf 'S3_REGION=auto\n' >> "$ENV_FILE"
fi
# Platforms that need a verified domain keep getting media links on the app's own domain.
grep -qE '^S3_PUBLIC_ENDPOINT=' "$ENV_FILE" || printf 'S3_PUBLIC_ENDPOINT=%s\n' "$APP_URL" >> "$ENV_FILE"
chmod 600 "$ENV_FILE"

cat <<DONE

[migrate] Media is in R2 and .env.production now points there (previous file: $BACKUP).
Next:
  1. Set the R2 bucket's CORS rule (PRODUCTION_DEPLOYMENT_GUIDE.md, "File storage (Cloudflare R2)").
  2. sudo ./deploy/setup-vps.sh <domain> <email>   # points Caddy's media route at R2
  3. ./deploy/deploy.sh
  4. Once clips play and publish from R2: docker volume rm $VOLUME
DONE
