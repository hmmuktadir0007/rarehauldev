# Rarehaul — multi-SKU e-commerce platform

A full e-commerce platform (storefront + Shopify-style admin) for **Rarehaul**,
built to the specification in `SPEC.md`. Bangladesh-first: BDT currency,
Asia/Dhaka timezone, Bengali + English, Cash on Delivery, bKash, Nagad and
SSLCommerz (Phase 6).

- **Production domain (decided 2026-12-06): `rarehaul.store` (apex).**
  DNS/deployment wiring is a later phase — nothing has been pointed at it yet.
  `rarehaul.com` stays as the live WordPress trading-card guides site; do not touch it.
- **Phase 1 (Foundation) is built.** See `CHANGELOG.md` for what is done and
  what is not. Phases 2–8 are planned, not built.

## Repository layout (spec §2)

```
apps/storefront/          Single Next.js app (App Router, TypeScript strict)
                          — storefront + /admin route group (see DECISIONS.md)
packages/db/              Prisma schema, migrations, seed (Postgres 16)
packages/core/            Business logic only: money, variants, inventory,
                          pricing, phone, SKU/barcode, slug, validation, RBAC,
                          audit log, time, passwords (no UI code)
packages/theme-engine/    Liquid renderer skeleton, schema + theme validation
packages/payments/        Payment adapters: SSLCommerz, bKash, Nagad, COD
                          (real sandbox mapping + clearly-labelled simulation
                          mode when no credentials are configured)
packages/jobs/            Background job contract (BullMQ wiring in Phase 5/6)
packages/importers/       Source adapter interface + typed errors (Phase 7)
packages/ui/              Design tokens (spec §3.1)
themes/default/           Default theme (spec §3A.3 structure)
```

## Prerequisites

- Node.js 20+ and npm (npm workspaces; no pnpm on this machine)
- Docker + Docker Compose for local Postgres 16 + Redis (optional in Phase 1 —
  the preview storefront renders from seed data without a live database)

## Setup (fresh machine)

```bash
cp .env.example .env          # repo root: used by Prisma scripts
cp .env.example apps/storefront/.env   # Next.js loads env from the app dir
# fill in secrets; never commit a real .env (both paths are git-ignored)
npm install

# Optional: start Postgres + Redis (needed for the real DB, Phases 2+)
docker compose up -d

On this VM there is no Docker, so Postgres 16 was installed via apt instead
(lean sources file, `noble noble-security` only). The cluster is already up:
role `ecommerce` / password `ecommerce_dev`, databases `ecommerce` (seeded)
and `ecommerce_test` (integration tests). If Postgres is not running:
`pg_ctlcluster 16 main start` (policy-rc.d blocks auto-start; no systemd
here). The DB tests need `TEST_DATABASE_URL` exported — `npm test` in
`packages/db` sets `DATABASE_URL` from it automatically.

# Generate the seed data (3 categories, 10 products, one 3-axis/40-variant
# product, one size chart in cm) and hash the dev admin password:
cd packages/db && node seed/generate-seed.mjs && cd ../..
# This writes seed/seed-data.json (full, server-only) and
# seed/seed-public.json (catalogue only, no users — safe for the browser).

With a live Postgres:

```bash
npm run db:migrate --workspace=@ecommerce/db   # prisma migrate dev
npm run db:seed --workspace=@ecommerce/db      # upserts seed data (idempotent)
```

## Running

```bash
npm run dev        # http://localhost:3000 — storefront + /admin
npm run build      # production build
npm start          # serve the production build
```

The app **refuses to start** if a required environment variable is missing
(`DATABASE_URL`, `REDIS_URL`, `NEXTAUTH_SECRET`, `NEXTAUTH_URL`) and prints
the missing variable name. See `src/lib/env.ts` and `.env.example` (every
variable is documented there).

## Seeded admin login (DEV ONLY)

- URL: http://localhost:3000/admin/login
- Email: `admin@store.local` (from `ADMIN_SEED_EMAIL`)
- Password: `Admin123456` (from `ADMIN_SEED_PASSWORD`, min 10 chars, Argon2id)

Change these before any real deployment. Roles: Owner, Admin, Catalogue
Manager, Order Manager, Support, Read-only — permissions are checked
server-side (`packages/core/src/rbac.ts`).

## Tests

```bash
npm test                          # Vitest, packages/core, with coverage (247 tests)
npm test --workspace=@ecommerce/theme-engine  # Liquid engine: renderer, schema, linter, ZIP, scope (53 tests)
npm test --workspace=@ecommerce/db  # integration tests vs live Postgres 16 (118 tests incl. source imports)
npm test --workspace=@ecommerce/payments  # payment adapters, simulation mode, webhook idempotency (10 tests)
npm test --workspace=@ecommerce/storefront  # storefront lib tests (39 incl. checkout + webhook store + source-import UI helpers)
npm run test:all                  # all workspace test suites (549 tests)
npx tsx scripts/e2e-catalogue.mjs # end-to-end vs a running server (needs ADMIN_PASSWORD)
npx tsx scripts/e2e-storefront.mjs # Phase 3 storefront checks vs a running server (needs ADMIN_PASSWORD)
node scripts/e2e-theme.mjs      # Phase 3A theme checks vs a running server (needs ADMIN_PASSWORD)
npx tsx scripts/e2e-sizecharts.mjs # Phase 4 size-chart checks vs a running server (needs ADMIN_PASSWORD)
npx tsx scripts/e2e-batch.mjs   # Phase 5 batch-import checks vs a freshly started server (needs ADMIN_PASSWORD)
npx tsx scripts/e2e-checkout.mjs # Phase 6 checkout/orders/payments checks vs a freshly started server (needs ADMIN_PASSWORD; reads DATABASE_URL, JOB_TICK_KEY, ENCRYPTION_KEY from apps/storefront/.env)
npx tsx scripts/e2e-import.mjs  # Phase 7 source-import checks vs a freshly started server (needs ADMIN_PASSWORD; runs its own local robots/image test servers on 127.0.0.1)
node scripts/reseed-theme.mjs   # dev: sync repo theme files into the live theme (needs ADMIN_PASSWORD)
```

E2E runs need a freshly started production server (see the cold-start
probe note in DECISIONS.md) and the seed admin password from `.env`
(`ADMIN_SEED_PASSWORD`):

```bash
npm run build && PORT=3000 npm start   # from the repo root
ADMIN_PASSWORD=$(python3 -c "import re;print(re.search(r'^ADMIN_SEED_PASSWORD=(.*)$', open('.env').read(), re.M).group(1).strip('\"'))") npx tsx --env-file=.env scripts/e2e-batch.mjs http://localhost:3000
```

Batch serving check: `next start` serves only the `public/` tree as it
was when the server started, so images uploaded during the run 404
until a restart. Run the main batch E2E with `E2E_KEEP=1`, restart the
server, then verify serving and clean up with:

```bash
E2E_KEEP=1 npx tsx --env-file=.env scripts/e2e-batch.mjs http://localhost:3000
# restart the production server, then:
npx tsx --env-file=.env scripts/e2e-batch.mjs --serve-only
```

(On S3/R2, the production storage path, uploaded files serve
immediately and no restart is needed.)

Lighthouse (PDP, mobile): Chrome is not installed on this VM. Use the
sandboxed Chromium kept current in the image:

```bash
CHROME_PATH=/opt/hatch/bin/hatch-chromium-sandbox npx lighthouse \
  http://localhost:3000/products/classic-cotton-tee \
  --preset=desktop --only-categories=performance,accessibility,best-practices,seo \
  --output=json --output-path=/tmp/rh-lighthouse.json --chrome-flags="--headless=new --no-sandbox"
