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

## Phase 3A — Theme engine (2026-12-06)

- **Hybrid rendering (Liquid vs Phase 3 React):** home, collection and
  product pages render their template sections through the Liquid engine
  using the LIVE theme's files from Postgres; any render failure falls
  back to the existing React sections (the "last working version").
  The React shell (header/footer from the root layout) stays in place —
  Liquid `layout/theme.liquid` header/footer sections are not rendered
  by the storefront yet; template sections only. Checkout and
  account-security flows stay platform code per §3A.13 (branding only
  from the theme). Rationale: the acceptance bar is about template
  sections (order, hero, colour, badge style), and a full shell swap
  would have risked the verified Phase 3 storefront. A future phase can
  move the shell to Liquid once the editor is proven in daily use.
- **`raw` filter role gate at EDIT time, not render time:** the linter
  and save validation flag `| raw` for non-developer roles; at render
  time `raw` just marks output unescaped. Admin-authored content is
  sanitised on save; user input is never passed through Liquid.
  (Spec §3A.2 says raw is "only for the theme developer role" — the
  edit-time gate is the enforceable interpretation, since render-time
  roles are not available to the engine.)
- **LiquidJS API findings (verified by probes, 2026-12-06):** v10.31.
  `templates` option → in-memory MapFS; `render 'snippets/price'`
  works, bare `'price'` does not (the engine's DepthRenderTag resolves
  short names); `outputEscape` must be the string `"escape"` or a
  function (boolean throws); `| raw` bypasses escaping; native
  `renderLimit` throws "template render limit exceeded"; `renderFile`
  fails lookup — parse source strings directly; custom `for` tag
  overrides must consume tokens via `parser.parseStream` or
  `{% endfor %}` errors; `Context.spawn()` shares `renderLimit`/
  `memoryLimit` and passes `globals` through (same reference) — depth
  and content_for tracking use Symbol keys on the shared globals
  object; Tag constructors take 3 args (token, remainTokens, liquid)
  and the parser passes a 4th `parser` arg; the `raw` filter's
  escaping exemption works via the `{raw: true, handler}` object form;
  `Context.get()` takes a path ARRAY (`get(["request"])`), not a
  string — a string silently looks up its first character.
  The loader appends the `.liquid` extension itself, so path resolvers
  must NOT add it.
- **Hero slide images:** `settings.hero_slides` store `image_handle`
  (a product handle); the storefront wiring resolves it to an image
  object (`{url, alt}`) at render time via `resolveSlideImages`.
  Section settings of type `collection`/`collection_list`/`product`/
  `product_list` store handles in template JSON and are resolved to
  objects by the storefront wiring (`resolveSectionHandles`) before
  rendering — the Liquid sections expect objects.
- **Local dev CLI: NOT implemented (spec says OPTIONAL).** The editor
  and code editor cover the workflow; a CLI would duplicate the
  API routes for little gain. Revisit only if the owner asks for
  local theme development.
- **Git integration: out of scope** (spec §3A.10) — the code already
  lives in the private GitHub repo hmmuktadir0007/rarehauldev.
- **Auto-rollback measurement (§3A.11):** `ThemeRenderLog` records one
  row per theme page render (live + preview). After a failed live
  render, `checkAutoRollback` counts the live theme's renders in the
  last 5 minutes; if at least 10 renders happened and the error rate
  is above 2% (env `RAREHAUL_AUTO_ROLLBACK_THRESHOLD_PCT`, disable
  with `RAREHAUL_AUTO_ROLLBACK_ENABLED=0`), the theme's files revert
  to the newest version whose files actually differ from the live
  files, a new "Auto-rollback" version is created, and an audit entry
  is written. The 2% threshold and the 5-minute window are defaults;
  a settings UI toggle arrives in Phase 8.
- **Live theme edits blocked:** saving files to a LIVE theme is
  rejected — staff duplicate it to a draft and edit that instead.
  This keeps the live site stable and makes every live change go
  through publish validation.
- **Publish creates a "Published (live)" version snapshot** so
  auto-rollback and manual rollback always have a known-good state.
- **Notification templates are Liquid only; sending is not
  connected.** The admin UI says so plainly. Sending arrives with
  the Phase 6/8 email work.
- **Linter filename rule:** underscores and dots are allowed
  (`settings_schema.json`, `en.default.json`, `gift_card.json` are
  required §3A.3 names). The original "hyphens only" rule rejected
  the spec's own files.
- **JSON-LD script blocks are data, not code:** the publish check
  exempts `<script type="application/ld+json">` from the inline-script
  ban (product-info.liquid uses one).
- **E2E boundary (§3A acceptance):** `scripts/e2e-theme.mjs` drives
  the editor flow at the API level (duplicate → edit → preview →
  publish → live reflects → broken Liquid blocks publish → rollback
  → cleanup). Dragging sections in the visual editor UI and typing in
  the code editor in a real browser are manual acceptance — the UI
  calls the same endpoints the script exercises.
- **Locale files are nested; `t` walks dotted paths.** The theme's
  `locales/*.json` nest keys (`collection: { no_results: ... }`) while
  the engine's first `translate` did flat lookups, so every translated
  string rendered as a raw key. Fixed in filters.ts (walk the path,
  flat-key fallback, bn → en → key). LiquidJS passes named filter
  args as `[name, value]` tuples, and interpolation accepts
  `{{ count }}` and `{{count}}`.
- **sharp is lazy-loaded in the image pipeline.** Next.js bundling
  `image-processing.ts` into a server chunk breaks sharp's native
  binding at build time ("Failed to collect page data");
  `serverExternalPackages: ["sharp"]` did not fix it. `processImage`
  now dynamic-imports sharp at call time, where node_modules
  resolution works. Uploads verified working after the change
  (catalogue E2E 15/15).
- **Root layout reads live theme settings.** CSS variables and
  announcement copy come from the live theme in Postgres (fallback:
  repo files), so a published colour change recolours the shell as
  well as the Liquid sections. Rendered sections also prepend a
  `:root` variables block so draft previews show their own colours
  even though the shell keeps the live theme's variables.

## Phase 4 — Size charts (2026-12-06)

- **Versioning semantics (§7.3):** editing a chart that is in use
  snapshots the current content into `SizeChartVersion` and bumps
  `SizeChart.version`; editing a chart with no products edits in place
  (version unchanged). The snapshot is the full chart content
  (measurements, sizes, cells, description, how-to-measure, fit guide),
  so a restore reproduces the old chart exactly. Optimistic locking
  via `expectedVersion` — a stale editor gets a conflict banner and
  keeps its edits (it does not silently overwrite).
- **Phase 6 handoff (orders):** `OrderLine.sizeChartVersion` already
  exists in the schema (noted in the size-chart service header). Phase 6
  must write the chart version + the selected size on the order line at
  order time, reading the version from the product's assigned chart at
  that moment — past orders then keep the version they were placed with,
  even after the chart is edited. The admin versions panel explains
  this to staff. No order-side code was written in Phase 4 (orders do
  not exist yet).
- **"Row and column" highlight (§7.4):** the selected size identifies
  a column; its header and cells get `is-selected` (both Liquid and
  React). There is no selected measurement row to highlight — the spec
  wording is read as the selected size's column (and its cells).
  Server-side highlight comes from the selected variant in the URL
  (`?variant=`); theme.js re-applies it when a size pill is clicked.
- **Unit toggle persistence:** the visitor's unit is stored in both
  localStorage (`rarehaul-size-unit`) and a cookie of the same name,
  so the Liquid server render and the React fallback agree. The
  server renders the theme's default unit; JS swaps cell text from
  `data-cm`/`data-in` on load when a saved unit exists.
- **Repo theme files vs the live theme:** the storefront renders from
  the live theme's file map in Postgres, never from the repo. Repo
  edits reach the live theme via `scripts/reseed-theme.mjs` (create
  draft from repo files → publish → delete the old theme), a ZIP
  upload, or the code editor. The live theme can never be edited in
  place (`saveThemeFiles` refuses it). On a fresh database the library
  seeds Default from the repo on first use.
- **theme.js is now loaded:** the root layout loads
  `/theme-assets/theme.js` (`afterInteractive`). Before Phase 4 no
  page loaded it, so no section init ever ran — the size-guide modal
  is the first section that needs JS; other sections' inits (if any
  are added) will now run too.
- **Cell input shape:** `SizeChartCellInput` carries `min`/`max` in
  the admin's entry unit plus a `unit` field; the service converts to
  canonical cm and validates 0–300 cm after conversion. The editor
  sends entered values as-is (it never converts before save); the
  entry-unit switch converts displayed values client-side. The
  cm→in→cm round trip is lossy at one decimal (39.4 in × 2.54 =
  100.076 → 100.1 cm); the spec accepts one-decimal rounding.
