# DECISIONS.md — defaults chosen and assumptions made

Per spec §0: where the spec says "default", that choice is used unless the
owner says otherwise. Every choice below was made, not asked.

## Store identity

- **Store name: Rarehaul** (decided by the owner 2026-12-06, replacing the
  spec's `[STORE_NAME]` placeholder). Brand wordmark is plain text
  "RAREHAUL" — no logo asset yet, no Nike branding anywhere.
## Deployment target (decided by the owner 2026-12-06)

- **Host rarehaul.store on the owner's OVHcloud VPS.** Deployment happens
  AFTER the build is confirmed — not before.
- **Access will be over SSH** (no bundled OVH connector exists, and OVH API
  signed-request auth is not supported by the secure connection flow).
  The agent's public key (ssh-ed25519 …hatch) was shared with the owner on
  2026-12-06 to add to the VPS `authorized_keys`.
- **Still waiting on the owner:** VPS IP/hostname + username. Nothing has
  been deployed and no server has been touched.

## Tooling notes (this VM)

- **npm workspaces via `file:` deps, not `workspace:*`.** The npm bundled on
  this VM (10.9.4, /opt/hatch-image) rejects the `workspace:` protocol
  (`EUNSUPPORTEDPROTOCOL`). Inter-workspace deps are `file:../../packages/*`
  instead; they resolve to the same symlinked packages. On a normal machine
  `workspace:*` would also work.
- **Install with `--ignore-scripts`, then run postinstall steps manually.**
  Two postinstall scripts fail on this VM: Prisma's engine download
  (`ECONNRESET` from Node's fetch — curl works) and argon2's
  (`cross-env: Permission denied`). The manual fixes: `node
  node_modules/esbuild/install.js`, build argon2 with `node-gyp-build`,
  and fetch the three Prisma engine binaries + `.sha256` files with curl
  into `node_modules/@prisma/engines/` (see CHANGELOG). None of this affects
  a normal machine or the VPS.
- **`.env` lives in two places.** Next.js loads env from the app directory,
  so the app reads `apps/storefront/.env`; Prisma scripts read the repo-root
  `.env`. Both are copied from `.env.example` (see README).
- **rarehaul.com stays as it is** — the live WordPress trading-card guides
  site ("Rare Haul", registered 2026-03-26, expires 2027-03-26, registrar
  Namecheap). Its DNS zone is NOT in the connected Cloudflare account, and
  nothing about rarehaul.com has been or will be touched by this build.
  - Until deployment is wired, all work stays local in
    `~/workspace/ecommerce-store/` and `NEXT_PUBLIC_SITE_URL` remains
    `http://localhost:3000` for local development.
- **Seed catalogue is apparel** (tees, panjabis, kurtas, kids wear) to exercise
  the 3-axis variant grid and the size chart. The catalogue is seed data only
  and can be replaced wholesale in Phase 2.

## Architecture (spec §2)

- **Single Next.js app with an `/admin` route group** (the spec allows this
  instead of separate `apps/storefront` + `apps/admin`). Rationale: one
  deployment, one auth session, shared components; the split can be revisited
  if the admin grows a separate deploy target.
- **npm workspaces** (not pnpm — pnpm is not installed on this VM).
- **Tailwind CSS v4** via `@tailwindcss/postcss`; design tokens in
  `packages/ui` (spec §3.1) are the single source of colours/spacing.
- **Prisma 6 + PostgreSQL 16.** The Phase 1 preview runs without a live DB:
  the storefront reads `packages/db/seed/seed-data.json` through a file-based
  read layer. The Prisma schema, migration SQL and seed script are real and
  are the path to production data.
- **Auth.js (NextAuth v5 beta)** with a Credentials provider (email + password,
  Argon2id) and JWT sessions. Google provider is registered only when
  `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are set; otherwise the Google
  button is hidden. Prisma adapter is added in Phase 2 when the DB is live.
- **Seed admin is dev-only**: `admin@store.local` / `Admin123456` (from
  `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD`). Change before any real deployment.

## Money, time, language (spec §10, §15)

- Money is integer paisa everywhere (no floats); display formatting only in UI.
- Times stored in UTC, displayed in Asia/Dhaka.
- English default, Bengali via locale files (`themes/default/locales/`).
  Product content translation per language is a Phase 3 concern.

## Pricing rules

- BDT rounding default: round UP to the nearest ৳10, ending in 0
  (spec §8.4). The 9-ending variant is implemented in `packages/core`
  (`roundUpToNearest10(paisa, "9")`) and selectable in settings later.
- Variant limit default 250 per product (spec §5.2), configurable up to 1000.
- SKU suggestion format `{PRODUCT_CODE}-{SIZE}-{COLOUR}` (uppercase, hyphens).

## Theme system (Phase 3A)

- Phase 1 ships the theme-engine skeleton: LiquidJS renderer with sandbox
  limits, required-file validation, section-schema validation and the
  settings → CSS-variable generator. Visual editor, code editor, versions,
  rollback and ZIP import/export are Phase 3A work.
- The Phase 1 storefront is rendered with React components (not Liquid) so it
  is visibly working now; the default theme files in `themes/default/` are the
  structure the engine will render in Phase 3A. This is a deliberate Phase 1
  shortcut, recorded here rather than hidden.

## What is intentionally NOT built in Phase 1

- Phases 2–8 in full (catalogue CRUD, full storefront checkout, theme editor,
  size-chart editor, batch upload, payments beyond COD, import adapters,
  discounts, settings panel, hardening). See CHANGELOG.md and the final report.
- No Docker daemon exists on this VM, so `docker-compose.yml` is provided
  but was not executed here; Redis was not run locally.
- ~~`prisma generate` / `prisma migrate` were not run here (no live Postgres);
  the migration SQL in `packages/db/migrations/001_init/` is hand-written
  from the schema and must be verified against a real Postgres 16 before use.~~
  **Superseded in Phase 2 (2026-12-06):** PostgreSQL 16.15 was provisioned on
  this VM via apt (lean sources file, `noble noble-security` only — a full
  `apt-get update` is too slow through the egress proxy). `prisma migrate
  deploy` + seed verified against the live DB (`ecommerce` seeded,
  `ecommerce_test` for integration tests). Migrations live in
  `packages/db/prisma/migrations/` — Prisma expects them under the schema
  directory, so the hand-written `001_init` was moved there.

## Phase 2 decisions (2026-12-06)

- **Test-DB env wiring:** the catalogue module's Prisma client resolves
  `DATABASE_URL` at import time, so setting it in a test's `beforeAll` is
  too late. The `packages/db` test script exports
  `DATABASE_URL=$TEST_DATABASE_URL` in the shell, and the test asserts
  `DATABASE_URL === TEST_DATABASE_URL` with a clear error otherwise.
- **Image pipeline:** sharp for resizing (400/800/1200/2000, no upscaling,
  WebP+AVIF at quality 80); content-sniff validation by magic bytes, never
  extension; min 800×800 with a warning below 1200px longest side; corrupt
  files rejected with “This file is not a valid image.” Derived files are
  named `<base>-<width>.<format>`.
- **Storage interface:** `ImageStorage` with `LocalDiskStorage` (dev default,
  files under `<root>/public/uploads`, served as `/uploads/...`) and
  `S3Storage` (S3-compatible R2/AWS via REST + inline SigV4 signing, no AWS
  SDK). `storageFromEnv` picks S3 only when all `S3_*` vars are set.
- **Scheduled publish:** stored as `Product.scheduledPublishAt`; flipped to
  active by `applyScheduledPublishes` (service function exists, the
  scheduler/cron that calls it is a later phase).
- **Catalogue writes:** `packages/db/src/catalogue.ts` is the only place
  that writes catalogue data to Postgres; admin server actions are thin
  auth + RBAC wrappers around it.
- **Storefront reads:** DB-first via `db-catalog.ts` + `catalog-server.ts`,
  with the Phase 1 seed JSON kept only as the no-DB fallback. The bag
  (client-side) fetches DB products via `GET /api/catalog/products`.
- **Seed fix:** `seed.ts` never seeded collections — collection upserts
  added; `db:seed` now loads the repo-root `.env`.
- **E2E approach:** Playwright-free script (`scripts/e2e-catalogue.mjs`)
  using the real Auth.js credentials flow (CSRF cookie must be forwarded
  from the `/api/auth/csrf` response, otherwise `MissingCSRF`) + the
  catalogue service + curl-style fetches of the rendered pages. Browser
  form submission is the manual acceptance flow, not scripted.

## Phase 3 decisions (2026-12-06)

- **Theme sections without Liquid (yet):** pages render the ordered section
  lists from `themes/default/templates/*.json` and settings from
  `settings_data.json` via `lib/theme.ts`; the sections themselves are React
  components. Phase 3A swaps the React mapping for the Liquid renderer and
  adds the visual editor — the JSON templates and settings files do not
  change shape in 3A, only how sections are rendered. Where Phase 3 stops
  and 3A starts is recorded here and in CHANGELOG §0.3.0.
- **Best-selling sort:** no order history exists yet, so "best selling"
  sorts products tagged `bestseller` first, then featured order. Revisit in
  Phase 6 when real sales exist.
- **Storefront accounts:** `Customer` records with `passwordHash` +
  `addresses` JSON (migration `20261206094348_phase3_storefront_accounts`).
  Auth.js checks staff `User`s first, then `Customer`s; sessions carry
  `accountType: "staff" | "customer"`. Staff visiting /account see a note
  pointing at the admin area. Password reset by email is not connected —
  the pages say so and send nothing (email sending arrives in a later
  phase); never fake a reset email.
- **Newsletter / notify-me:** real Postgres storage (`NewsletterSubscriber`,
  `StockNotifyRequest`) via `POST /api/newsletter` and `POST /api/notify-me`.
  No email is sent yet; the UI copy says the notification will come by
  email when the size is back (sending is a later phase).
- **Hero slides:** structured `hero_slides` array in `settings_data.json`
  (up to 5, each referencing a catalogue product handle for its image —
  real images, no stock photos). The schema documents the structure; the
  visual editor in 3A edits them as blocks.
- **Currency/country selector:** Bangladesh / BDT only (Bangladesh-first
  per spec §2). Other currencies are a later phase, not a disabled fake
  choice.
- **Reviews:** the section is shown behind `reviews_enabled` with an honest
  "reviews coming soon" note. No fake reviews are ever rendered.
- **Sitemap is force-dynamic:** a build-time sitemap goes stale on every
  admin publish; the sitemap route renders per request from the live DB.
- **Colours:** every storefront hex literal was replaced with CSS variables
  generated from theme settings (`lib/theme.ts` → inline style on `<body>`).
  Tailwind named utilities (`bg-white`, `text-white`) remain — they resolve
  to the theme background colour and are not theme values.
- **VM reboot / ephemeral Postgres:** the build VM rebooted mid-phase and
  `/var/lib/postgresql` was wiped (fresh initdb). Recovered in minutes:
  recreate role + databases, `prisma migrate deploy`, `db:seed`, re-run
  `e2e-catalogue.mjs`. The dev DB is rebuildable from the repo but NOT
  durable — take a `pg_dump` before long sessions; real data belongs on
  the VPS (deployment phase), not this VM.
- **Lighthouse cannot run on this VM:** no system Chrome; the sandboxed
  Chromium has no network (not even localhost) and chrome-launcher cannot
  drive it via port or pipe. No score is claimed; server timings were
  measured instead (see CHANGELOG §0.3.0). The mobile 85+ check must run
  where a real Chrome exists.
- **E2E limits:** the scripted checks are fetch-based; bag drawer,
  localStorage flows and browser form submissions are manual acceptance
  (same boundary as Phase 2).
- **Soft-deleted identity stays reserved (found in final verification,
  2026-12-06):** a soft-deleted product's handle/SKUs cannot be reused
  until it is purged — the DB unique indexes on lower(handle)/lower(sku)
  have no isDeleted exception, and `checkDuplicates` counts trashed
  products, so a restore can never collide. There is intentionally no
  purge in the service yet (a purge job is a Phase 8/admin concern);
  `scripts/e2e-catalogue.mjs` purges the test product's rows directly
  so re-runs work. Pinned by a db test ("soft-deleted handle/SKU stay
  reserved until purged").
