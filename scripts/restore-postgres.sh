#!/usr/bin/env sh
set -eu

# The production compose file requires its env file for variable checks, even for exec.
ENV_FILE="${ENV_FILE:-.env.production}"
COMPOSE_ENV=""
if [ -f "${ENV_FILE}" ]; then COMPOSE_ENV="--env-file ${ENV_FILE}"; fi

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <path-to-backup.sql.gz>"
  exit 1
fi

BACKUP_FILE="$1"
if [ ! -f "${BACKUP_FILE}" ]; then
  echo "Backup file not found: ${BACKUP_FILE}"
  exit 1
fi

# Stop writers first so the restore is not mixed with live writes.
echo "[restore] Stopping api and worker..."
docker compose -f docker-compose.prod.yml ${COMPOSE_ENV} stop api worker

echo "[restore] Restoring ${BACKUP_FILE} into PostgreSQL (one transaction; any error rolls it all back)..."
gunzip -c "${BACKUP_FILE}" | docker compose -f docker-compose.prod.yml ${COMPOSE_ENV} exec -T postgres \
  psql -v ON_ERROR_STOP=1 --single-transaction -U "${POSTGRES_USER:-clipnetwork}" -d "${POSTGRES_DB:-clipnetwork}"

echo "[restore] Starting api and worker..."
docker compose -f docker-compose.prod.yml ${COMPOSE_ENV} up -d api worker

echo "[restore] Verification count check:"
docker compose -f docker-compose.prod.yml ${COMPOSE_ENV} exec -T postgres \
  psql -U "${POSTGRES_USER:-clipnetwork}" -d "${POSTGRES_DB:-clipnetwork}" \
  -c "SELECT count(*) AS workspaces FROM \"Workspace\";"
