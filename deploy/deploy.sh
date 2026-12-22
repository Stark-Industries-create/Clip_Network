#!/usr/bin/env bash
# Deploys the latest code on the VPS: backs up the database, pulls, builds new images, applies
# database migrations and restarts. Run it as the deploy user (see deploy/setup-vps.sh), not root:
#
#   ./deploy/deploy.sh            # pull the current branch, then rebuild
#   ./deploy/deploy.sh --no-pull  # rebuild what is already on disk (e.g. after rsync or CI's merge)
#
# The images that were running before are kept as clip-network-<service>:previous. If the build,
# the migrations or the readiness check fails, the previous images are put back automatically;
# deploy/rollback.sh does the same by hand later.
set -euo pipefail
# Nothing here reads input. Without this, `sudo ... deploy.sh | tail` from a web console gave docker compose exec a
# terminal it could not read in the background, and the database backup stopped (state T) forever.
exec </dev/null

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$REPO_DIR/.env.production"
COMPOSE=(docker compose -f "$REPO_DIR/docker-compose.prod.yml" --env-file "$ENV_FILE")
IMAGES=(clip-network-api clip-network-worker clip-network-web)
MIGRATE=(sh -ec 'cd /app/apps/api && node node_modules/prisma/build/index.js migrate deploy --schema=prisma/schema.postgresql.prisma')
cd "$REPO_DIR"

step() { printf '==> %s\n' "$*"; }

