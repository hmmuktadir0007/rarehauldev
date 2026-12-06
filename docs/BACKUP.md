# Backup and restore — Rarehaul

Backups run **outside the app** (spec §13): a `pg_dump` on a schedule,
taken by the operator, not by the web process. This runbook is the
procedure; the script is `scripts/backup-db.sh`.

## What to back up

- **Postgres database `ecommerce`** — everything: products, variants,
  inventory, orders, customers, discounts, themes (including every theme
  version), size charts, import jobs, settings, audit log. This is the
  only state that matters; the code lives in git.
- **Uploaded files** (`apps/storefront/public/uploads/` on the local-disk
  backend) — product/import images. On S3/R2, the bucket is the backup
  (enable bucket versioning there); the local-disk backend must be copied
  with the dump (e.g. `tar -czf uploads-<date>.tar.gz public/uploads`).
- **`.env`** (secrets) — backed up separately, encrypted, never in git and
  never next to the database dump.

## How (take a backup)

```bash
# From the repo root. DATABASE_URL comes from .env when unset.
./scripts/backup-db.sh            # writes backups/ecommerce-<UTC timestamp>.dump
./scripts/backup-db.sh /mnt/backups   # explicit output directory
```

The script writes a compressed custom-format dump plus a `.sha256`
checksum file. Suggested schedule: **daily 03:00 Asia/Dhaka**, keep
**30 days** (the `backups.retentionDays` setting records the schedule;
the app does not run the dump itself). On the VPS, add a cron entry:

```cron
0 3 * * * cd /opt/rarehaul && ./scripts/backup-db.sh /mnt/backups >> /var/log/rarehaul-backup.log 2>&1
```

## Restore (verify a backup — do this after every schedule change)

Restores go to a **scratch database**, never over the live one, until the
dump is proven:

```bash
# 1. Check the checksum.
sha256sum -c backups/ecommerce-<timestamp>.dump.sha256

# 2. Create an empty scratch database and restore into it.
createdb ecommerce_restore_test
pg_restore --dbname=ecommerce_restore_test --clean --if-exists backups/ecommerce-<timestamp>.dump

# 3. Verify row counts match the live database (spot-check the big tables).
psql "$DATABASE_URL" -Atc "SELECT 'products', count(*) FROM products"
psql ecommerce_restore_test -Atc "SELECT 'products', count(*) FROM products"
# Repeat for variants, orders, customers, themes, audit_logs.

# 4. Only then, if a real restore is needed: stop the app, drop + recreate
#    the live database, restore the dump into it, restart the app, and
#    re-run the smoke checks (home page 200, admin login, one PDP).
```

## Last verified restore (this VM, Phase 8 hardening)

- Dump: `backups/ecommerce-20261207T<time>Z.dump` (see the file's
  timestamp; exact name in CHANGELOG.md §0.9.0).
- Restored into scratch database `ecommerce_restore_test` with
  `pg_restore --clean --if-exists`; row counts for products, variants,
  orders, customers, themes and audit_logs matched the live database.
- The scratch database was dropped after verification.

## Retention

Keep 30 days of daily dumps (see the `backups` settings page). Old dumps
are deleted by the operator's retention job, not by the app.
