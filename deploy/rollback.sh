#!/usr/bin/env bash
# Rolls the app back to the images that ran before the last deploy (clip-network-<service>:previous,
# kept by deploy/deploy.sh). Run as the deploy user on the VPS:
#
#   ./deploy/rollback.sh
#
# Only the api, worker and web images change. The database is NOT rolled back: migrations from the
# newer release stay applied, which is fine for additive migrations. If a migration must be undone,
# restore the pre-deploy dump from backups/postgres/ with scripts/restore-postgres.sh.
# The rolled-back images stay available as :rolled-back for inspection until the next deploy.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$REPO_DIR/.env.production"
COMPOSE=(docker compose -f "$REPO_DIR/docker-compose.prod.yml" --env-file "$ENV_FILE")
IMAGES=(clip-network-api clip-network-worker clip-network-web)
cd "$REPO_DIR"
step() { printf '==> %s\n' "$*"; }
# shellcheck source=deploy/switch-site.sh
source "$REPO_DIR/deploy/switch-site.sh"

if [[ ! -f "$ENV_FILE" ]]; then echo ".env.production is missing; nothing to roll back." >&2; exit 1; fi
# Keep on-disk media (MinIO) running when the server uses it.
if grep -qE '^STORAGE=local-minio\s*$' "$ENV_FILE"; then COMPOSE+=(--profile local-storage); fi

for image in "${IMAGES[@]}"; do
  if ! docker image inspect "$image:previous" >/dev/null 2>&1; then
    echo "No $image:previous image: there is no earlier deploy on this server to roll back to." >&2
    exit 1
  fi
done

echo "==> Switching to the previous images"
for image in "${IMAGES[@]}"; do
  if docker image inspect "$image:latest" >/dev/null 2>&1; then
    docker tag "$image:latest" "$image:rolled-back"
  fi
  docker tag "$image:previous" "$image:latest"
done

# The site moves over first, without a gap. If the previous version does not start, a site that still works is left as
# it is; one that is down is replaced by the full `up` below.
if site_running && ! switch_site; then
  if site_answers; then
    for image in "${IMAGES[@]}"; do
      if docker image inspect "$image:rolled-back" >/dev/null 2>&1; then docker tag "$image:rolled-back" "$image:latest"; fi
    done
    echo "The previous version did not start, so the current one keeps serving. Nothing was rolled back." >&2
    exit 1
  fi
  echo "The site is not answering; replacing its containers directly." >&2
fi

echo "==> Restarting the rest (the worker finishes its current job first, up to 10 minutes)"
# Readiness below decides success; `up` alone fails when a dependant waits on an unhealthy api.
"${COMPOSE[@]}" up -d --no-build --remove-orphans || true
point_nginx_at api web || true

echo "==> Waiting for the API"
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:8080/api/readyz >/dev/null 2>&1; then
    "${COMPOSE[@]}" ps
    echo "Rolled back. Redeploy a fixed commit with deploy/deploy.sh when ready."
    exit 0
  fi
  sleep 5
done
echo "The previous images did not become ready. Recent API logs:" >&2
"${COMPOSE[@]}" logs --tail 80 api >&2
exit 1
