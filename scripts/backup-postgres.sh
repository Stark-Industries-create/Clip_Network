#!/usr/bin/env bash
# Backs up the production stack: a verified PostgreSQL dump and, when configured, off-site copies of
# that dump (rclone and/or restic) and of the Cloudflare R2 media bucket (rclone).
#
#   ./scripts/backup-postgres.sh                     # everything that is configured
#   BACKUP_MEDIA=false BACKUP_OFFSITE=false ./scripts/backup-postgres.sh   # database dump only
#
# Settings come from the environment, falling back to .env.production (only the keys below are
# read; nothing from that file is printed):
#   BACKUP_DIR                    local backup folder (default ./backups)
#   BACKUP_RETENTION_DAYS         days of local database dumps to keep (default 14)
#   BACKUP_MEDIA                  copy the R2 media bucket to BACKUP_RCLONE_REMOTE (default true).
#                                 New and changed files only; files deleted in R2 are kept in the
#                                 copy. Media goes straight from R2 to the remote, never to this disk.
#   BACKUP_OFFSITE                push to the off-site targets below (default true)
#   BACKUP_RCLONE_REMOTE          rclone remote:path, e.g. b2:clip-network-backups
#   BACKUP_RESTIC_REPOSITORY      restic repository, e.g. s3:s3.amazonaws.com/bucket/clip-network
#   BACKUP_RESTIC_PASSWORD_FILE   file holding the restic repository password
#
# .env.production is NOT part of this backup: it holds ENCRYPTION_MASTER_KEY, without which saved
# integration keys and connected social accounts cannot be decrypted. Keep a copy of it in a
# password manager or other secure place, separately from these backups.
set -euo pipefail
umask 077

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_DIR"

ENV_FILE="${ENV_FILE:-.env.production}"
COMPOSE=(docker compose -f docker-compose.prod.yml)
if [[ -f "$ENV_FILE" ]]; then COMPOSE+=(--env-file "$ENV_FILE"); fi

log() { printf '[backup] %s\n' "$*"; }
fail() { printf '[backup] ERROR: %s\n' "$*" >&2; exit 1; }

# Value of KEY from the environment, else from the env file, else the default. Never echoed.
setting() {
  local key="$1" default="${2:-}" value
  value="${!key:-}"
  if [[ -z "$value" && -f "$ENV_FILE" ]]; then
    value="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true)"
    value="${value%\"}"; value="${value#\"}"
  fi
  printf '%s' "${value:-$default}"
}

BACKUP_DIR="$(setting BACKUP_DIR ./backups)"
RETENTION_DAYS="$(setting BACKUP_RETENTION_DAYS 14)"
POSTGRES_USER="$(setting POSTGRES_USER clipnetwork)"
POSTGRES_DB="$(setting POSTGRES_DB clipnetwork)"
S3_BUCKET="$(setting S3_BUCKET clip-network-media)"
BACKUP_MEDIA="$(setting BACKUP_MEDIA true)"
BACKUP_OFFSITE="$(setting BACKUP_OFFSITE true)"
RCLONE_REMOTE="$(setting BACKUP_RCLONE_REMOTE)"
RESTIC_REPOSITORY_VALUE="$(setting BACKUP_RESTIC_REPOSITORY)"
RESTIC_PASSWORD_FILE_VALUE="$(setting BACKUP_RESTIC_PASSWORD_FILE)"