- **Name uniqueness:** `SizeChart.name` has a case-sensitive DB
  `@unique` index; case-insensitive uniqueness ("Men's Tops" vs
  "men's tops") is enforced by the service's `assertNameFree` check.
  Charts are hard-deleted by the service (not soft-deleted), and
  delete is blocked while products use the chart, so no
  soft-delete reservation issue arises (unlike products, whose
  handles/SKUs stay reserved after soft-delete).
- **Seed chart assignment:** the seed "Men's Tops" chart is assigned
  to the Slim Fit Panjabi and Linen Kurta only (per `seed-data.json`);
  the Classic Cotton Tee has no chart, so its PDP shows the size-guide
  empty state. That is correct behaviour for an unassigned product,
  not a bug.

## Phase 5 — Batch upload (2026-12-06)

### Background jobs: Postgres, not Redis/BullMQ
- Redis is not running on this VM (port 6379 closed, no redis-cli), so
  batch jobs are Postgres rows (`import_jobs`) with an in-process worker
  (`runPendingImportJobs` in `@ecommerce/db/batch`), kicked with Next.js
  `after()` from the upload/commit actions. The job model (statuses,
  progress, report, rollback data) is the same one a BullMQ adapter would
  use — swapping the runner later does not change the data or the admin UI.
- **Job claiming (found during Phase 5 verification, 2026-12-06):** the
  first implementation had no claim step, so two kicks of the same job
  (e.g. the admin's confirm + a manual worker run, or the worker + a
  direct service call) processed it concurrently and created duplicate
  products / hit the category-slug unique constraint. Fix: `ImportJob`
  gained `claimedAt`; a worker pass claims a job atomically
  (`updateMany` where status matches AND `claimedAt` is null or older
  than 5 minutes) before running it, and only the claimer proceeds.
  Stale claims (> 5 min, worker crashed) may be re-claimed. Verified by
  the db test suite, which now waits for the worker instead of racing it.

### Batch image upload — matching rule (user-confirmed 2026-12-06)
- **"Item ID" means the variant SKU.** Confirmed by the user with the
  example from his screenshot: a product showing `SKU: TYM-WZX-043` —
  an image file named `TYM-WZX-043.jpg` (filename stem = the SKU)
  attaches to that variant.
