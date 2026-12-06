#!/bin/sh
# Rarehaul one-minute job tick (spec §9): releases expired reservations,
# flips due scheduled publishes, and picks up source-import retry work.
# Called every minute by cron (see README "Background jobs"). It only
# does work while the production server is running; when the server is
# down curl fails silently and the next minute retries — the tick
# endpoint is idempotent, so a missed minute is harmless.
#
# Usage (dev VM): add to crontab —
#   * * * * * /home/hatch/workspace/ecommerce-store/scripts/tick-cron.sh >> /tmp/rarehaul-tick.log 2>&1
# The script reads JOB_TICK_KEY + the base URL from
# apps/storefront/.env (same file the server reads).
set -eu
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BASE_URL="${RAREHAUL_BASE_URL:-http://localhost:3000}"
KEY="$(grep -E '^JOB_TICK_KEY=' "$REPO_DIR/apps/storefront/.env" | cut -d= -f2- | tr -d '"' | tr -d "'")"
if [ -z "$KEY" ]; then
  echo "tick-cron: JOB_TICK_KEY is not set in apps/storefront/.env" >&2
  exit 1
fi
curl -fsS -H "x-rarehaul-job-key: $KEY" "$BASE_URL/api/jobs/tick"
