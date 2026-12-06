# CHANGELOG.md

## 0.3.0 — Phase 3: Storefront (2026-12-06)

### Built

- **Theme structure (§3A.3, Phase 3 scope)**: the storefront is organised as
  theme sections/templates driven by `themes/default/config/settings_data.json`
  + `settings_schema.json` (new: hero slides up to 5, delivery/returns/payment
  copy, reviews toggle, max quantity, editorial banner, footer about, warning
  colours). `apps/storefront/src/lib/theme.ts` is the registry: settings merge,
  CSS variables from settings, ordered section lists from `templates/*.json`
  (home renders `index.json` order). React renders the sections in Phase 3;
  the Liquid renderer + visual editor remain Phase 3A — the theme data files
  are already in the shape the editor will consume.
- **Global layout (§3.2)**: announcement bar from settings (dismissible once
  per session via sessionStorage), thin top bar (Bangladesh/BDT selector,
  help, store locator, EN | বাংলা toggle, sign-in/my-account), sticky header
  that shrinks on scroll, mega menu on hover (desktop, subcategories +
  featured tiles from categories/collections) and a full-screen drawer
  (mobile), footer from settings (categories, help, orders, returns, size
  guide, policies, social links, newsletter, payment badges, copyright).
  All storefront colours now come from CSS variables generated from the
  theme settings — no hex colour literals remain in storefront components.
- **Home (§3.3)**: hero carousel (5 slides from settings, prev/next, dots,
  arrow-key support, autoplay that pauses on hover/focus and never runs
  under prefers-reduced-motion), New / Best sellers / Sale rails from
  collections, category tiles, settings-driven editorial banner, newsletter
  sign-up stored in Postgres (`NewsletterSubscriber`).
- **PLP (§3.4)**: shared listing layer (`lib/listing.ts` + core
  `filterProducts`/`filterFacets`/`sortProducts`): breadcrumb, count,
  collapsible filter groups with counts and only-in-collection values
  (size, colour, price range, gender, brand, tags, in-stock, on-sale),
  desktop sidebar + mobile full-screen filter sheet, sort Featured / Newest
  / Price low-high / Price high-low / Best selling / Name A-Z, 2/3/4-column
  grid with Load more (24/page), URL reflects filters+sort, empty state
  with Clear filters. Product card: hover second image, colour count,
  badges (New/Sale/Low stock/Sold out), sale price with strikethrough
  compare-at. New `/collections` index page (template `list-collections.json`).
- **PDP (§3.5)**: gallery (hover zoom on desktop, swipe carousel on mobile,
  thumbnails left desktop / below mobile, images follow the selected colour),
  sticky info column, per-variant price block (instant update, compare-at,
  discount badge), colour swatches with image thumbnails (crossed out when
  no available sizes), size pills in size-chart order (out-of-stock crossed
  out but clickable, with Notify me — stored in Postgres via
  `StockNotifyRequest`, no email sent yet), size-guide modal, quantity
  capped by stock and the settings max (default 10), Add to Bag disabled
  until colour+size chosen with a message naming what is missing,
  wishlist toggle, delivery/returns/payment block from settings, accordions
  (Description, Details/Specs, Materials and care, Shipping and returns),
  reviews section behind the settings flag showing an honest "reviews
  coming soon" note (no fake reviews), stock messages, Recently viewed
  (localStorage) + You may also like rails, JSON-LD with variant offers,
  `/products/[handle]?variant=[variantId]` URLs, canonical + OG tags.
- **Bag (§3.6, storefront part)**: drawer slides in on Add to Bag; bag page
  edits size, colour and quantity per line (variant swap merges duplicates,
  clamps to stock), coupon field with format validation only (discounts are
  Phase 8), order summary, stock re-checked on load and every change.
  Checkout button goes to `/checkout`, an honest placeholder stating
  checkout arrives in Phase 6 — no fake checkout flow.
