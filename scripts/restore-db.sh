#!/usr/bin/env bash
# Restore a backup-db.sh dump into a PostgreSQL database.
#
#   scripts/restore-db.sh <dump.sql.gz> [target-database]
#
# The target defaults to $POSTGRES_DB from .env. Restoring over the live
# database expects the API to be stopped first (no writers); the script
# refuses to run against the live DB unless RESTORE_FORCE=1 is set.
#
# To rehearse a restore safely, point it at a scratch database:
#   docker exec cftasktracker-postgres-1 createdb -U cftasktracker cftasktracker_restore_check
#   RESTORE_DB=cftasktracker_restore_check scripts/restore-db.sh backups/<dump>.sql.gz
#   ...compare row counts, then drop the scratch database.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTAINER="${POSTGRES_CONTAINER:-cftasktracker-postgres-1}"
DB_USER="${POSTGRES_USER:-cftasktracker}"

DUMP="${1:-}"
if [ -z "$DUMP" ] || [ ! -f "$DUMP" ]; then
  echo "Usage: scripts/restore-db.sh <dump.sql.gz> [target-database]" >&2
  exit 1
fi

# shellcheck disable=SC1091
[ -f "$ROOT_DIR/.env" ] && . "$ROOT_DIR/.env"
LIVE_DB="${POSTGRES_DB:-cftasktracker}"
TARGET="${2:-${RESTORE_DB:-$LIVE_DB}}"

if [ "$TARGET" = "$LIVE_DB" ] && [ "${RESTORE_FORCE:-0}" != "1" ]; then
  echo "ERROR: refusing to overwrite the live database '$LIVE_DB'." >&2
  echo "Stop the API first, then re-run with RESTORE_FORCE=1," >&2
  echo "or restore into a scratch database with RESTORE_DB=<name>." >&2
  exit 1
fi

echo "Restoring $DUMP → database '$TARGET' in container $CONTAINER"
gunzip -c "$DUMP" | docker exec -i "$CONTAINER" psql -U "$DB_USER" --dbname "$TARGET" -v ON_ERROR_STOP=1 --single-transaction

echo "Restore complete. Verify row counts before trusting it."