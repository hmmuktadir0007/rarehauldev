#!/bin/sh
# Backup the Rarehaul Postgres database (spec §16 Phase 8 / docs/BACKUP.md).
#   DATABASE_URL=postgresql://... ./scripts/backup-db.sh [output-dir]
# Defaults: DATABASE_URL from the repo .env, output to ./backups/.
# Produces a timestamped, compressed pg_dump (custom format) + a SHA-256
# checksum file. Exits non-zero on any failure. Never prints the password.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${1:-$ROOT/backups}"
mkdir -p "$OUT_DIR"

if [ -z "${DATABASE_URL:-}" ]; then
  if [ -f "$ROOT/.env" ]; then
    # shellcheck disable=SC1091
    set -a; . "$ROOT/.env"; set +a
  fi
fi
if [ -z "${DATABASE_URL:-}" ]; then
  echo "backup-db.sh: DATABASE_URL is not set and no .env was found." >&2
  exit 1
fi

# pg_dump does not accept Prisma-style query parameters (?schema=public)
# in the connection string, so strip them (and the password stays in the
# URL — it is never printed).
CLEAN_URL="$(printf '%s' "$DATABASE_URL" | sed -E 's/\?.*$//')"
# Database name from the connection string (for the filename only).
DB_NAME="$(printf '%s' "$CLEAN_URL" | sed -E 's#^.*/([^/?]+).*#\1#')"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="$OUT_DIR/${DB_NAME}-${STAMP}.dump"

pg_dump --format=custom --no-owner --no-privileges --dbname="$CLEAN_URL" --file="$FILE"
sha256sum "$FILE" > "$FILE.sha256"

SIZE="$(du -h "$FILE" | cut -f1)"
echo "Backup written: $FILE ($SIZE)"
echo "Checksum:       $FILE.sha256"
echo "Verify with:    pg_restore --dbname=<scratch-db> --clean --if-exists $FILE"