[[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || fail "BACKUP_RETENTION_DAYS must be a whole number of days."

mkdir -p "$BACKUP_DIR/postgres"
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="$BACKUP_DIR/postgres/clipnetwork_${TIMESTAMP}.sql.gz"
PARTIAL="$OUT_FILE.partial"
trap 'rm -f "$PARTIAL"' EXIT

# --- PostgreSQL -------------------------------------------------------------------------------
log "Dumping PostgreSQL database $POSTGRES_DB to $OUT_FILE"
"${COMPOSE[@]}" exec -T postgres \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner \
  | gzip -9 > "$PARTIAL"

# A dump that pg_dump finished writes this footer; an empty or truncated one does not.
gzip -t "$PARTIAL" || fail "The dump is not a valid gzip file."
DUMP_BYTES="$(gzip -dc "$PARTIAL" | wc -c | tr -d ' ')"
[[ "$DUMP_BYTES" -gt 0 ]] || fail "The dump is empty."
gzip -dc "$PARTIAL" | tail -n 20 | grep -c 'PostgreSQL database dump complete' >/dev/null \
  || fail "The dump is incomplete (no completion marker)."
gzip -dc "$PARTIAL" | grep -c 'CREATE TABLE' >/dev/null || fail "The dump contains no tables."
mv "$PARTIAL" "$OUT_FILE"
log "Database dump verified ($DUMP_BYTES bytes uncompressed, $(du -h "$OUT_FILE" | cut -f1) on disk)"

# Older layouts kept dumps directly in BACKUP_DIR; retention covers both places.
find "$BACKUP_DIR" "$BACKUP_DIR/postgres" -maxdepth 1 -name 'clipnetwork_*.sql.gz' -mtime +"$RETENTION_DAYS" -delete

# --- Off-site copies --------------------------------------------------------------------------
if [[ "$BACKUP_OFFSITE" == "true" ]]; then
  if [[ -n "$RCLONE_REMOTE" ]]; then
    command -v rclone >/dev/null || fail "BACKUP_RCLONE_REMOTE is set but rclone is not installed."
    log "Copying the database dump to the rclone remote"
    rclone copy --quiet "$OUT_FILE" "${RCLONE_REMOTE%/}/postgres/"
    if [[ "$BACKUP_MEDIA" == "true" ]]; then
      # The R2 source is defined through environment variables for this one command, so the token
      # never appears on a command line, in rclone's config file or in this log.
      log "Copying the R2 media bucket $S3_BUCKET to the rclone remote (new and changed files)"
      RCLONE_CONFIG_CLIPR2_TYPE=s3 \
      RCLONE_CONFIG_CLIPR2_PROVIDER=Cloudflare \
      RCLONE_CONFIG_CLIPR2_ENDPOINT="$(setting S3_ENDPOINT)" \
      RCLONE_CONFIG_CLIPR2_ACCESS_KEY_ID="$(setting S3_ACCESS_KEY_ID)" \
      RCLONE_CONFIG_CLIPR2_SECRET_ACCESS_KEY="$(setting S3_SECRET_ACCESS_KEY)" \
      RCLONE_CONFIG_CLIPR2_NO_CHECK_BUCKET=true \
        rclone copy --quiet "clipr2:$S3_BUCKET" "${RCLONE_REMOTE%/}/media/$S3_BUCKET/"
    fi
  elif [[ "$BACKUP_MEDIA" == "true" ]]; then
    log "BACKUP_RCLONE_REMOTE is not set: the R2 media bucket has no backup copy."
  fi

  if [[ -n "$RESTIC_REPOSITORY_VALUE" ]]; then
    command -v restic >/dev/null || fail "BACKUP_RESTIC_REPOSITORY is set but restic is not installed."
    [[ -n "$RESTIC_PASSWORD_FILE_VALUE" && -r "$RESTIC_PASSWORD_FILE_VALUE" ]] \
      || fail "Set BACKUP_RESTIC_PASSWORD_FILE to a readable file with the restic password."
    export RESTIC_REPOSITORY="$RESTIC_REPOSITORY_VALUE" RESTIC_PASSWORD_FILE="$RESTIC_PASSWORD_FILE_VALUE"
    restic cat config >/dev/null 2>&1 || { log "Initialising the restic repository"; restic init --quiet; }
    log "Sending a restic snapshot"
    # restic covers the database dump; the R2 media copy goes through rclone (see BACKUP_MEDIA).
    restic backup --quiet --tag clip-network "$OUT_FILE"
    restic forget --quiet --tag clip-network --keep-daily "$RETENTION_DAYS" --keep-weekly 8 --keep-monthly 6 --prune
  fi

  if [[ -z "$RCLONE_REMOTE" && -z "$RESTIC_REPOSITORY_VALUE" ]]; then
    log "No off-site target configured (BACKUP_RCLONE_REMOTE / BACKUP_RESTIC_REPOSITORY): backups stay on this server only."
  fi
fi

log "Done."