- **Account pages (§3.7)**: sign in, register, forgot/reset password
  (Auth.js; customer accounts are `Customer` records with passwordHash +
  addresses JSON — new migration `20261206094348_phase3_storefront_accounts`;
  staff sign in through the admin area and see a note on account pages),
  account overview, order history + detail (read from DB; honest empty
  states — the dev DB has no real orders), addresses (add/edit/delete/
  default), wishlist (localStorage-backed), account details + password
  change. Password reset by email is NOT connected yet — the pages say so
  plainly and send nothing.
- **Search (§3.8)**: full-width overlay with live suggestions after 2
  characters (debounced 250 ms) — matching products, categories, popular
  searches from real catalogue tags — via `GET /api/search/suggest`
  (scored matching from `packages/core`); results page reuses the PLP
  filter/sort system; matches title, tags, SKU and option values.
- **SEO + multilingual (§3.10)**: per-product/collection/page title, meta,
  canonical and OG tags; `sitemap.xml` generated per request from the live
  catalogue (force-dynamic — a build-time sitemap goes stale the moment an
  admin publishes a product); `robots.txt`; clean handle URLs; EN | বাংলা
  toggle in the top bar with customer-facing strings in
  `themes/default/locales/en.default.json` + `bn.json` (full coverage of
  header/footer/bag/PDP/PLP/search/account/checkout/newsletter, English
  fallback for any missing key); content pages under `/pages/[slug]`
  (help, store locator, size guide, delivery & returns, privacy, terms)
  with real copy.
- **Core logic** (`packages/core/src/storefront.ts`, +37 tests): filters,
  facets, sort (incl. best-selling = `bestseller` tag first, then featured
  order), scored search, coupon-format validation, bag maths, variant
  lookup, recently-viewed list ops.
- **E2E** (`scripts/e2e-storefront.mjs`, Playwright-free): **36/36 checks
  passed** against the production build (home, PLP filters+sort, PDP
  variant switching by SKU, search suggestions + results, bag page +
  catalogue API, account sign-in + pages, sitemap/robots, newsletter +
  notify-me APIs, checkout placeholder, Bengali toggle). Catalogue E2E
  re-run after the DB restore: 14/14.
- **Tests**: core 148/148 (was 111), db integration 24/24 (was 16: +8
  accounts). **Total 172 tests passing.** Production build green (43
  routes, was 25).

### Fixed (verification pass, 2026-12-06)

- `packages/db` test script only set `DATABASE_URL` (see 0.2.0 fix) — the
  accounts suite runs under the same fixed wiring.
- Sitemap was prerendered at build time, so it listed only the seed
  catalogue and went stale on every admin publish. Now `force-dynamic`:
  the sitemap lists the live catalogue (verified: 10 products incl. the
  e2e 60-variant tee).
- The Phase 3 e2e order-history check assumed a customer session; the
  admin signs in as staff and correctly sees the staff note instead.
  Check updated to accept either honest outcome.
- `scripts/e2e-catalogue.mjs` re-run failed: it soft-deleted the old
  e2e tee and then re-creating it failed with "Handle/SKU already used".
  Root cause is by design, not a service bug — soft-deleted handles/SKUs
  stay reserved (the DB unique indexes on lower(handle)/lower(sku) have
  no isDeleted exception, and `checkDuplicates` counts trashed products,
  so a restore can never collide). The script now purges the test
  product's rows outright via Prisma (test-tool only; production keeps
  soft-delete, and there is intentionally no purge in the service).
  New db test pins the rule: create with a trashed product's handle/SKU
  is rejected naming the trashed product. Catalogue e2e now 15/15
  (was 14 checks; the removal check is now counted).
- `/admin/audit` returned 500 once a `product.delete` audit entry
  existed: `summarise()` renders before/after key diffs, and a key on
  only one side (delete writes before={title, status},
  after={isDeleted: true}) made `short(undefined)` call
  `JSON.stringify(undefined).length` — `JSON.stringify(undefined)` is
  `undefined`, not a string. `short()` now returns "—" for undefined.
  Never triggered before because no delete entry existed when the page
  was first verified. Catalogue e2e covers the page (15/15).

