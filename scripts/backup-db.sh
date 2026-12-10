#!/usr/bin/env bash
# Back up the CFTaskTracker PostgreSQL database to a gzipped SQL dump.
#
#   scripts/backup-db.sh [output-directory]
#
# Defaults: container `cftasktracker-postgres-1`, database/user from the same
# env vars compose.yaml uses (or .env), output `./backups` (gitignored),
# retention 14 days (BACKUP_KEEP_DAYS, 0 keeps everything).
#
# The dump is plain SQL so `scripts/restore-db.sh` (or psql directly) can read
# it anywhere. Copy the output off-host on a schedule (cron/Task Scheduler) —
# a backup that lives on the same disk as the database is not a backup.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTAINER="${POSTGRES_CONTAINER:-cftasktracker-postgres-1}"
DB_NAME="${POSTGRES_DB:-cftasktracker}"
DB_USER="${POSTGRES_USER:-cftasktracker}"
OUT_DIR="${1:-$ROOT_DIR/backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

# shellcheck disable=SC1091
[ -f "$ROOT_DIR/.env" ] && . "$ROOT_DIR/.env"
DB_NAME="${POSTGRES_DB:-$DB_NAME}"
DB_USER="${POSTGRES_USER:-$DB_USER}"

mkdir -p "$OUT_DIR"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
FILE="$OUT_DIR/${DB_NAME}-${STAMP}.sql.gz"

echo "Backing up $DB_NAME from container $CONTAINER → $FILE"
docker exec "$CONTAINER" pg_dump -U "$DB_USER" --no-password --dbname "$DB_NAME" | gzip -9 > "$FILE"

# Verify the archive before anything else touches it.
gzip -t "$FILE"
SIZE="$(wc -c < "$FILE")"
if [ "$SIZE" -lt 1024 ]; then
  echo "ERROR: dump looks too small ($SIZE bytes); removing it." >&2
  rm -f "$FILE"
  exit 1
fi

if [ "$KEEP_DAYS" -gt 0 ]; then
  find "$OUT_DIR" -name "${DB_NAME}-*.sql.gz" -mtime "+${KEEP_DAYS}" -delete
fi

echo "Done: $FILE ($SIZE bytes). Remember to copy it off-host."