- Matching rule, in order:
  1. File-name stem (filename without extension, e.g. `TYM-WZX-043`
     from `TYM-WZX-043.jpg`) is matched against variant SKUs, exact
     match, **case-insensitive** (`tym-wzx-043.png` matches SKU
     `TYM-WZX-043` too). A match attaches the image to that variant
     (as a variant image, linked via that variant, so it shows in the
     variant's gallery).
  2. If no SKU matches, the stem is tried against product handles —
     a match attaches the image to the product gallery.
  3. Anything matching neither goes into an unmatched list with the
     reason shown (`No variant SKU or product handle matches "<stem>".`)
     and is simply not attached (listed in the job report).
- Multiple images may match the same SKU — all attach in upload order.
  Max 20 images per product is enforced; extras are reported, not
  silently dropped. Every uploaded image is converted to WebP as the
  canonical stored file (via the Phase 2 sharp pipeline,
  `processImage` `canonicalWebp` option). Non-image files are rejected
  per file (the rest continue); files over 10 MB are rejected with a
  clear message; a failed WebP conversion is recorded per file and does
  not stop the batch.
- Assumption recorded: no other identifier (e.g. barcode, product ID,
  image URL) is used for matching. If the user later means something
  else by "item ID", only the matcher in `packages/core/src/batch.ts`
  (`matchBatchImageFiles`) needs to change; the preview/commit/report
  flow is unchanged. Pinned by the `TYM-WZX-043` test in
  `packages/core/tests/batch-images.test.ts`.
- WebP canonical applies to images downloaded from CSV `image_urls`
  too, not only to the standalone batch upload — one rule for every
  image the batch flow ingests.

### Migration discipline (lesson, 2026-12-06)
- The Phase 5 migration SQL was edited (added `claimedAt`) AFTER it
  had already been applied to the dev and test databases, so `migrate
  deploy` skipped it and the column was missing until applied manually
  to both databases. Never edit an applied migration again — a new
  change gets a new migration. Fresh databases are unaffected (they
  apply the current file).

### Phase 6 handoff — batch rollback vs orders
- A batch can be rolled back within 24 hours **only if no orders have
  been placed for its variants**. Orders do not exist yet (Phase 6), so
  the rule is trivially true for now; `rollbackImportJob` already checks
  `OrderLine` references and refuses when any exist. Phase 6 must write
  the order lines against the same variant IDs so this check becomes
  real, and must also write `OrderLine.sizeChartVersion` at order time
  (Phase 4 handoff).

### Item code (SKU) generator (user-added, 2026-12-06)
- Format `{STORE}-{TYPE}-{NNNN}`, e.g. `RH-TSH-0001`. Store short
  defaults to `RH` (Rarehaul), changeable in settings; existing issued
  codes never change once generated.
- Type codes: one per product type / category — defaults T-Shirt →
  TSH, Panjabi → PNJ, Kurta → KRT, Frock → FRK. Managed at
  `/admin/imports/sku-codes` (store short + type → code table, next
  code preview per type). Codes are uppercase A–Z only, 2–4 chars,
  unique among types. A new type gets an auto-suggested code (first
  consonants of the name: T-Shirt → TSH, Panjabi → PNJ, Kurta → KRT;
  Frock → FRK is a seeded default, the consonant rule gives FRC) that
  the admin can override; the suggestion is auto-registered on first
  use so the same type always gets the same code.
- **Per variant, not per product** (user was told; did not ask for
  one-code-per-product): a T-shirt in 3 sizes gets three sequential
  codes. Recorded here per the user's instruction.
- Numbering: sequential per type prefix, zero-padded to 4 digits, each
  type its own sequence. Concurrency-safe: one `sku_counters` row per
  prefix (`RH-TSH`), number reserved with a single atomic UPDATE
  (`nextNumber: {increment: 1}`, missing row created by a retry loop);
  two simultaneous generations never return the same code. If a
  generated code collides with an existing SKU, the next number is
  tried — creation never fails on a collision. Generated SKUs pass the
  same `validateSku` as manual ones.
- Where it works: (1) Generate button next to the SKU field in the
  single-product form — type is the product's `productType` field,
  else the selected category's name, else "General"; (2) batch import
  rows with a blank SKU get one generated at parse time, shown in the
  preview (`preview.generatedSkus`) and the job report, with a
  commit-time safety net (blank leftovers allocated at commit;
  allocated codes re-checked and replaced if taken since parse);
  (3) "generate missing SKUs" bulk action on the product list is a
  bonus, NOT built — deferred to Phase 8.
- Settings storage: generic `store_settings` key-value table (key
  `sku_codes`, JSON `{storeShort, typeCodes: [{name, code}]}`) so
  Phase 8 settings can reuse the table; the mapping editor is gated
  on `imports.run` (not `settings.edit`, which is Owner/Admin-only —
  Catalogue Managers run imports and need to generate codes for new
  types). The Generate button is gated on `products.create`/`edit`.
- Numbers are consumed at generation time (form button, batch parse),
  so an abandoned form or job leaves a gap in the sequence — gaps are
  expected and harmless.
- Batch type source: batch rows carry no product-type column, so the
  type is the leaf category name from `category_path` (e.g.
  "T-Shirts" from "Men > Tops > T-Shirts"), the existing category's
  name when the path is empty, else "General". Note "T-Shirts" (plural)
  is a different type from "T-Shirt" — TSH is already taken by
  "T-Shirt", so "T-Shirts" suggests TSHR; the admin can map it
  explicitly if wanted.

### Verification findings (2026-12-06)
- **LocalDiskStorage path bug:** `put(key)` wrote to `<rootDir>/<key>`
  while the returned URL claimed `/uploads/<key>` — every uploaded
  image 404d. Fixed in `packages/db/src/storage.ts`: all paths resolve
  under `rootDir/uploads`. Seed images are data-URI SVGs, so the
  storefront never exercised real file serving until Phase 5. Pinned
  by `packages/db/tests/storage.test.ts`.
- **SKU churn on re-upload:** a blank-SKU row re-uploaded used to
  allocate a NEW generated code each time instead of reusing the
  existing variant's SKU. Fixed in `runParseJob`: the update path
  reuses the existing variant's SKU by variantKey; the reuse also
  corrects the preview counts (variant action set to "update").
- **`next start` serves only the public/ tree as of startup:** files
  written to `apps/storefront/public/uploads/` while the production
  server runs return 404 until it restarts (verified with a plain
  `test.txt` probe: 404 while running, 200 after restart; new files
  and new subdirectories both affected). This is a serving-layer
  behaviour, not a storage bug. Consequence: on the local-disk backend
  (dev default), images uploaded at runtime need a server restart or a
  reverse-proxy/static mount to become visible; on S3/R2 (the
  production storage path) URLs serve immediately, so it does not
  apply there. The E2E script documents this and splits the serving
  check into `scripts/e2e-batch.mjs --serve-only`, run after a fresh
  restart (main run with `E2E_KEEP=1`). A proper fix — e.g. a route
  handler streaming uploads from disk — is a Phase 8 / deployment
  decision, not a Phase 5 change.

## Phase 9: MCP server (decided 2026-12-06, user decision)
- The store will expose an MCP server (Streamable HTTP at /mcp) so AI
  assistants (Muse, Claude, Cursor, etc.) can connect to Rarehaul like any
  other MCP server. Rationale: the user already runs his business by
  connecting AI assistants to his tools; it is a differentiator over
  Shopify-style stores.
- Built AFTER Phase 6 (checkout/orders/payments), because the useful tools
  need orders and payments to exist. Read-only tools first (search products,
  check stock, list orders, store stats); write tools (draft product, adjust
  stock) only after the audit trail proves itself.
- Auth: scoped tokens per staff member, created in admin, revocable,
  per-role scopes; never one master key. All MCP calls gated by existing
  RBAC and written to the audit log. Spec §16 Phase 9 added.

### Phase 9 implementation (built 2026-12-07)
- **Protocol** — official MCP TypeScript SDK 1.32.2
  (`@modelcontextprotocol/sdk`), `WebStandardStreamableHTTPServerTransport`
  in stateful mode with `sessionIdGenerator: randomUUID()` — the SDK is the
  reference implementation of the published Streamable HTTP transport
  (protocol 2025-11-25: initialize → tools/list → tools/call over JSON-RPC
  2.0, `Mcp-Session-Id` header, GET for the SSE stream, DELETE to
  terminate). The spec's 2026-07-28 revision removes protocol sessions, but
  the SDK and current clients (Claude, Cursor, VS Code) still speak the
  session-based transport, so sessions stay until the SDK moves.
- **Origin validation** — the spec requires it (DNS rebinding): a request
  carrying an Origin header must be same-origin or localhost; non-browser
  MCP clients send no Origin and are allowed. Enforced in the route before
  auth.
- **Tokens** — `rh_mcp_` + 32 random bytes (base64url, 43 chars). Only the
  SHA-256 hash is stored (no pepper — 256 bits of entropy makes the hash
  itself the protection; the raw token is shown once at creation). Expiry
  choices 30/90/180/365 days, default 90. Token management is Owner/Admin
  only (checked on role, not on the `staff.manage` permission, because
  Admin does not hold `staff.manage` in the current RBAC).
- **Scope → permission map** (one existing RBAC permission per scope, so a
  token can never exceed its owner's role): products:read → products.edit,
  orders:read → orders.view, stats:read → orders.view, inventory:read →
  inventory.view, products:write → products.create, inventory:write →
  inventory.adjust. products:read maps to products.edit because the store
  has no products.view permission — Support and Read-only staff therefore
  cannot hold a products:read token (they can hold orders/inventory/stats
  read tokens). Scope caps are enforced against effective permissions
  (built-in role + custom role) at token creation.
- **Tools are registered for every token, gated per call** (not registered
  conditionally): a denied call returns a clear "Forbidden: this token
  does not have the X scope" error and is audit-logged as denied. The
  write never happens.
- **Rate limit** — 60 tool calls per minute per token (fixed window,
  in-memory, same limitation as the login limiter: one process only).
  Request bodies capped at 1 MB (413). Sessions capped at 1,000 in the
  process map (oldest dropped; the client re-initializes per spec).
- **Read-tool purity** — read tools must never mutate domain data; the
  audit-log write itself is the only write a read call makes, and the
  storefront tests assert product/order/inventory counts are unchanged
  after read calls.
- **draft_product** always creates status "draft" with `publishedAt`
  null; it uses the catalogue service's `createProduct`, so duplicate
  handle/SKU and validation errors surface exactly as in the admin UI.
  The SKU defaults to `MCP-<8 hex>` when the caller omits one.
- **adjust_stock** uses the catalogue service's `adjustInventory`
  (delta must be non-zero, reason required, on-hand can never go below
  zero or below reserved) with the token owner as the actor, so the
  stock.adjust audit entry and the MCP call entry both exist.
- **Client close() does not terminate a session** — the SDK's
  `close()` only tears down the local transport; `terminateSession()`
  sends the DELETE. The E2E verifies termination with the latter.
- **Verification fixes** — (1) `toCoreRole`/`toPrismaRole` mishandled
  Read-only (`"Read_only"` → `"Read only"`, a role with no permissions,
  so `getEffectivePermissions` returned [] for Read-only staff and
  `toPrismaRole("Read-only")` could never produce the Prisma enum).
  Both mappers now special-case it; this also fixes Read-only staff
  permission resolution outside MCP. (2) Scope constants moved to the
  browser-safe `packages/core/src/mcp-scopes.ts` because the MCP admin
  client component cannot import Node crypto.
- **Known limits** — sessions live only in the serving process (a
  restart drops them; clients re-initialize, per spec); rate limiting
  is in-memory per process; no token usage analytics beyond the audit
  log; the admin token list shows staff role but not the token's
  remaining calls.

## Cold-start DB probe race (found in Phase 4 verification, 2026-12-06)
- `dbAvailable()` (`apps/storefront/src/lib/db-catalog.ts`) cached the
  probe timestamp *before* the probe finished. Concurrent renders during
  the first cold Prisma probe (e.g. the PDP's `generateMetadata` and the
  page itself) got the stale cached `false`, fell back to seed data, and
  404'd for any product that exists only in the DB. It only showed up
  right after a server restart, which is why earlier warm-server runs
  passed. Fix: the probe is now a shared promise — concurrent callers
  await the in-flight probe, and the timestamp is set when it completes.
- Regression cover: `scripts/e2e-catalogue.mjs` asserts the PDP of a
  just-created product returns 200. That only catches this bug when the
  script runs against a freshly started server, so verification runs
  must start the server fresh before the catalogue E2E.

## Phase 6 — Checkout, orders, payments, inventory (2026-12-06, backend only)

- **Backend-only release (§0.7.0).** Services, schema, adapters and
  tests only — no checkout UI, no admin order pages, no
  `/api/jobs/tick` route, no `/checkout/payment-simulate` page. The UI
  worker builds those on the exported service API (signatures are the
  contract; any deviation from the task spec is listed at the end of
  this section).
- **Shipping seed rates (spec §12):** standard ৳70 flat, free above
  ৳2,000 subtotal; express ৳150 flat; pickup ৳0. This follows the
  storefront's existing "Free delivery on orders over ৳2,000"
  announcement. The ৳70 inside-Dhaka / ৳120 outside-Dhaka split is
  Tymino's verified rule, NOT Rarehaul's — it was not used. One zone,
  "Bangladesh (all districts)", covering all 64 districts; the
  `free_above` rate falls back to its flat amount below the threshold.
- **COD reservation model:** a COD order is confirmed at placement, so
  it gets NO reservation expiry (the 15-minute expiry is for online
  payment only — spec §3.6) and may move `pending_payment →
  preparing` (the transition map otherwise follows the spec's list
  exactly). The reservation converts to a sale when the cash is
  collected (`confirmOrderPayment`, gateway `cod`) or is released on
  cancellation. `on_hold` returns to `pending_payment | paid |
  preparing` (the spec's "back" — the previous status is not stored,
  so the three pre-fulfilment states are the return set).
- **Inventory location:** reservations use the default location
  ("Main Warehouse") only. Multi-location totals are a later phase;
  the storefront already uses totals across locations for display,
  but the checkout reservation is single-location by design in
  Phase 6.
- **Discounts deferred (spec §11 is Phase 8):** `calcTotals` takes a
  `discountPaisa` field and applies it to the tax base, but it is
  always 0 in Phase 6 and `createOrder` never accepts a code. No
  discount code, stacking or coupon logic exists yet.
- **Sandbox simulation mode (mandatory, labelled):** every gateway
  adapter with no credentials runs in simulation — `initiatePayment`
  returns a redirect to
  `/checkout/payment-simulate?gateway=<id>&order=<n>&token=<hmac>`
  and every simulation message says "Sandbox simulation — no real
  payment was processed". The token is
  `HMAC-SHA256(ENCRYPTION_KEY, "simulate:<gateway>:<orderNumber>")`
  truncated to 32 hex chars, verified constant-time on the
  simulation webhook. **Live sandbox verification still needs the
  user's gateway credentials** (SSLCommerz store id/password, bKash
  username/password/app key/secret, Nagad merchant id/private key +
  Nagad public key) — entered in admin Settings (encrypted with
  `ENCRYPTION_KEY`) or env. The Nagad request-signing field order
  follows Nagad's PGW docs and must be confirmed against the live
  sandbox once credentials exist; until then Nagad is simulation-only
  in practice, as are the others.
- **Webhook idempotency is two layers:** the adapter-level
  `WebhookIdempotencyStore` (in-memory default) and the authoritative
  DB level — `PaymentTransaction.idempotencyKey` is unique and
  `confirmOrderPayment` returns the stored result on duplicates.
  The UI worker should wire a Prisma-backed store for production.
- **Payment-success-then-order-update-fails (§15):**
  `confirmOrderPayment` writes the transaction row as `received`
  BEFORE converting reservations, so a retry completes it. If the
  reservation itself is gone (expired), the confirm fails with a
  clear message and the `received` row stays as the audit trail —
  staff complete or refund it manually.
- **Phase 5 rollback handoff is now real:** `rollbackImportJob`'s
  "no orders" check reads `OrderLine` rows — Phase 6 writes order
  lines against the same variant IDs, so a batch whose variants
  have been ordered can no longer be rolled back (verified by the
  existing batch test, still passing).
- **Phase 4 size-chart handoff is now real:** `createOrder` writes
  `OrderLine.sizeChartVersion` = the product's assigned chart
  version at order time (pinned by a db test).
- **Refunds never double-restock:** per-line refunded quantities are
  stored in each refund transaction's `rawPayload.lines`, so a full
  refund after a partial one restocks only the not-yet-refunded
  units. Amount-only refunds (no lines) never restock — restocking
  needs attributable lines or a full refund.
- **Store credit is a note, not a ledger (Phase 6 limitation):**
  `receiveReturn` accepts `storeCreditPaisa`, records it on the
  return + a history note, and refunds (if any) go to the original
  payment method. There is no customer credit balance to spend yet —
  that is a Phase 8 concern.
- **PDF library: pdfkit (not hand-rolled).** `npm install pdfkit`
  succeeded, so invoices/packing slips/labels are real pdfkit PDFs
  (verified: `%PDF` header, parseable xref, decoded text contains
  order + invoice numbers). pdfkit had to join `serverExternalPackages`
  in `next.config.ts`: bundling it resolves its browser build, which
  crashes page-data collection (same class of issue as sharp).
  pdfkit writes text as hex strings with kerning splits — tests decode
  them rather than grepping raw bytes.
- **Reservation-expiry cadence:** the UI worker adds
  `/api/jobs/tick` calling `runPendingOrderJobs()` (expiry release +
  scheduled publishes). Production calls it every minute from cron;
  checkout/order flows should also call it opportunistically. The
  function itself is idempotent and safe to run concurrently
  (claim-by-status-flip inside the same transaction as the release).
- **Notifications are render-only:** every trigger renders the
  Liquid template and records a `NotificationLog` row as NOT SENT
  with reason "Email/SMS sending is not connected". The order_placed
  / payment_confirmed / shipped / delivered / cancelled / refunded
  email+sms templates (13 keys) are seeded by
  `ensureNotificationTemplates` (never overwrites staff edits). A
  module-level "ensured" cache is verified with a cheap count query
  on each call, so a reseeded/deleted template table is re-seeded
  instead of silently failing.
- **Migration discipline:** the Phase 6 migration SQL was generated
  with `prisma migrate diff` (the `ecommerce` DB role has no
  CREATEDB, so `migrate dev --create-only` cannot make a shadow DB)
  and applied with `migrate deploy` on both databases. The diff also
  dropped two stray DB defaults (`sku_counters` / `store_settings`
  `updatedAt`) the schema never declared — harmless drift cleanup,
  kept in the migration.
- **Pre-existing typecheck fixes (not Phase 6 code):** db `Actor`
  was imported but never re-exported by `batch.ts`, `sizecharts.ts`,
  `skucodes.ts` (their tests imported it); two wrong test casts;
  core's typecheck could never pass (`rootDir: src` + `include:
  tests` — TS6059 on every test file since Phase 1; the typecheck
  script now overrides `--rootDir .` for the no-emit check).
- **Deviations from the task contract (for the UI worker):**
  1. `shippingQuote` accepts `zone` as either a zone object
     `{ rates }` or a bare rate array (the contract's `zone` was
     ambiguous) — both work.
  2. `createShipment` sets the shipment status to `shipped`
     immediately (with `shippedAt`) and the order to `shipped` /
     `fulfilled` (or `partially_fulfilled` when `lineIds` cover only
     some lines) — the contract says the shipment is created
     `preparing` by default in the schema, but a shipment created
     with a carrier + tracking number is a dispatch, so it ships.
  3. `refundOrder` returns `{ order, refundedPaisa }`, not just the
     order — the amount is needed by the UI.
  4. `getPaymentSettings` returns masked credentials per gateway
     (`maskedCredentials` + `hasCredentials`); the full secret is
     only available via server-only `getDecryptedGatewayCredentials`.
  5. `confirmOrderPayment` takes the amount from the caller and
     verifies it against the order total (amount-mismatch rejection
     is enforced here, not in the adapters, which have no order
     context).
  6. `listOrders` `location` filter matches the shipping-address
     district (orders carry no location id).
  7. `OrderView` keeps the raw Prisma dates AND adds
     `createdAtDhaka` / `updatedAtDhaka` (+ per-history-entry
     `createdAtDhaka`); history entries are not reformatted beyond
     that.

### Phase 6 UI (added 2026-12-06, same release — §0.7.0 now UI-complete)

- **Backend-only note retired.** The release is now backend + UI; the
  first bullet of this section ("backend only") is superseded by the
  UI work below. Nothing is deployed.
- **New RBAC permission `orders.export`.** It did not exist; added to
  the permission list and the Order Manager role (Owner/Admin get it
  via ALL). Used by `GET /api/admin/orders/export`.
- **Prisma-backed webhook store — and a real bug it caught.**
  `PrismaWebhookStore` persists adapter webhook results in
  `PaymentTransaction` rows under namespaced key
  `webhook-store:<adapter key>`, with an in-memory fallback when the
  order row is not resolvable yet. The first version stored the row
  with the webhook outcome as its status (`paid`) and the gateway's
  reference — `confirmOrderPayment`'s by-reference dedup then
  short-circuited on that row and never applied the payment (the
  simulate endpoint returned `paymentStatus: "unpaid"` while saying
  "paid"), and the row counted as a second paid transaction. Fixed:
  the store row is now status `"received"` (the gateway said so; the
  order update is separate) with the true outcome in
  `rawPayload.webhookStatus`; the store round-trips the outcome from
  the payload, so `confirmOrderPayment` never mistakes the
  idempotency record for a payment and the transaction list never
  shows a second ৳0 "paid" payment. E2E proves it: duplicate
  simulation webhook pays exactly once (one paid transaction).
- **Gateway credentials never reach the client.** Checkout page data
  carries only `gatewayModes[].simulation`; the client-side method
  list is a local copy of `listAvailableMethods` (the payments
  package imports `node:crypto` and cannot be bundled client-side).
  Admin order status transitions are likewise a local copy of the
  service map in `OrderActions.tsx` — the server re-validates every
  transition.
- **Customer return requests bypass the staff audit log.**
  `AuditLog.userId` is a staff User FK, so a customer actor would
  violate it; the request is recorded on the `ReturnRequest` only.
- **Success-page order lookup is a public summary endpoint.**
  `GET /api/orders/by-number/[number]` returns only orderNumber,
  id, status, paymentStatus, paymentMethod, totalPaisa — no name,
  email, address or lines. The full order needs ownership (signed-in
  customer, guest email match, or staff).
- **Checkout strings are plain English in the component.** No new
  Bengali locale keys were added for the checkout strings.
- **`ENCRYPTION_KEY` / `JOB_TICK_KEY` were missing from both `.env`
  files** (repo root + `apps/storefront/.env`); generated locally
  with openssl (gitignored) and documented in `.env.example`.
  The E2E script reads them from `apps/storefront/.env` and enables
  all four gateways (simulation, no credentials) for the run,
  restoring the prior enabled states afterwards — the dev DB's
  stored settings had COD disabled, which the first E2E run caught.
- **Storefront test script now wires the test DB URL** (mirroring
  the db package script); `TEST_DATABASE_URL` is not present in the
  exec shell env.
- **E2E scripts run under tsx with the repo env file**
  (`npx tsx --env-file=.env scripts/e2e-*.mjs`); plain `node`
  cannot resolve the extensionless `.ts` imports in
  `packages/db`, and without `--env-file=.env` the scripts have no
  `DATABASE_URL`. The checkout script's header now says so.
- **Stale Phase 3 E2E check updated.** `e2e-storefront.mjs`
  asserted the checkout page was still the honest Phase 6
  placeholder; it now asserts the real form (page meta description
  "Bangladesh delivery address", no "Phase 6" text) — the form
  heading renders client-side after the bag loads, so SSR-visible
  text is the stable assertion.

## Phase 7 — Import from other websites (2026-12-06, backend only)

- **Backend-only release (§0.8.0).** Schema, adapters, pricing,
  service and tests only — no admin UI pages, no API routes, no E2E
  script. The UI worker builds those on the exported service API in
  `packages/db/src/source-imports.ts` (signatures are the contract;
  deviations from the task spec are listed at the end of this
  section).
- **Adapters live vs credential-gated.** Live now: manual-paste
  (no network) and generic-page (JSON-LD only). Credential-gated:
  amazon-spapi and 1688-open — without stored credentials
  `fetchProduct` throws AuthFailed with a clear "add them in
  Settings → Import sources" message; with credentials they call
  the real APIs (LWA + SigV4 for Amazon; MD5-signed POST for
  1688). Shein has NO adapter at all: generic-page refuses
  shein.com hosts with Unsupported, and the server never scrapes
  Shein or Amazon — Amazon product data comes only from SP-API,
  1688 only from its open platform.
- **1688 signing/endpoint unverified against live sandbox.** The
  signing scheme (`sign1688Params`: MD5 of
  `appSecret + sorted key+value concat + appSecret`, uppercase hex)
  and the `alibaba.product.get` endpoint follow the published 1688
  docs, but no credentials exist yet so no live call has been made.
  Same honesty rule as the Phase 6 Nagad adapter: do not claim live
  verification until the user's credentials are stored and a real
  call succeeds.
- **Amazon catalog returns no price.** The SP-API Catalog Items
  endpoint gives titles, descriptions, images and attributes, but
  no price — every Amazon-imported variant therefore lands in the
  review queue with no price (`sourcePrice: null` → needs_review
  "Price not provided by the source"). This is a property of the
  API, not a bug; pricing is an admin decision on the review screen.
- **Translation state: no provider connected, never fabricates.**
  `translateSourceText` returns the original text with
  `machineTranslated: false, provider: null` when no provider is
  configured (the default `NoTranslationProvider` throws, and the
  service catches that into the no-provider result). Processing
  does NOT auto-translate — translation is on-demand via
  `translateSourceText` + `updateSourceImportDraft`, and the UI
  must say translation isn't connected. `confirmTranslation`
  clears the `machineTranslated` flag (human confirmation). No real
  provider integration is built.
- **Robots / rate-limit / cache decisions.** Generic-page checks
  robots.txt before every new origin (24h in-process cache): 404 =
  allowed; other HTTP errors = treated as allowed; a network
  failure fetching robots.txt = NetworkError (fail closed on the
  fetch, fail open on the HTTP status). Named-agent group beats
  wildcard; longest matching rule wins; Allow beats Disallow on a
  tie. Rate limit: max 1 request per 3s per domain (in-process
  per-domain timestamps); 429/503 retried up to 3 times with 3s/6s/
  12s backoff, then RateLimited. Page bodies cached per URL for
  24h (in-process Map with TTL). **Multi-instance caveat:** the
  robots cache, page cache and rate limiter are in-process — a
  multi-instance deployment needs a shared cache/rate limiter or
  the limits will not hold across instances.
- **Pricing defaults.** markupPct 0, fixedFeePaisa 0, rounding
  `"nearest10-end9"`, exchange rates empty (admin sets them
  manually), `rateSource: "manual"` only — a rate-provider
  integration is NOT built. Shipping/customs are NOT included in
  the imported price unless entered manually; the review screen
  must warn about this (the service exposes `shippingWarning:
  true` on every priced variant; the UI renders it).
- **The nearest-10-end-9 rule, pinned.** "nearest10-end9" = the
  smallest BDT amount ≥ the input whose whole-BDT part ends in
  digit 9 (paisa ≡ 900 mod 1000): computed as ceil-to-1000 minus
  100 paisa, plus 1000 if that falls below the input. So ৳1,250 →
  ৳1,259; ৳1,251 → ৳1,259; ৳1,249 → ৳1,249; ৳1,259.50 → ৳1,269;
  0 → ৳9. "nearest10-end0" = ceil to the next multiple of ৳10
  (exact multiples stay: ৳1,250 → ৳1,250). This DIFFERS from the
  existing core helper `roundUpToNearest10(paisa, "9")`, which
  gives ৳1,249 for ৳1,250 (it rounds down at exact multiples of
  ৳10). The import flow uses the new `source-pricing.ts`, not the
  core helper — do not "fix" one to match the other.
- **30-minute pause + retry design.** A job running longer than 30
  minutes stops after the current item, saves progress and sets
  status `"paused"` (a plain-string status, no schema change);
  `resumeSourceImportJob` sets it back to `"uploaded"` and kicks
  the runner. Retry: `retryFailedSourceImportItems` re-queues
  failed items with `retryCount < 3`, `nextRetryAt = now + 60s ×
  2^retryCount` (60s, 120s, 240s — the delay uses the retryCount
  BEFORE increment); at the limit the item stays failed with
  reason "retry limit reached". The worker skips items whose
  `nextRetryAt` is in the future; a run that only skips such items
  leaves the job `"uploaded"` (not completed) so a later tick
  picks it up, and the worker never re-picks the same waiting job
  twice in one pass. Retrying also re-opens a completed job to
  `"uploaded"` — otherwise re-queued items would never run.
- **Source-policy calls.** Never scrape Amazon/1688/Shein
  (generic-page refuses those hosts). Never follow login walls or
  paywalls: a redirect to a login path or a 402 → Blocked. A page
  with CAPTCHA markers → Blocked. JSON-LD availability is an enum,
  not a quantity, so generic-page reports `stock: false` in its
  capabilities (InStock → stock undefined, OutOfStock → 0,
  `inventoryLevel` number → that number).
- **Default weight 100g, flagged.** Source data never carries a
  weight and the catalogue requires one, so imported draft variants
  get `weightGrams: 100` with `weightDefaulted: true` on the draft
  — the review screen must show the admin that the weight is a
  guess.
- **Draft price edits: validated ≥ 0, catalogue enforces > 0.**
  `updateSourceImportDraft` accepts integer paisa ≥ 0 (the task
  spec's bound), but the catalogue layer rejects a ৳0 price on
  apply with its own message — so a ৳0 draft price is stored on the
  draft but the product keeps its previous price until a positive
  price is entered. This is the catalogue's rule winning over the
  draft validation, not a bug.
- **`onDuplicate` stored in the job preview JSON.** The job-level
  duplicate choice (`prices` | `everything` | `skip`) lives in
  `ImportJob.preview` (`{ adapterId, onDuplicate, totalRefs }`),
  not as a column. A live product's price NEVER changes on
  re-import without explicit approval, unless the product has
  `autoSyncPrices` enabled — then a re-import applies price+stock
  changes automatically and records it (`priceAlert`, reason
  "auto-synced").
- **`createSourceImportJob` does not kick the runner.** The job is
  created `"uploaded"` and the caller (UI route / tick) kicks
  `runPendingSourceImportJobs`. `resumeSourceImportJob` is the
  exception: it kicks the runner fire-and-forget.
- **Test injection: `opts.adapter` / `opts.maxRunMs`.**
  `processSourceImportJob(jobId, { adapter, maxRunMs })` accepts an
  optional adapter override (a stub adapter for the whole job) and
  a run-cap override — for tests only; the UI path calls it without
  overrides. The 30-min pause is tested with a 100ms injected cap
  and a stub that delays the first fetch by 150ms.
- **`RawProduct.pricePaisa` is always recomputed by the service.**
  Adapters may fill `pricePaisa` as a convenience, but the service
  recomputes every variant price from `sourcePrice` + currency
  through the import settings (conversion → markup → rounding);
  a stale or wrong `pricePaisa` from an adapter can never reach
  the draft.
- **Deviations from the task contract (for the UI worker):**
  1. The 1688 adapter class is `Alibaba1688Adapter`, not
     `1688Adapter` — a JS identifier cannot start with a digit.
     Its adapter id is still `"1688-open"`.
  2. `processSourceImportJob` takes the optional second argument
     `{ adapter?; maxRunMs? }` (test injection; see above) — the
     task spec's signature has no options.
  3. `createSourceImportJob` returns a `SourceImportJobView`
     (status is a plain string, incl. `"paused"`), not the Prisma
     `ImportJob` — the batch `ImportJobView` status union has no
     `"paused"`.
  4. `resolveDuplicate` returns the updated
     `SourceImportItemView`, not void.
  5. `retryFailedSourceImportItems` re-opens the job to
     `"uploaded"` when items are re-queued (the spec did not say
     this; without it re-queued items never run).
  6. `updateSourceImportDraft` also accepts `machineTranslated`
     in the patch (used by the translation-confirm flow).
  7. `getSourceImportJobReport` includes `countsByStatus` in
     addition to `totals`.
  8. The manual-paste JSON validation is hand-written, not zod
     (the task said "validate with zod" — the paste shape is
     validated field-by-field with the same rules; the CSV path
     does use the Phase 5 zod-validated batch parser).

## Phase 7 — UI (2026-12-06, same release)

- **API subtree: `/api/admin/sources/`.** Chosen over extending
  `/api/admin/imports/` — the Phase 5 batch flow and the source
  flow are distinct jobs with distinct views; one subtree per flow
  keeps the routes and their RBAC obvious. Admin pages live under
  `/admin/imports/sources/` (list, `new`, `[id]`, `items/[itemId]`,
  `mappings`, `settings`).
- **Permissions.** Reads `imports.review`; mutations `imports.run`;
  import pricing settings `settings.edit` (Owner/Admin —
  Catalogue Managers run imports but don't set pricing); source API
  credentials `settings.payments` (Owner-only, same rule as the
  Phase 6 payment gateway credentials); mappings CRUD `imports.run`
  (same gating as the SKU-code editor).
- **`/api/jobs/tick` also kicks source imports.** The create-job
  route kicks `runPendingSourceImportJobs()` via `after()`; the
  minute tick now calls it too, so retry-delayed items (whose
  `nextRetryAt` is in the future when first re-queued) are picked
  up without another manual kick. Idempotent — the runner only
  claims `"uploaded"` jobs.
- **No test-only local-host allowance was needed.** The
  generic-page adapter accepts 127.0.0.1/localhost URLs as-is, so
  the E2E's robots-blocked check runs against a local test HTTP
  server with no production-code allowance and nothing to document
  as test-only.
- **Priceless-item review fix (genuine backend bug).** See
  CHANGELOG.md §0.8.0: `updateSourceImportDraft` could never
  create a draft product for a price-missing item, so Amazon
  imports (no price from the catalog) could never be priced on
  review. Fixed by extracting `createDraftProductFromDraft` and
  letting the draft update create the product once every variant
  is priced > 0, with the same duplicate + SKU-collision checks as
  the worker. Test-authoring note: a title-only paste defaults the
  variant SKU to the `sourceSku`, not `manual-1`.
- **Server-side sharp loading (genuine environment bug).** See
  CHANGELOG.md §0.8.0: webpack bundles the dynamic
  `import("sharp")` despite `serverExternalPackages`, breaking
  every server-side image download on this VM. `loadSharp` in
  `packages/db/src/image-processing.ts` now tries the native
  import first and falls back to loading the installed package's
  `main` entry via an indirect-eval dynamic import. The fallback
  is needed only in the production server; tests use the native
  path (vitest rejects eval'd dynamic imports).
- **`sourceCurrency` is per-variant, not top-level.** The
  manual-paste adapter reads it from each variant record; the
  form example and the E2E payload were corrected to match. A
  top-level `sourceCurrency` in pasted JSON is silently ignored
  (adapter behaviour, unchanged).
- **Client-side adapter detection mirrors the server registry.**
  `apps/storefront/src/lib/source-import-ui.ts` is a pure,
  client-safe helper (does not import `@ecommerce/importers`,
  which pulls in node:crypto): bare 10-char ASIN → amazon-spapi,
  bare ≥6-digit id → 1688-open, `.csv` URL → manual-csv,
  shein.com detects as generic-page with a warning that the
  server will refuse it. The `isAmazonHost` regex must match
  `amazon.co.uk` (`/^amazon\.[a-z]{2,}(\.[a-z]{2,})?$/`).

## Phase 8 — Discounts (2026-12-06)

- **Buy X get Y definition.** Within the discount's scoped
  eligible set, for every complete group of (buyQty + getQty)
  items the cheapest getQty items in that group are free. In
  effect the free amount is the sum of the cheapest
  `floor(totalQty / (buyQty + getQty)) * getQty` unit prices,
  allocated cheapest-first to lines. Example: buy 2 get 1 on 7
  items frees the 2 cheapest units. The spec does not define the
  rule, so this is the definition; it matches the usual retail
  reading ("the cheapest item(s) free") and keeps the maths in
  integer paisa with no rounding.
- **Delete when used: blocked, not soft-deleted.** A discount with
  any `DiscountUsage` row cannot be deleted (the API returns 422
  naming the usage count and telling the admin to disable it
  instead); a never-used discount deletes cleanly. Rationale:
  usage rows are the audit trail for what customers actually paid
  — deleting the discount would orphan the explanation of past
  orders and invoices. Disabling (`isActive: false`) is the way to
  stop a used discount; a disabled code is rejected with the exact
  invalid-code message, same as expired.
- **Stacking default: one code per order, plus automatic
  discounts.** Each discount is computed independently against
  pre-discount prices, then the amounts are combined and clamped
  at the order subtotal (never negative). The `discounts` settings
  key holds `maxCodesPerOrder` (1–5, default 1); raising it allows
  more codes per order. Automatic discounts are never counted
  against the code limit. A future change could compute discounts
  sequentially (each on the already-discounted subtotal); that
  would change amounts, so it would need a spec decision, not a
  silent change.
- **Usage-limit enforcement is two layers.** Evaluation counts
  usages for pricing, but the authoritative check is
  `recordDiscountUsage` re-checking total/per-customer limits and
  first-order-only under a `SELECT … FOR UPDATE` row lock on the
  discount row inside the order transaction. A limit hit by a
  concurrent checkout fails the whole order with the exact
  invalid-code message — the customer sees the same message as
  any other invalid code, never a hint about the limit.
- **Minimum subtotal is checked against the eligible (scoped)
  subtotal**, not the whole-order subtotal. A product-scoped
  discount with a ৳1,000 minimum requires ৳1,000 of eligible
  products in the bag, even if the order total is higher.
- **Free-delivery threshold uses the pre-discount subtotal.**
  The shipping quote is computed before discounts, so a discount
  cannot push an order below the free-delivery threshold (and a
  discount cannot pull one above it either — the threshold is
  judged on the undiscounted subtotal).
- **`Order.discountId` is the primary discount only.** It is the
  code discount if one was used, else the largest automatic
  discount. Every applied discount is recorded in full in
  `DiscountUsage` rows (discount, order, customer, amount); the
  `discountId` column is a convenience pointer for the order
  detail page and invoice, not the record of truth.
- **Date range: end date inclusive** (`now <= endsAt` is valid).
  Admin enters dates in Asia/Dhaka (datetime-local inputs);
  they are stored UTC and displayed back in Dhaka time.
- **Preview endpoint returns HTTP 200 for an invalid code.**
  `POST /api/checkout/validate-code` answers `{ok:false, message}`
  with status 200: the client treats it as a validation result,
  not an error. Only a malformed request or a server failure is a
  4xx/5xx.
- **Per-line allocation: proportional by line value** for
  percentage/fixed discounts; cheapest-first for buy-X-get-Y. The
  per-line amounts always sum exactly to the order discount total
  (integer paisa, remainder assigned to the largest line).
- **Customer group is stored but has no groups behind it yet.**
  `customerGroup` defaults to `"all"`; the condition only bites
  when a non-`"all"` group is set, and no customer-group
  management exists yet (a settings-panel concern, owned by
  another Phase 8 worker). Setting a group today effectively
  disables the discount for everyone — the admin form does not
  offer non-`"all"` groups until groups exist.
  **Update 2026-12-07 (Settings workstream): groups now exist**
  — create/rename/deactivate on the admin customers page, assign
  from the customer detail page; the discount condition is usable.
- **`validateCouponFormat` widened 4–20 → 4–30 chars** per spec
  §11 (the Phase 6 coupon format check was 4–20; the spec's
  discount code range is 4–30). The existing storefront test was
  updated to pin 4–30 / 31 chars.

## Phase 8 — Settings + Reporting + Carried fixes (2026-12-07)

- **Revenue convention (reporting, §10).** Sales reports count
  orders that were not cancelled; refunded amounts are NOT
  subtracted — a refunded order still shows its original total.
  Refunds are visible per order in the admin order list. Rationale:
  the report answers "what did we sell in this period", and
  subtracting refunds would understate gross sales; a net-revenue
  figure is a later reporting addition, not a silent change to
  this one.
- **Store credit (§13).** Ledger rows (`StoreCreditLedger`) +
  atomically maintained `Customer.storeCreditBalancePaisa`, moved
  only by conditional updates, so "use" can never exceed the
  balance even under concurrency; amounts are always positive and
  `kind` (`issue|use|refund`) gives the direction. `refund`
  returns credit (e.g. an order paid with credit is cancelled).
  Guest orders cannot receive credit (no customer record). Credit
  is forfeited on data deletion (ledger entry records the
  forfeiture). `receiveReturn` writes to the ledger when
  `storeCreditPaisa > 0` on an order with a customer.
- **2FA state (§13 Staff).** `User.twoFactorEnabled` exists but no
  authenticator/TOTP flow is built. The
  `staff.enforce2faOwnerAdmin` setting records the policy only;
  login does NOT block on it — enforcing without an authenticator
  would lock staff out. The UI says this plainly. Building the
  authenticator flow is a separate piece of work.
- **Staff invites (§13).** Temporary password (min 10 chars,
  Argon2id) shared out of band; no invite email is sent yet, never
  faked as sent. Email/SMS sending in general is still not
  connected (Phase 6 exception, unchanged).
- **Custom roles (§13).** Effective permissions = built-in role
  permissions PLUS the active custom role's; enforced server-side
  via `actor()` and the API gates (`userCan()`). Role spelling:
  the Prisma enum uses `Catalogue_Manager`/`Order_Manager` while
  core RBAC and sessions use "Catalogue Manager"/"Order Manager"
  — mapped at the boundary in `staff.ts`. Cannot deactivate self
  or the last active Owner; cannot demote the last active Owner;
  cannot delete a custom role while it is assigned.
- **Missing SKUs (§6.3).** "Missing" = blank SKU (`sku: ""`).
  The single-product form and batch import both require a SKU, so
  blank SKUs can only come from legacy/imported rows. Generation
  uses the Phase 5 item-code generator (per variant, atomic
  per-type counters, collision-safe; type = productType, else
  category name, else "General"), one audit entry per product
  touched.
- **Legal pages (§13).** Every save snapshots the previous
  content into `LegalPageVersion` and bumps the version; restore
  writes old content as a NEW version; history is never
  rewritten. Body HTML is sanitised with the shared allow-list
  (scripts stripped — verified in test).
- **Data deletion (§13).** The customer row is anonymised in
  place (not hard-deleted, so the unique-email index never
  collides later); orders are kept as financial records but
  unlinked (`customerId: null`); credit is forfeited.
- **Redirects (§13 Domains).** Enforced at runtime by Edge
  middleware via the internal lookup API (60 s cache); a lookup
  failure never takes the storefront down. HTTPS enforcement is
  production-only (localhost/127.0.0.1 are skipped).
- **Backups (§13).** Backups run OUTSIDE the app (pg_dump on a
  schedule, see README); the settings key only records the
  configured schedule and retention. The audit log is viewed from
  the Backups & audit page (link to `/admin/audit`).
- **Import settings (§13).** Exchange rates remain manual-only;
  credentials and the exchange-rate table live on the existing
  Import Sources settings page (`/admin/imports/sources/settings`).
- **Tick caller (§9, scheduled publishes + reservation expiry).**
  The tick endpoint (`POST /api/jobs/tick`, `x-rarehaul-job-key`
  vs `JOB_TICK_KEY`, 401 without/wrong, 503 if unset) is called
  every minute by `scripts/tick-cron.sh` via a crontab entry on
  this dev VM. The VM's cron daemon does NOT auto-start after a
  VM restart (re-run `/usr/sbin/cron`) and the crontab lives
  outside `~`, so it is not durable across a VM replacement — the
  durable caller is the production cron on the VPS (see README).
  The tick is idempotent, so a missed minute is harmless.
- **Per-variant dimensions (§5.1).** Length/width/height per
  variant, stored in cm, optional, 0.1–300 cm, validated client +
  server. Dimensions are stored and displayed but NOT used by
  shipping rates: weight-based shipping uses `weightGrams` only;
  there is no volumetric pricing in §12, so adding it would be
  inventing a rate rule the spec never defines.
- **Local-disk image serving (Phase 5 fix).** A route handler at
  `GET /uploads/[...path]` streams files from the local-disk
  backend with an image-extension allow-list, path-traversal
  guard and 1-day cache headers. It takes precedence over
  `public/` static serving for uploaded files (verified by the
  E2E: upload while the server runs → 200 without restart). On
  S3/R2 the existing path stays.

## Phase 8 — Hardening + final checklist (2026-12-07)

### Security review (§14)

- **Login rate limiting (5 failures / 15 min, per account AND per
  IP).** `packages/core/src/rate-limit.ts` (`LoginRateLimiter`,
  injectable clock) + `apps/storefront/src/lib/login-rate-limit.ts`
  (process-wide singleton). Enforced in `authorize()` before the
  password check; a blocked attempt throws `RATE_LIMIT_MESSAGE`
  ("Too many failed login attempts. Try again in 15 minutes."),
  which Auth.js surfaces as a Configuration error page — distinct
  from a wrong password (`CredentialsSignin`). A successful login
  clears the account bucket only; the IP bucket keeps its history.
  IP comes from the first `X-Forwarded-For` hop, else `X-Real-IP`,
  else the direct peer — trusted behind a reverse proxy; on this VM
  direct, XFF is spoofable (acceptable for dev, documented).
  **In-memory per process: a multi-instance deployment needs a
  shared (Redis) store or limits will not hold across instances.**
  Verified end to end (`scripts/e2e-hardening.mjs` 47/47, fresh
  throwaway email + random documentation IP per run so the seed
  admin can never be locked by the test).
- **Sessions: 60 min staff, 30 days customer.** `sessionExpirySeconds()`
  (`packages/core/src/session.ts`). First implementation set
  `token.exp` in the Auth.js `jwt` callback — but the stock encoder
  overwrites `exp` from the global `maxAge`, so customers also got
  60 minutes (caught by the hardening E2E, which decodes the real
  cookie). Fixed with a custom `jwt.encode` in `lib/auth.ts` that
  mirrors @auth/core's encoding exactly (HKDF-derived A256GCM key,
  `Auth.js Generated Encryption Key (<salt>)` info string, `alg: dir`)
  and honours `token.exp` when the callback set one. The cookie
  itself lives 30 days (`session.maxAge` = customer lifetime); the
  JWT `exp` inside it enforces the staff 60-minute limit — a lingering
  staff cookie is harmless once its token has expired. Verified by
  decoding real session cookies with `@auth/core/jwt`: staff
  `exp - iat = 3600`, customer `exp - iat = 2592000`.
- **CAPTCHA: no provider connected.** The `security` settings key
  accepts only `captchaProvider: "none"` (validated; any other value
  is rejected) and the Security settings page says so honestly
  ("Not configured — no CAPTCHA provider"). Do NOT fake a CAPTCHA.
  Adding a provider means extending the enum, storing keys encrypted,
  and wiring the sign-in challenge — none of that is built.
- **CSP.** `apps/storefront/src/middleware.ts` sets a per-request nonce
  (`crypto.randomUUID`), `Content-Security-Policy` via
  `buildCsp` (`packages/core/src/csp.ts`): `script-src 'self'
  'nonce-…'`, never `'unsafe-inline'`; `style-src 'unsafe-inline'`
  stays (Next.js/theme inline styles cannot execute code);
  `object-src 'none'`, `frame-ancestors 'none'`, `form-action 'self'`,
  `upgrade-insecure-requests`. Allow-listed domains go to
  connect/img/font only, never script-src. CSP allow-list is
  env-driven (`RAREHAUL_CSP_ALLOWED_DOMAINS`, comma-separated, empty
  by default). JSON-LD `<script type="application/ld+json">` blocks
  are data, not executable, and are not blocked by `script-src`.
  Verified live (`e2e-hardening.mjs`: header + nonce + no
  `unsafe-inline` on home/PDP/admin login).
- **CSRF.** Middleware checks Origin (or Referer when no Origin) on
  mutating `/api/*` requests: cross-origin → 403 "Cross-origin
  request rejected". Exempt: `/api/auth/` (Auth.js own CSRF) and
  `/api/payments/webhook/` (gateway signature). Requests with neither
  header are allowed (curl/scripts/non-browser clients). Verified
  (`e2e-hardening.mjs`: evil Origin → 403, same-origin unauthenticated
  → 401).
- **Security audit.** `scripts/audit-security.mjs` (static, no server
  needed): every `route.ts` under `app/api/admin/` has an RBAC gate;
  every mutating public route has an auth gate or a documented
  exemption; every mutating route that reads a body validates input
  (zod in route, or a validating service call); every
  `lib/admin-*.ts` module gates on `actor()`/`auth()`. **122/122
  checks pass.** Honest limit: the audit is static — it verifies
  gates exist, not that each gate uses the *right* permission; the
  pinned RBAC matrix test + E2E cover behaviour.
- **PII in logs.** `logError` (`apps/storefront/src/lib/log.ts`) logs
  only the message through `redactPii` (`packages/core/src/log-mask.ts`:
  masks BD phones + emails in free text, `maskEmail`, `maskAddress`).
  `console.error` replaced in 7 API route files. Audit entries contain
  no customer PII by design (`order.create` stores only orderNumber /
  totalPaisa / paymentMethod).
- **Secret scanner.** `.gitleaks.toml` + `scripts/secret-scan.mjs` (no
  dependency) + `.githooks/pre-commit` (runs the scanner on staged
  files, plus gitleaks if installed) + `scripts/install-hooks.sh`.
  Default scope is git-tracked files (437); `.env` files are
  gitignored — scan them explicitly
  (`node scripts/secret-scan.mjs .env apps/storefront/.env`).
  Verified: clean scan, and catch-tests for a non-example AWS key, a
  Slack token, a generic high-entropy token and a real password in an
  env file. The scanner found a real issue: the literal dev seed
  password was printed in `README.md` and in the usage comments of all
  10 E2E scripts — replaced with `$ADMIN_SEED_PASSWORD` references.
  The seed default itself stays (documented dev-only, rotate before
  deployment). Caveat: this VM's git wrapper moves `.git/hooks` aside
  ("repo hooks never run here"), so the pre-commit hook cannot be
  verified by an actual commit on this VM. **No CI pipeline exists —
  do not claim one.**
- **npm audit: BLOCKED, not passed.** `npm audit` fails on this VM
  (`403 Forbidden - POST https://registry.npmjs.org/-/npm/v1/security/
  audits/quick - policy_denied`). No audit result exists. Must run
  where registry access is allowed (VPS/CI).
- **Auto-rollback threshold wiring (bug found by this phase's audit).**
  `checkAutoRollback` read the threshold/enabled only from env vars,
  so the new Security settings fields would have silently done
  nothing. It now reads the DB `security` settings key
  (`autoRollbackEnabled`, `autoRollbackThresholdPct`, default
  enabled/2%), with the env vars (`RAREHAUL_AUTO_ROLLBACK_ENABLED`,
  `RAREHAUL_AUTO_ROLLBACK_THRESHOLD_PCT`) as overrides. Covered by a
  new db test (30% spike held at a 50% admin threshold, rolled back
  at 2%).
- **Comma prices (§15).** `parsePriceToPaisa` accepts and normalises
  comma thousands separators ("1,250" → 125000 paisa); ambiguous
  forms ("12,50", "1,25,0") are rejected with a clear error.
- **XLSX (§15).** `xlsxBufferToRows` reads with `raw: false` so
  text-formatted SKU/barcode cells keep leading zeros ("0123" stays
  "0123"); `xlsxWarnings` flags formula cells (read as cached values
  only) and merged ranges; warnings surface in the import preview.
- **Security settings UI.** `Settings → Security`: CAPTCHA provider
  (only "Not configured"), login max failures (default 5), lockout
  minutes (default 15), auto-rollback enabled (default true),
  auto-rollback threshold % (default 2). Saves are validated and
  audit-logged via the existing `mergeSetting` path.
- **Per-role tests.** The core RBAC suite now pins the full 6-role ×
  27-permission matrix (Owner all; Admin all except
  `settings.payments` and `staff.manage`; Catalogue Manager, Order
  Manager, Support, Read-only as in `ROLE_PERMISSIONS`).

### Accessibility (§17)

- axe-core + jsdom installed as storefront devDependencies;
  `scripts/a11y-audit.mjs` (8 pages, 0 violations) and
  `scripts/a11y-contrast.mjs` (10/10 pairs AA). Method recorded
  honestly: axe in jsdom (no layout engine — contrast checked
  separately), keyboard audit via DOM/source inspection + the
  existing focus-trap code, mobile via viewport meta + responsive
  classes. A real-browser keyboard/mobile pass remains an open item
  for the deployment machine.
- **Contrast fix (deliberate deviation from spec §3.1):** the spec's
  muted token `#757575` fails WCAG AA on the light-grey surface
  (4.23:1, needs 4.5:1). Darkened to `#6E6E6E` (4.68:1 on `#F5F5F5`,
  5.10:1 on white) in `packages/ui/src/tokens.ts`, the theme files
  (schema default + data + CSS) and the live theme (re-seeded); all
  409 hardcoded `text-[#757575]` usages now use
  `text-[var(--color-text-muted)]` so muted text follows the theme
  token everywhere. The remaining `#757575` on the home page is
  inside seed SVG placeholder images (a fill colour, not text).
- **Filter panel fix:** `aria-pressed` on `<Link>` elements is not
  allowed by ARIA — replaced with `aria-current` (3 places in
  `FilterPanel.tsx`). The size-guide modal needs no fix: it is a
  native `<dialog>` opened with `showModal()`, so focus trap, Escape
  and focus return are native; the bag count already had an
  `aria-live="polite"` announcement in the site header (the first
  audit check looked in the wrong file).

### Load test (§16) — target NOT met on this VM

- `scripts/load-test.mjs` (500 concurrent, 1000 requests, 13 URLs):
  **0 errors, 5.5 req/s, p50 89,864 ms, p95 95,211 ms, p99 101,736
  ms.** Single-user latency is fine (PDP 0.17 s by curl; 1 concurrent
  p50 158 ms / p95 388 ms — target met) and throughput caps at
  ~5.5 req/s at every concurrency (1/10/50/500), so the VM's 1.5
  shared CPUs saturate — client and server share the same VM.
  Needed: dedicated VPS cores for the server alone, the load client
  on a separate machine, and page/CDN caching at deployment. Do not
  present the 500-user target as met.

### Backup and restore (§16)

- `scripts/backup-db.sh` (pg_dump custom format + sha256, strips the
  Prisma `?schema=public` query param pg_dump rejects, never prints
  the password); `docs/BACKUP.md` runbook (daily 03:00 Asia/Dhaka,
  30-day retention, scratch-restore verification). Verified twice:
  (1) restore into scratch DB `ecommerce_restore_test` with row
  counts matching live exactly; (2) on 2026-12-07 a VM restart wiped
  the Postgres cluster (role + both databases gone) — re-provisioned
  from the repo and restored from
  `backups/ecommerce-20261206T192456Z.dump`, counts matching exactly
  (12/186/1/1/1/623). `backups/` is git-ignored.

### §17 checklist deviations found (see CHECKLIST.md for the full tables)

- §3A.14 theme optimistic locking / merge view: **not implemented**
  (editor sends the full file set; every save mints a version; no
  conflict warning).
- §3A.14 contrast explicit confirmation on save: warning exists in
  the engine, no UI confirmation flow.
- §3A.14 alt-text save block for the live theme: warning only (hero
  slides), not a block.
- §3A.14 per-section timeout placeholder: whole-template fallback to
  the last working version instead; no single-timeout admin alert.
- §3A.14 publish-while-import/checkout: untested (design pins the
  version per request).
- §3A.14 "Developer role required": no Developer role exists; inline
  scripts are blocked for **all** roles by publish validation + CSP.
- §3A.14 image-in-use delete block: no image-library delete path
  exists to block (images are replaced, not removed).
- §15 compare-at auto-clear on import: batch import **rejects** the
  row instead of clearing compare-at; source import has no clearing.
- §15 gateway-down alternatives, network-drop retry, bag removal on
  variant delete, size-chart mismatch warning list: implemented (or
  partly) but without a dedicated test.
- §15 "Exchange rate not set for CNY" is implemented as "No exchange
  rate set for CNY" — same behaviour, different wording.

### Verification (2026-12-07)

- `npm run test:all`: **648/648** (core 300, db 155, importers 82,
  payments 10, theme-engine 53, storefront 48).
- E2E on a freshly started production server: catalogue 15/15,
  storefront 36/36, theme 28/28, sizecharts 36/36, batch 41/41,
  checkout 57/57, import 59/59, discounts 34/34, settings 87/87,
  hardening 47/47 — **440 checks**.
- `npm run build` + `npm run lint` pass. `scripts/audit-security.mjs`
  122/122. `node scripts/secret-scan.mjs` clean.
- Load test: see above (target not met on this VM).
- Lighthouse mobile PDP score: not measured — no Chrome on this VM
  (the README documents the sandboxed Chromium path for the
  deployment machine).
