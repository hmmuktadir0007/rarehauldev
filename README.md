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
- Password: the value of `ADMIN_SEED_PASSWORD` in `.env` (dev default, min 10 chars, Argon2id)

Change these before any real deployment. Roles: Owner, Admin, Catalogue
Manager, Order Manager, Support, Read-only — permissions are checked
server-side (`packages/core/src/rbac.ts`).

## Tests

```bash
npm test                          # Vitest, packages/core, with coverage (311 tests)
npm test --workspace=@ecommerce/theme-engine  # Liquid engine: renderer, schema, linter, ZIP, scope (53 tests)
npm test --workspace=@ecommerce/db  # integration tests vs live Postgres 16 (164 tests incl. settings/reporting, themes, batch, MCP tokens)
npm test --workspace=@ecommerce/payments  # payment adapters, simulation mode, webhook idempotency (10 tests)
npm test --workspace=@ecommerce/storefront  # storefront lib tests (56 incl. checkout + webhook store + source-import UI helpers + MCP server tools)
npm run test:all                  # all workspace test suites (676 tests)
npx tsx scripts/e2e-catalogue.mjs # end-to-end vs a running server (needs ADMIN_PASSWORD)
npx tsx scripts/e2e-storefront.mjs # Phase 3 storefront checks vs a running server (needs ADMIN_PASSWORD)
node scripts/e2e-theme.mjs      # Phase 3A theme checks vs a running server (needs ADMIN_PASSWORD)
npx tsx scripts/e2e-sizecharts.mjs # Phase 4 size-chart checks vs a running server (needs ADMIN_PASSWORD)
npx tsx scripts/e2e-batch.mjs   # Phase 5 batch-import checks vs a freshly started server (needs ADMIN_PASSWORD)
npx tsx scripts/e2e-checkout.mjs # Phase 6 checkout/orders/payments checks vs a freshly started server (needs ADMIN_PASSWORD; reads DATABASE_URL, JOB_TICK_KEY, ENCRYPTION_KEY from apps/storefront/.env)
npx tsx scripts/e2e-import.mjs  # Phase 7 source-import checks vs a freshly started server (needs ADMIN_PASSWORD; runs its own local robots/image test servers on 127.0.0.1)
npx tsx scripts/e2e-discounts.mjs # Phase 8 discounts checks vs a freshly started server (needs ADMIN_PASSWORD)
npx tsx scripts/e2e-settings.mjs # Phase 8 settings/reporting/carried-fixes checks vs a freshly started server (needs ADMIN_PASSWORD)
npx tsx scripts/e2e-hardening.mjs # Phase 8 hardening checks vs a freshly started server (needs ADMIN_PASSWORD): CSP, CSRF, login rate limiting, per-account-type session expiry (decoded from the real cookie), Security settings page, auto-rollback on a simulated spike
npx tsx scripts/e2e-mcp.mjs     # Phase 9 MCP checks vs a freshly started server (needs ADMIN_PASSWORD): real SDK client over Streamable HTTP, token creation/revocation, scope denials, session binding, rate limiting, session termination
node scripts/reseed-theme.mjs   # dev: sync repo theme files into the live theme (needs ADMIN_PASSWORD)
```

## Security, accessibility, load and backup scripts (Phase 8 hardening)

```bash
node scripts/audit-security.mjs  # static security audit: RBAC gates on every admin API route/server action, input validation on mutating routes, CSP/CSRF/rate-limit controls (122 checks)
node scripts/secret-scan.mjs     # lightweight secret scanner over git-tracked files (run `node scripts/secret-scan.mjs .env apps/storefront/.env` to include the git-ignored env files)
npm run secret-scan               # same scanner via npm; a pre-commit hook lives in .githooks/pre-commit (install with scripts/install-hooks.sh) — it also runs gitleaks when installed
node scripts/a11y-audit.mjs      # axe-core WCAG 2.1 AA checks (jsdom) over home, PLP, PDP, bag, checkout, account login, search + keyboard/mobile/i18n source checks
node scripts/a11y-contrast.mjs   # WCAG contrast ratios for the theme colour tokens (10 pairs, AA)
node scripts/load-test.mjs        # load test vs the production build: CONCURRENCY=500 TOTAL=1000 (defaults), writes load-test-report.json
./scripts/backup-db.sh [dir]      # pg_dump (custom format) + sha256 checksum; see docs/BACKUP.md for the runbook
```

`npm audit` does **not** run on this VM (the registry audit endpoint is
blocked by policy, 403) — run it where registry access is allowed (VPS/CI)
and record the result; do not claim a pass from this machine.

E2E runs need a freshly started production server (see the cold-start
probe note in DECISIONS.md) and the seed admin password from `.env`
(`ADMIN_SEED_PASSWORD`):

```bash
npm run build && PORT=3000 npm start   # from the repo root
ADMIN_PASSWORD="$(sed -n 's/^ADMIN_SEED_PASSWORD=//p' .env | tr -d '"')" npx tsx --env-file=.env scripts/e2e-batch.mjs http://localhost:3000
```

Batch serving check (fixed in Phase 8): uploads used to 404 until the
server restarted because `next start` only served the `public/` tree
as it was at startup. A disk-streaming route handler
(`GET /uploads/[...path]`) now serves uploaded files from the
local-disk backend without a restart (verified by
`scripts/e2e-settings.mjs` and by the batch E2E, now 41/41). On
S3/R2, the production storage path, uploaded files serve
immediately and no restart is needed.

Lighthouse (PDP, mobile): not measured on this VM — the sandboxed
Chromium at `/opt/hatch/bin/hatch-chromium-sandbox` is a policy-wrapped
binary that refuses headless launching (it demands
`--hatch-validate-webgl-allowed-domains` + `--version` and never opens
its debugging port), so `npx lighthouse` fails before it starts.
Run it on the VPS or the user's machine instead:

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