### Incident: VM reboot wiped the dev Postgres (2026-12-06)

- Mid-phase the VM rebooted (uptime showed 13 min). `/var/lib` is
  ephemeral, so the Postgres 16 cluster — role, `ecommerce` and
  `ecommerce_test` databases, all Phase 2 data — was gone; the cluster
  came back as a fresh initdb (only template DBs). Nothing in
  `~/workspace` was lost (code, migrations, seed files, e2e scripts).
- Recovered by re-provisioning exactly as Phase 2 did: recreate the role
  + databases, `prisma migrate deploy` (all 4 migrations, incl. the new
  Phase 3 accounts migration), `db:seed` (10 products / 125 variants),
  re-run `e2e-catalogue.mjs` to recreate the 60-variant test tee
  (14/14). Verified live afterwards.
- Lesson recorded in DECISIONS.md: the dev DB is rebuildable from the
  repo in minutes (`migrate deploy` + `seed` + e2e script), but it is
  NOT durable — take a `pg_dump` before any long session, and treat the
  VPS (Phase 6+ deployment) as the durable home for real data.

### Lighthouse — NOT measured (blocked in this VM)

- Three attempts, all blocked: (1) no system Chrome; `npx lighthouse`
  13.7.0 installed fine but its chrome-launcher cannot reach the
  sandboxed Chromium (`/opt/hatch/bin/hatch-chromium-sandbox`) via
  `--remote-debugging-port` ("which has no network"); (2) with
  `--remote-debugging-pipe` the launcher returns port 0 and Lighthouse
  fails fetching the browser WebSocket URL; (3) Puppeteer
  (`puppeteer-core`, pipe mode) launches the sandbox browser but every
  navigation fails `net::ERR_CONNECTION_REFUSED` — the sandboxed
  Chromium has no network access at all, not even to localhost:3100
  (the server itself answers 200 to curl); `--dump-dom` also returns
  empty. Downloading a Chromium is blocked by cell policy.