# Tells Bing, Yandex and the other IndexNow search engines that the public pages may have changed, so they
# re-crawl them soon instead of on their own schedule. The key is public by design: search engines check it
# against /<key>.txt on the site (apps/web/public). Best effort: a failure never fails the deploy.
INDEXNOW_KEY=79d058a18bbce9aeb2c3113d5c601d09
env_value() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- | tr -d '"\r'; }
ping_indexnow() {
  local site host urls
  site="$(env_value PUBLIC_SITE_URL)"
  [[ -n "$site" ]] || site="$(env_value PUBLIC_APP_URL)"
  [[ "$site" == https://* ]] || return 0
  site="${site%/}"
  host="${site#https://}"
  host="${host%%/*}"
  # The sitemap lists absolute URLs on the public site; quote each one for the JSON body.
  urls="$(curl -fsS --max-time 10 http://127.0.0.1:8080/sitemap.xml \
    | grep -o '<loc>[^<]*</loc>' | sed -e 's#</*loc>##g' -e 's/.*/"&"/' | paste -sd, -)" || return 0
  [[ -n "$urls" ]] || return 0
  step "Asking search engines to re-crawl the public pages (IndexNow)"
  curl -fsS --max-time 15 -o /dev/null -H 'Content-Type: application/json; charset=utf-8' \
    -d "{\"host\":\"$host\",\"key\":\"$INDEXNOW_KEY\",\"keyLocation\":\"$site/$INDEXNOW_KEY.txt\",\"urlList\":[$urls]}" \
    https://api.indexnow.org/indexnow || echo "IndexNow ping failed (the deploy itself is fine)." >&2
}

if [[ $EUID -eq 0 ]]; then
  echo "Warning: running as root. Deploys are meant to run as the deploy user created by setup-vps.sh." >&2
fi
if [[ ! -f "$ENV_FILE" ]]; then echo "Run deploy/setup-vps.sh first (.env.production is missing)." >&2; exit 1; fi
if grep -qE '^STORAGE=local-minio\s*$' "$ENV_FILE"; then
  # Beta option: media in MinIO on this server (docker-compose.prod.yml, local-storage profile).
  COMPOSE+=(--profile local-storage)
# Otherwise media lives in Cloudflare R2. A server still on the old MinIO setup must move its media
# first, or this deploy would start the app against an empty bucket.
elif ! grep -qE '^S3_ENDPOINT=https://[^/]+\.r2\.cloudflarestorage\.com/?$' "$ENV_FILE"; then
  echo "S3_ENDPOINT in .env.production is not a Cloudflare R2 endpoint. Move the media first:" >&2
  echo "  R2_ACCOUNT_ID=... R2_BUCKET=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... ./scripts/migrate-minio-to-r2.sh" >&2
  echo "then 'sudo ./deploy/setup-vps.sh <domain> <email>' once (it points Caddy at R2). See PRODUCTION_DEPLOYMENT_GUIDE.md." >&2
  exit 1
fi
if ! grep -qE '^STORAGE=local-minio\s*$' "$ENV_FILE" && grep -qs '127.0.0.1:9000' /etc/caddy/Caddyfile; then
  echo "Caddy still sends media requests to MinIO. Run 'sudo ./deploy/setup-vps.sh <domain> <email>' once to point it at R2." >&2
  exit 1
fi

# Put the images that were running before this deploy back under :latest.
restore_previous_images() {
  local image restored=0
  for image in "${IMAGES[@]}"; do
    if docker image inspect "$image:previous" >/dev/null 2>&1; then
      docker tag "$image:previous" "$image:latest"
      restored=1
    fi
  done
  return $(( restored == 1 ? 0 : 1 ))
}

wait_until_ready() {
  for _ in $(seq 1 60); do
    if curl -fsS http://127.0.0.1:8080/api/readyz >/dev/null 2>&1; then return 0; fi
    sleep 5
  done
  return 1
}

if "${COMPOSE[@]}" ps --status running --services 2>/dev/null | grep -cx postgres >/dev/null; then
  step "Backing up the database before deploying"
  BACKUP_DIR="$REPO_DIR/backups" BACKUP_MEDIA=false BACKUP_OFFSITE=false ./scripts/backup-postgres.sh
fi

if [[ "${1:-}" != "--no-pull" && -d .git ]]; then
  step "Pulling the latest code"
  git pull --ff-only
fi

step "Keeping the current images as :previous for rollback"
for image in "${IMAGES[@]}"; do
  if docker image inspect "$image:latest" >/dev/null 2>&1; then
    docker tag "$image:latest" "$image:previous"
  fi
done

step "Building new images (the running containers keep serving meanwhile)"
if ! "${COMPOSE[@]}" build; then
  echo "The build failed; the running containers were not touched." >&2
  restore_previous_images || true
  exit 1
fi

step "Applying database migrations"
"${COMPOSE[@]}" up -d --wait postgres
if ! "${COMPOSE[@]}" run --rm --no-deps -T api "${MIGRATE[@]}"; then
  echo "Database migrations failed; keeping the previous images running." >&2
  echo "Inspect with: ${COMPOSE[*]} run --rm --no-deps api node apps/api/node_modules/prisma/build/index.js migrate status --schema=apps/api/prisma/schema.postgresql.prisma" >&2
  echo "The pre-deploy database backup is in $REPO_DIR/backups/postgres/ (restore with scripts/restore-postgres.sh)." >&2
  restore_previous_images || true
  exit 1
fi

# The site first, by itself: replacing everything in one go kept it down for as long as the worker took to finish its
# current job (up to nine minutes of 502 on 2026-12-23). Skipped on a first install, where the full `up` below also
# starts what the api needs.
# `up` fails when the new api never turns healthy. Under set -e that would exit before the rollback below, so its result
# is left to the readiness check.
started=1
if [[ -n "$("${COMPOSE[@]}" ps -q --status running api)" ]]; then
  step "Switching the site to the new images"
  "${COMPOSE[@]}" up -d --no-build --no-deps --wait --wait-timeout 300 api || started=0
  if [[ $started -eq 1 ]]; then "${COMPOSE[@]}" up -d --no-build --no-deps --wait --wait-timeout 300 web || started=0; fi
  # nginx resolves api/web once at start; recreated containers may have new addresses.
  "${COMPOSE[@]}" restart nginx || true
fi
if [[ $started -eq 1 ]]; then
  step "Restarting the rest (the worker finishes its current job first, up to 10 minutes; the site stays up)"
  "${COMPOSE[@]}" up -d --no-build --remove-orphans || started=0
  "${COMPOSE[@]}" restart nginx || true
fi

step "Waiting for the API"
if [[ $started -eq 1 ]] && wait_until_ready; then
  "${COMPOSE[@]}" ps
  # Removes only untagged images; :latest and :previous are kept for the next rollback.
  docker image prune -f >/dev/null
  # The BuildKit cache otherwise grows with every deploy until the disk fills.
  docker builder prune -f --filter until=168h >/dev/null || true
  ping_indexnow || true
  echo "Deployed."
  exit 0
fi

echo "The API did not become ready. Recent API logs:" >&2
"${COMPOSE[@]}" logs --tail 80 api >&2
if restore_previous_images; then
  echo "Rolling back to the previous images." >&2
  "${COMPOSE[@]}" up -d --no-build --remove-orphans || true
  "${COMPOSE[@]}" restart nginx || true
  if wait_until_ready; then
    echo "Rolled back: the previous version is serving again. Migrations applied by this deploy stay in place." >&2
  else
    echo "The previous version did not become ready either. Check '${COMPOSE[*]} logs'." >&2
  fi
fi
exit 1