## Settings & reporting

- **Settings panel** — `/admin/settings` (18 sections, left
  sub-menu): store details, currency & formats, locations,
  shipping & delivery, taxes, payments (Owner-only), checkout,
  notifications, staff & permissions, products & catalogue, size
  charts, import sources, online store (links to the theme editor
  only), legal pages (version history), SEO & analytics, domains
  (301 redirects + HTTPS enforcement), data & privacy, backups &
  audit. Every save is validated and written to the audit log.
  The 2FA setting records policy only — no authenticator flow is
  built yet (see DECISIONS.md).
- **Reporting** — `/admin/analytics` (sales by day/channel/payment
  method, top products, CSV export) and the admin dashboard, both
  from live Postgres data. Revenue counts non-cancelled orders;
  refunds are not subtracted (see DECISIONS.md).
- **Customer groups & store credit** — groups are managed on the
  admin customers page and assigned from the customer detail page;
  the store-credit ledger (issue/use/refund, running balance) is
  on the customer detail page. Credit used can never exceed the
  balance.

## MCP server (Phase 9)

AI assistants connect to the store over Streamable HTTP at `/mcp`
(official MCP TypeScript SDK, protocol 2025-11-25, stateful sessions).

- **Tokens** — create one per staff member and client in Settings →
  MCP server (Owner/Admin only). A token carries only the scopes its
  owner's role allows, expires (30/90/180/365 days, default 90), and
  can be revoked at any time. Only the SHA-256 hash is stored; the raw
  `rh_mcp_…` token is shown once at creation and never again. There is
  no master key.
- **Tools (8)** — read: `search_products`, `get_product`,
  `check_stock`, `list_orders`, `get_order`, `store_stats`; write:
  `draft_product` (Draft only — never publishes), `adjust_stock`
  (non-zero delta + reason). Every call is gated by the token's scopes
  and written to the audit log, including denied calls. Rate limit: 60
  calls/minute per token.
- **Connect a client** — most MCP clients accept a remote server
  configured with a URL and headers:

```json
{
  "mcpServers": {
    "rarehaul": {
      "url": "https://rarehaul.store/mcp",
      "headers": { "Authorization": "Bearer <paste your token here>" }
    }
  }
}
```

See `DECISIONS.md` (Phase 9) for the scope → permission map, the
Origin rule, and the known limits (sessions and rate limiting live
only in the serving process).

## Background jobs (one-minute tick)

Scheduled publishes, expired-reservation release and source-import
retries run through `POST /api/jobs/tick`, which needs the
`x-rarehaul-job-key: $JOB_TICK_KEY` header (`JOB_TICK_KEY` in
`apps/storefront/.env`). Call it every minute — the tick is
idempotent, so a missed minute is harmless:

```bash
# Dev VM (cron installed 2026-12-07; re-run /usr/sbin/cron after a VM restart)
* * * * * /home/hatch/workspace/ecommerce-store/scripts/tick-cron.sh >> /tmp/rarehaul-tick.log 2>&1

# Production (VPS): same script, with the production base URL
* * * * * RAREHAUL_BASE_URL=https://rarehaul.store /path/to/rarehaul/scripts/tick-cron.sh >> /var/log/rarehaul-tick.log 2>&1
```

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

Backups run outside the app (spec §13); the Backups & audit
settings page only records the configured schedule and retention.
The script and the full runbook live in the repo — use them, not a
hand-rolled `pg_dump`:

```bash
./scripts/backup-db.sh            # writes backups/ecommerce-<UTC timestamp>.dump + .sha256
./scripts/backup-db.sh /mnt/offsite   # any output directory
# Restore (verify in a scratch database first, never over live):
#   createdb ecommerce_restore_test   (as the postgres superuser)
#   pg_restore --clean --if-exists --no-owner --no-privileges -d ecommerce_restore_test <dump>
#   compare row counts with the live DB, then drop the scratch DB.
```

Recommended schedule (set up the cron on the production host): daily
03:00 Asia/Dhaka, keep 30 days; upload the dump + the uploads bucket
to off-site storage. Full detail — what to back up (database, local-disk
uploads, `.env` separately), restore steps, verification steps, and the
last verified restore — is in `docs/BACKUP.md`.

> **Dev-DB warning (2026-12-06, confirmed again 2026-12-07):** Postgres data lives in `/var/lib`,
> which does not survive a VM reboot — the dev cluster was wiped by a
> reboot mid-Phase 3, and again on 2026-12-07 (role + both databases
> gone). Both times it was rebuilt from the repo in minutes and the
> second time restored from `backups/ecommerce-20261206T192456Z.dump`
> with row counts matching exactly (products 12, variants 186, orders
> 1, customers 1, themes 1, audit logs 623). Take a `pg_dump` before
> any long session.
> Rebuild after a wipe: `pg_ctlcluster 16 main start`, recreate the
> `ecommerce` role + `ecommerce`/`ecommerce_test` databases (password
> from `.env` `DATABASE_URL`), then:
>
> ```bash
> npx prisma migrate deploy --schema packages/db/prisma/schema.prisma
> npm run db:seed
> # then re-run the catalogue e2e to recreate the 60-variant test product:
ADMIN_PASSWORD="$(sed -n 's/^ADMIN_SEED_PASSWORD=//p' .env | tr -d '"')" npx tsx scripts/e2e-catalogue.mjs http://localhost:3100
> ```

The seed file (`packages/db/seed/seed-data.json`) can rebuild the demo
catalogue at any time; it is not a substitute for a real backup.

## Decisions

See `DECISIONS.md` (every default chosen) and `CHANGELOG.md` (per-phase log).