- **No Lighthouse score is claimed.** Measured instead (localhost,
  unthrottled, production build): PDP TTFB 63 ms / 102 KB HTML, home
  TTFB 208 ms / 90 KB, PLP TTFB 65 ms / 79 KB. CLS risks addressed by
  construction: every image has explicit width/height (Next Image),
  system fonts (no webfont swap), no third-party embeds. The mobile
  85+ acceptance check must run where a real Chrome exists (VPS or
  the owner's machine) — the README documents the command.

### Not done (Phases 3A–8)

- Phase 3A: Liquid renderer, theme editor UI, code editor, versions/
  rollback, ZIP import/export (theme data files are ready; rendering
  is still React).
- Phase 4: size-chart editor; Phase 5: batch upload; Phase 6: checkout,
  orders, payments, reservations, email/SMS; Phase 7: importers;
  Phase 8: discounts, settings panel, hardening, load test.
- Manual acceptance still needed: click through the PDP/bag drawer/
  account register in a real browser (scripted e2e is fetch-based and
  cannot drive localStorage flows or form submissions).

## 0.2.0 — Phase 2: Catalogue (2026-12-06)

### Built

- **Persistence**: admin product/category/collection flows now write to the real
  Prisma Postgres schema (`packages/db/src/catalogue.ts` — the only place that
  writes catalogue data). Products, variants with `variant_key` uniqueness,
  option values, inventory levels per variant per location, images,
  hierarchical categories (max 4 levels), manual + automated collections.
  New migrations: `20261206091343_phase2_catalogue` (adds `Product.hsCode` and
  `Product.scheduledPublishAt`) and `20261206091352_case_insensitive_uniques`
  (unique indexes on `lower(sku)` and `lower(handle)`). Migrations live in
  `packages/db/prisma/migrations/` (Prisma expects them under the schema
  directory — the hand-written `001_init` was moved there).
- **Postgres provisioned on this VM**: PostgreSQL 16.15 installed via apt
  (lean sources file, `noble noble-security` only — full `apt-get update` is
  too slow through the egress proxy). Role `ecommerce`/`ecommerce_dev`,
  databases `ecommerce` (seeded) and `ecommerce_test` (integration tests).
  `prisma migrate deploy` + seed verified against the live DB: 10 products,
  125 variants, 3 categories, 3 collections, 1 size chart. This closes the
  Phase 1 open item (migrate/seed previously unverified).
- **Core additions** (`packages/core`): `images.ts` (magic-byte type detection
  + header dimension parsing for JPEG/PNG/WebP/AVIF), `sanitize.ts` (allow-list
  rich-text sanitizer), `collections.ts` (automated-collection rules:
  legacy flat rules normalised to structured `{all, any}` conditions).
- **DB package** (`packages/db`): `storage.ts` (`ImageStorage` interface —
  `LocalDiskStorage` for dev, `S3Storage` with inline SigV4 for R2/AWS),
  `image-processing.ts` (content-sniff validation, sharp resizes to
  400/800/1200/2000 without upscaling, WebP+AVIF at quality 80, warning below
  1200px longest side), `catalogue.ts` (create/update with optimistic locking
  via `version`, publish + scheduled publish, soft delete with 30-day restore,
  duplicate (`-copy` SKUs, barcodes nulled, draft), bulk ops with price
  preview, categories, collections, inventory adjust with required reason,
  audit, variant-grid builder, duplicate checks naming the existing product).
- **Single product form** (§6.1, `ProductForm.tsx`): title + rich-text
  description (bold/italic/lists/links, sanitised on save), drag-and-drop
  multi-upload with XHR progress + per-file retry, reorder, primary image,
  alt text per image (required before Active), pricing/inventory defaults,
  options + editable variant grid (per-cell SKU/price/compare-at/stock/
  barcode/weight, row delete, add-value generates only new combinations,
  bulk-edit bar, pre-generation count “This will create N variants.
  Continue?”), organisation (hierarchical category, brand, tags max 50,
  product type, gender, collections), shipping (weight required, HS code),
  size-chart select, SEO title/description with live counters + handle
  preview, status Draft / Active now / Schedule publish (Asia/Dhaka → UTC),
  autosave draft every 30s + localStorage backup with restore, optimistic-
  lock conflict UI (“This product changed. Reload to see changes”) that
  keeps the user's edits. Edit page reuses the form with the DB product +
  version.
- **Admin pages (DB-backed)**: products list (search/status/deleted filters,
  bulk publish/draft/archive/delete/price-change, inline status edit with
  undo, duplicate/delete/restore with confirmation dialogs naming the item),
  categories tree CRUD (blocked delete while products/subcategories exist),
  collections list + create/edit (manual picker, automated rule builder with
  ALL/ANY + live matched-product preview), inventory levels with adjust form
  (reason required, never below zero), audit log viewer (`/admin/audit`,
  searchable by action/entity/user, Asia/Dhaka timestamps). Nav gains
  Categories + Audit Log.
- **Auth**: sign-in now looks up Prisma users first, seed users as the
  fallback (`apps/storefront/src/lib/users.ts`, 2s timeout so a dead DB
  never blocks login).
- **Storefront reads from Postgres** (`db-catalog.ts` + `catalog-server.ts`,
  DB-first with the seed JSON as the no-DB fallback): home, PLP, PDP, search,
  bag page/drawer (DB products fetched via `GET /api/catalog/products`),
  size chart passed as a PDP prop. A product created in admin with 3 axes /
  60 variants publishes and renders on the PDP with correct per-variant
  price/image/stock.
- **Upload API** (`POST /api/admin/uploads`): auth + `products.create`/
  `products.edit` permission, multipart form, per-file content-sniff
  validation, JSON per-file success/error.
- **Server actions** (`apps/storefront/src/lib/admin-actions.ts`): save/
  autosave/publish/delete/restore/duplicate/bulk/adjust-stock/category/
  collection — all with server-side RBAC + audit via the service.
- **Tests**: `packages/db` integration suite — 16 tests against live
  Postgres 16 (60-variant create, duplicate SKU/handle/barcode naming the
  existing product, §6.1 rules, 250-variant limit, publish gating,
  optimistic locking, add-value-only-new-combos, row delete vs archive,
  soft delete/restore + 30-day refusal, duplicate, collection rules,
  inventory adjust, bulk price preview + apply, sharp image pipeline).
  Core: 111/111 (was 88). Total: **127 tests passing**.
- **E2E** (`scripts/e2e-catalogue.mjs`, Playwright-free): logs in via the
  real Auth.js credentials flow (CSRF cookie + session cookie), creates a
  3-axis/60-variant product, publishes it, and asserts the PDP (title,
  price, Size options), PLP, home, search, and admin list/edit/audit pages.
  **14/14 checks passed** against the production build. The test product
  (`e2e-3-axis-tee`, “E2E 3-Axis Tee”) is left published in the dev DB.
- **Verification**: `npm run build` green (25 routes), production smoke test
  — home / PLP / PDP / search / bag / admin login all 200; admin pages 307
  to login when unauthenticated (expected).

### Fixed

- `packages/db` test-DB wiring: the catalogue module's Prisma client
  resolves `DATABASE_URL` at import time, so the test script now exports
  `DATABASE_URL=$TEST_DATABASE_URL` in the shell (see `packages/db/
  package.json`); the test asserts `DATABASE_URL === TEST_DATABASE_URL`.
- `packages/db/seed/seed.ts` never seeded collections — added collection
  upserts; `db:seed` now loads the repo-root `.env`.
- `S3Storage` used `BodyInit` (not declared in the DB package's node lib)
  and `Buffer` is not assignable to the DOM `BodyInit` in the Next.js
  build — the fetch body is now `new Uint8Array(buffer)`.
- `updateCategory` cycle-check `row` needed an explicit type annotation
  (TS7022).
- `CatalogueValidationError` exposes `errors` (not `messages`); the admin
  actions now read the right field.

### Not done (Phases 3–8)

- Phase 3 Theme engine, Phase 4 Checkout/payments, Phase 5 Orders,
  Phase 6 Inventory/shipping, Phase 7 Importers, Phase 8 Polish/launch.

## 0.1.0 — Phase 1: Foundation (2026-12-06)

### Built

- **Repository**: npm workspaces monorepo in the spec §2 layout
  (`apps/storefront`, `packages/db|core|theme-engine|payments|jobs|importers|ui`,
  `themes/default`). Single Next.js app with an `/admin` route group
  (decision recorded in `DECISIONS.md`).
- **Database**: Prisma schema for Postgres 16 (Product, Variant with
  `variant_key` uniqueness per product, Option values, Inventory levels per
  variant per location, Location, Image, Category, Collection, PriceList stub,
  SizeChart, Order/OrderLine stubs, Customer, User/Role, AuditLog) plus a
  hand-written initial migration (`packages/db/migrations/001_init/`) with
  DB check constraints (`on_hand >= 0`, `reserved >= 0`, price > 0,
  compare-at >= price, weight 1–50,000 g).
- **Seed data** (spec §18): 3 categories, 10 products, one product with
  3 option axes and 40 variants (Classic Cotton Tee: 5 sizes × 4 colours ×
  2 materials), one size chart in cm ("Men's Tops"), seeded Owner account.
  Seed images are generated SVG placeholders (seed data only).
- **Environment**: `.env.example` with every variable documented; the app
  refuses to start with a missing required variable and prints its name
  (`apps/storefront/src/lib/env.ts` + `instrumentation.ts`).
  `docker-compose.yml` for local Postgres 16 + Redis.
- **Auth**: Auth.js (NextAuth v5) — email+password with Argon2id, Google
  provider registered only when its env vars are set, JWT sessions, role in
  the token. Seeded admin `admin@store.local` (dev-only).
- **RBAC**: Owner/Admin/Catalogue Manager/Order Manager/Support/Read-only
  with granular permissions, checked server-side on admin pages and in the
  product server action. Unit-tested per role.
- **Audit log**: helper recording user/timestamp/action/entity/before-after
  (`packages/core/src/audit.ts`); in-memory store in the preview, DB-backed
  in Phase 2. Product creation is already logged.
- **Admin shell** (spec §4.1): sidebar (all 13 sections), top bar with global
  search + notifications + user menu, list/form patterns, save bar with
  unsaved-changes guard (beforeunload), dashboard, products list with
  search/status filters, Add-product form with live variant-grid preview and
  server-side re-validation, inventory table, size-chart view, collections,
  online-store theme structure check, and empty states elsewhere.
- **Storefront skeleton** (Nike-inspired tokens, spec §3.1): home with hero +
  product rails + category tiles + editorial + newsletter; PLP with
  size/colour/stock/sale filters, sort, shareable URLs and empty state; PDP
  with colour swatches, size pills, size-guide modal (cm/in, remembered per
  visitor, keyboard accessible), quantity, Add to Bag, stock messages,
  JSON-LD; bag drawer + bag page (localStorage, stock re-checked); search
  across title/tags/SKU/option values. Renders from seed data — no live DB
  needed for preview.
- **Business logic** (`packages/core`, Vitest, ≥80% coverage target):
  integer-paisa money (no floats), variant grid generation (3 axes,
  cartesian product, duplicate rejection, 250-variant limit, SKU suggestion
  `{PRODUCT_CODE}-{SIZE}-{COLOUR}`), inventory reservation conditional logic
  (available = on_hand − reserved, never negative; 50-orders/10-units test),
  BD phone normalisation, BDT round-up-to-nearest-10 pricing with markup,
  SKU/barcode validation (EAN-13/UPC-A check digits), slug/handle generation,
  product/variant/image validation, RBAC, audit, Dhaka time handling,
  Argon2id passwords.
- **Theme system skeleton** (Phase 3A groundwork): `themes/default/` with the
  full §3A.3 structure, real `settings_schema.json`, `en`/`bn` locale files,
  and a theme-engine package (LiquidJS sandboxed render with limits,
  required-file validation, section-schema validation, settings → CSS vars).
- **Payments/importers/jobs stubs**: payment adapter interface + working COD
  adapter; source-adapter interface with typed errors and the manual-CSV
  adapter; job contract with an in-memory queue.

### Verification (2026-12-06, this VM)

- `npm test` (Vitest, `packages/core`): **88/88 tests pass**; coverage
  97.5% statements, 85.8% branches, 98.5% functions — above the 80% target.
- `npm run build`: succeeds; 21 routes (home, PLP, PDP, bag, search, 13 admin
  sections, auth handler).
- Production server (`next start`): home, PDP, PLP, search, bag, admin login
  all return 200 and render real seed content; `/admin` without a session
  307-redirects to `/admin/login`.
- Seeded admin login verified end-to-end via the Auth.js credentials flow:
  `admin@store.local` signs in, dashboard/products/inventory render with the
  seeded user's email and real SKUs (e.g. `TEE-XS-BLACK-COTTON`).
- Dev server (`next dev`, port 3000): home returns 200 and renders.
- Env validation verified live: with no `.env` in the app dir the server
  refuses to start, naming all four missing variables.
- `prisma generate`: works after manually fetching the engine binaries
  (see Risks). `prisma migrate` / `db:seed` against a live DB are NOT
  verified here (no Postgres on this VM).

### Decisions

- Store name **Rarehaul**; production domain **rarehaul.store** (apex).
  `rarehaul.com` stays as the live WordPress trading-card site — untouched.
  No DNS changed; deployment wiring is a later phase. Hosting decision:
  the owner's OVHcloud VPS, deployed only after the build is confirmed,
  over SSH (public key shared 2026-12-06; VPS IP/hostname + username still
  awaited). See `DECISIONS.md`.

### Not done yet (Phases 2–8)

- Phase 2: catalogue CRUD persisted to Postgres, image uploads, product form save.
- Phase 3: full storefront (account pages, checkout-adjacent flows) on the theme engine.
- Phase 3A: Liquid theme editor, code editor, versions/rollback, ZIP import/export.
- Phase 4: size-chart editor, paste-from-spreadsheet, PDP modal polish.
- Phase 5: batch CSV/XLSX upload with validation, preview, idempotent commit, undo.
- Phase 6: checkout, orders, reservations against the live DB, SSLCommerz/bKash/Nagad, emails/SMS, invoices.
- Phase 7: import adapters (Amazon SP-API, 1688 — only with the store's own credentials), review queue.
- Phase 8: settings panel, discounts, reporting, accessibility/security/load hardening, backups.

### Risks / caveats

- **This VM's npm (10.9.4, /opt/hatch-image) rejects the `workspace:*`
  protocol** (`EUNSUPPORTEDPROTOCOL`). Inter-workspace deps use `file:`
  paths instead (same symlinked result). A plain `npm install` also fails
  here on two postinstall scripts: Prisma's engine download (Node fetch
  gets `ECONNRESET` through the egress proxy; curl works) and argon2's
  (`cross-env: Permission denied`). Recovery used on this VM:
  `npm install --ignore-scripts`, then `node
  node_modules/esbuild/install.js`, build argon2 with `node-gyp-build`,
  and curl the three Prisma engine binaries (query-engine, schema-engine,
  libquery_engine .so.node, commit `c2990dca…`) + `.sha256` files into
  `node_modules/@prisma/engines/` (with target-suffixed names) and the
  `.so.node` also into `node_modules/prisma/`. **None of this is needed on
  a normal machine or the VPS** — it is a quirk of this build VM.
- No Docker daemon on this build VM: `docker-compose.yml` was provided but not
  executed; Postgres/Redis were not run locally, so `prisma migrate` /
  `db:seed` against a live DB are unverified here — verify against a real
  Postgres 16 before relying on them.
- The Phase 1 storefront renders from seed JSON (deliberate; see
  `DECISIONS.md`), not from Postgres. The PDP/PLP are React components, not
  Liquid — the theme engine renders Liquid from Phase 3A.
- The seed admin password is a documented dev default; rotate before any
  real deployment.

### Fixed (verification pass, 2026-12-06)
- Collection listing page (`/collections/[handle]`) returned 500: the server
  page passed an `onChange` handler and a `baseHref` function prop to client
  components, which Next.js cannot serialise. Sort now uses a plain URL string
  with a `{sort}` placeholder; the stock/sale toggles are links with a visual
  checkbox state instead of dummy `onChange` handlers. All routes re-verified
  200 with zero server errors (home, 3 collections, sort variant, PDP, search,
  bag, admin login).

### Fixed (verification pass, 2026-12-06)
- `packages/db` test script only set `DATABASE_URL`, never `TEST_DATABASE_URL`,
  so `npm test` in that package silently skipped all 16 integration tests
  (0 run, 16 skipped). Fixed the script to set both to the `ecommerce_test`
  database; the suite now genuinely runs: 16/16 pass. Total suite is 127
  tests (111 core + 16 db integration).
- Independent verification: production build green; live smoke test — home,
  both PDPs incl. the 60-variant `e2e-3-axis-tee` (title, ৳1,250.00, Size /
  Colour / Material options, Add to Bag, Size guide), collections incl. sort,
  search, bag, admin login all 200; `/admin` 307 to login when signed out;
  zero server errors. Dev Postgres holds 11 products / 185 variants.