```

(Use `--preset=mobile` for the mobile score; the acceptance bar is mobile 85+.)

Target: ≥80% coverage on business-logic modules. The concurrency rule
(50 simultaneous orders for 10 units → exactly 10 succeed) is covered by a
pure-function test in `packages/core/tests/inventory.test.ts`; the live-DB
version lands with Phase 6.

## Deploying

Phase 1 is local-only. The intended production path (later phase):

1. Provision managed Postgres 16 + Redis (or a VPS with Docker Compose).
2. Set the production env vars (see `.env.example`); generate a real
   `NEXTAUTH_SECRET` (`openssl rand -base64 32`).
3. `npm run db:migrate` + `npm run db:seed`, then change the seeded admin password.
4. Build and serve the Next.js app (`npm run build && npm start`), behind
   HTTPS. Point `rarehaul.store` (apex) at it — DNS wiring is a later phase
   and must be done deliberately; the apex currently has no records.

## Backups

Backups run outside the app (spec §13). Recommended, to be automated in
Phase 8:

```bash
# Postgres (daily)
pg_dump "$DATABASE_URL" > "backup-$(date +%F).sql"
# Upload the dump + the uploads bucket to off-site storage, keep 30 days.
```

> **Dev-DB warning (2026-12-06):** Postgres data lives in `/var/lib`,
> which does not survive a VM reboot — the dev cluster was wiped by a
> reboot mid-Phase 3. The database is rebuildable from the repo in
> minutes (see below), but take a `pg_dump` before any long session.
> Rebuild after a wipe: `pg_ctlcluster 16 main start`, recreate the
> `ecommerce` role + `ecommerce`/`ecommerce_test` databases (password
> from `.env` `DATABASE_URL`), then:
>
> ```bash
> npx prisma migrate deploy --schema packages/db/prisma/schema.prisma
> npm run db:seed
> # then re-run the catalogue e2e to recreate the 60-variant test product:
> ADMIN_PASSWORD=<seed password> npx tsx scripts/e2e-catalogue.mjs http://localhost:3100
> ```

The seed file (`packages/db/seed/seed-data.json`) can rebuild the demo
catalogue at any time; it is not a substitute for a real backup.

## Decisions

See `DECISIONS.md` (every default chosen) and `CHANGELOG.md` (per-phase log).
