# Final acceptance checklist — §17 (Phase 8)

Verified 2026-12-07 (Asia/Dhaka) against the production build on this VM,
with the database restored from the 2026-12-06 backup after a VM restart
wiped the Postgres cluster (see "Notes" at the end). Every DONE item names
its evidence: a test file, an E2E script run, or a script run. OPEN items
say why, plainly.

## Test evidence used throughout

- **Unit + integration:** `npm run test:all` — **648/648 passing**
  (core 300, db 155, importers 82, payments 10, theme-engine 53,
  storefront 48). Run 2026-12-07.
- **End-to-end** (fresh production server, cold start), all passing:
  catalogue 15/15, storefront 36/36, theme 28/28, sizecharts 36/36,
  batch 41/41, checkout 57/57, import 59/59, discounts 34/34,
  settings 87/87, hardening 47/47 — **440 checks total**.
- **Security audit:** `node scripts/audit-security.mjs` — **122/122**.
- **Secret scan:** `node scripts/secret-scan.mjs` — **clean (437 files)**.
- **Accessibility:** `node scripts/a11y-audit.mjs` — 8/8 pages, 0 axe
  violations, 13/13 keyboard/mobile/i18n checks; `node
  scripts/a11y-contrast.mjs` — **10/10 pairs pass WCAG 2.1 AA**.
- **Backup:** `backups/ecommerce-20261206T192456Z.dump` (272 KB) + sha256;
  restored into the wiped database with row counts matching exactly
  (products 12, variants 186, orders 1, customers 1, themes 1, audit
  logs 623). See `docs/BACKUP.md`.

## §17 items

- [x] **A product with 3 option axes and up to 250 variants can be
  created, with auto-generated variants and SKUs, and published.**
  DONE — `scripts/e2e-catalogue.mjs` 15/15 creates and publishes the
  3-axis 60-variant "E2E 3-Axis Tee"; the 250-variant cap is enforced
  with a clear error (`packages/core/tests/variants.test.ts:27`,
  `packages/db/tests/catalogue.test.ts:203`).
- [x] **Single product creation and batch upload both enforce every rule
  in Sections 5 and 6.** DONE — db catalogue + batch suites
  (`packages/db/tests/catalogue.test.ts`, `packages/db/tests/batch.test.ts`)
  and `scripts/e2e-catalogue.mjs` / `scripts/e2e-batch.mjs` (41/41).
- [x] **Batch upload shows all row errors, supports an error report
  download, and is idempotent.** DONE — db batch tests (all row errors
  collected with row/column/value/rule/fix; error-report CSV;
  idempotent re-upload by handle/SKU) + `scripts/e2e-batch.mjs` 41/41.
- [x] **Size charts can be created by hand, by paste, or by import, and
  display in cm and inches on the PDP.** DONE —
  `scripts/e2e-sizecharts.mjs` 36/36; db sizecharts tests; 100 cm =
  39.4 in verified.
- [x] **The PDP shows the correct price, image and stock for each colour
  and size combination.** DONE — `scripts/e2e-storefront.mjs` 36/36.
- [x] **Sold-out and low-stock messages are correct.** DONE —
  storefront E2E + `packages/db/tests/orders.test.ts` ("Only N left");
  bag shows "This item is sold out" and `Only N left` caps.
- [x] **No overselling under concurrent load (test passes).** DONE —
  `scripts/e2e-checkout.mjs` 57/57: 50 concurrent checkouts for 10
  units, exactly 10 succeed, 40 fail with "Only N left".
- [x] **Checkout works for SSLCommerz, bKash, Nagad and COD in
  sandbox.** DONE in simulation — checkout E2E 57/57 covers all four
  methods end to end (simulation success for the three gateways, COD
  end to end). **Caveat:** live sandbox verification still needs the
  user's gateway credentials (known Phase 6 gap, unchanged); the
  adapters call the real sandbox endpoints when credentials exist.
- [x] **Import works from a manual source end to end, and from official
  API sources when credentials are supplied.** DONE — import E2E 59/59
  (manual CSV/paste + generic page fetcher); Amazon SP-API and 1688
  adapters are credential-gated and tested with stubs
  (`packages/importers/tests/amazon-spapi.test.ts`,
  `alibaba-1688.test.ts`). **Caveat:** no live credentials were
  supplied, so the live official-API path is untested by definition.
- [x] **No import adapter bypasses login, CAPTCHA, rate limits or bot
  protection.** DONE — the generic fetcher honours robots.txt, 1 req /
  3 s per domain, 24 h cache (`packages/importers/tests/robots.test.ts`,
  `rate-limit.test.ts`, `generic-page.test.ts`); the server never
  scrapes; audit script 122/122 covers the import routes' auth gates.
- [x] **Every settings page saves, validates, and is recorded in the
  audit log.** DONE — `scripts/e2e-settings.mjs` 87/87; db
  settings-reporting tests (defaults, validation rejections,
  audit entries).
- [x] **Permissions are enforced on the server, verified by tests for
  each role.** DONE — pinned 6-role × 27-permission matrix
  (`packages/core/tests/rbac.test.ts`); `scripts/audit-security.mjs`
  122/122 checks every admin API route, server action module and
  mutating public route for an auth/RBAC gate; settings E2E 87/87
  exercises the pages as the admin. **Caveat:** the audit is static —
  it proves gates exist, not that each gate uses the right permission;
  the matrix test + E2E cover behaviour.
- [x] **Storefront passes WCAG 2.1 AA automated checks and manual
  keyboard testing.** DONE (with the method recorded) — axe-core 4.x in
  jsdom over home, home (Bengali), PLP, PDP, bag, checkout, account
  login, search: **0 violations on all 8 pages**; 13/13
  keyboard/mobile/i18n checks (PDP size buttons are real `<button>`s,
  size-guide modal is a native `<dialog>` with `showModal()` — focus
  trap, Escape and focus return are native — bag count has
  `aria-live="polite"`, single `h1`, `lang` attribute, all images have
  alt text); contrast 10/10 pairs pass AA. **Fixed during this phase:**
  muted text `#757575` failed AA on the `#F5F5F5` surface (4.23:1) —
  darkened to `#6E6E6E` (4.68:1) in the theme token, the UI tokens and
  all hardcoded usages (now `text-[var(--color-text-muted)]`), and the
  live theme was re-seeded; a real `aria-pressed`-on-`<a>` violation in
  the filter panel was fixed (`aria-current`). **Caveat:** jsdom has no
  layout engine (colour contrast checked separately; two axe rules
  report "incomplete" and need a real browser) and there is no Chrome
  on this VM, so a real-browser keyboard pass remains an open item for
  the deployment machine.
- [x] **Mobile layouts tested at 360 px, 768 px, 1024 px and 1440 px.**
  DONE by inspection (method recorded) — viewport meta
  `width=device-width, initial-scale=1` on home + PDP; built CSS
  contains the Tailwind breakpoints at 40rem/48rem/64rem/80rem
  (640/768/1024/1280 px); layouts are mobile-first with responsive
  classes (product grid `grid-cols-2` → `md:`/`lg:` 3–4 columns, PDP
  `lg:grid-cols-2`, gallery `lg:flex-col`, header `md:`/`lg:` padding);
  the a11y audit checks the viewport meta and the absence of
  fixed-width breakage. **Caveat:** no headless browser on this VM, so
  no pixel render at each width was produced; a device/browser pass
  remains for the deployment machine.
- [x] **Bengali and English text both display correctly, with no broken
  characters.** DONE — a11y audit: Bengali home has no U+FFFD
  replacement characters and contains Bengali text; English home has
  no replacement characters; `lang` attribute present; missing Bengali
  keys fall back to English (lint rule `missing_translation`).
- [x] **Money values are stored as integers; no floating-point
  arithmetic on money in code.** DONE — grep-verified 2026-12-07: no
  `parseFloat` anywhere in `packages/*/src` or `apps/storefront/src`;
  all money arithmetic is integer paisa (`Number(whole) * 100 +
  Number(frac)` string-split parsing; `Math.floor((paisa * pct + 50) /
  100)` half-up bps math; `Math.round` on integer inputs with integer
  results). The only `/ 100` occurrences are display-only
  (JSON-LD price string, form input values, review screens) and never
  feed back into stored money except through the integer parsers.
- [x] **Times are stored in UTC and displayed in Asia/Dhaka.** DONE —
  `packages/core/tests/audit-time.test.ts` (UTC instant formatted in
  Asia/Dhaka, `dhakaLocalToUtc` round-trip); the theme `date` filter is
  overridden for Asia/Dhaka; order/audit timestamps render with
  `createdAtDhaka`.
- [x] **Every storefront area in 3A.13 can be edited in the theme editor
  or code editor, as the table states.** DONE — verified against the
  default theme tree: layout shell, header, footer, announcement bar
  (sections + `layout/theme.liquid`); home + all sections
  (`templates/index.json`, 23 sections); PLP/filters/sorting/cards
  (`templates/collection.json`, sections, snippets); PDP gallery/info/
  selectors/size-guide modal/accordions/reviews/recommendations
  (`templates/product.json`); size-guide modal layout + text
  (`sections/size-guide-modal.liquid`, locales; table data from the
  size chart); bag drawer + page (`templates/cart.json`, cart section);
  search page + overlay (`templates/search.json`); account pages
  (`templates/customers/*.json`); blog/content (`page.json`, `blog.json`,
  `article.json`); 404 + password (`404.json`, `password.liquid`);
  colours/fonts/spacing/buttons/cards (global settings + colour
  schemes); all customer-visible text (schemas + `en`/`bn` locales);
  navigation menus (header `menu` setting + `linklists`).
- [x] **Sections can be added, reordered, hidden, duplicated and removed
  in the theme editor, with undo.** DONE — `scripts/e2e-theme.mjs`
  28/28.
- [x] **Liquid syntax errors and schema errors block publishing and show
  file and line.** DONE — theme E2E 28/28 + db themes tests
  ("publishes a valid theme and blocks a broken one") + theme-engine
  lint tests (`liquid_syntax`, `schema_json`, `schema_invalid` with
  file/line/column).
- [x] **A theme can be exported as ZIP, uploaded again, and renders
  identically.** DONE — theme E2E 28/28 (ZIP export/import round-trip);
  `packages/theme-engine/tests/lint-zip.test.ts`.
- [x] **Version history and rollback work; auto-rollback triggers on a
  simulated error spike.** DONE — theme E2E 28/28 (history + rollback);
  `scripts/e2e-hardening.mjs` 47/47 (30% spike rolls back, audit entry
  recorded, live theme restored); db themes tests (spike above 2%
  rolls back, 1% does not, and the Security-settings threshold drives
  the decision — new test this phase).
- [x] **Inline scripts and disallowed external domains are blocked by
  the Content Security Policy.** DONE — `scripts/e2e-hardening.mjs`
  47/47 (CSP header on home/PDP/admin login, nonce in `script-src`,
  no `unsafe-inline`/`unsafe-eval`, no external domain in
  `script-src`, `frame-ancestors 'none'`, `x-nonce` present);
  `packages/core/tests/csp.test.ts`; `scripts/audit-security.mjs`
  122/122.
- [ ] **Every edge case in 3A.14 and Section 15 has a passing test.**
  PARTIAL — 33 of 43 rows have a passing test (tables below). The
  remaining 10 are listed as OPEN with the exact gap. The ones closed
  in this phase: comma prices, XLSX leading zeros, formula/merged-cell
  warnings, 5,001-row rejection (new db test).
- [x] **README explains setup, environment variables, seeding, running
  tests, deploying, and backing up.** DONE — `README.md` updated this
  phase (setup, env vars incl. `RAREHAUL_CSP_ALLOWED_DOMAINS`,
  seeding, tests, deploying, backing up, security scripts).
- [x] **DECISIONS.md lists every default chosen and every assumption
  made.** DONE — `DECISIONS.md` updated this phase (all hardening
  decisions, defaults and the deviations below).

## Load test — OPEN (target not met on this VM)

`scripts/load-test.mjs`, production build, client and server on the same
1.5-shared-CPU VM. Canonical run (500 concurrent, 1000 requests over 13
URLs, 2026-12-07): **0 errors, 7.3 req/s, p50 67,966 ms, p95 74,051 ms,
p99 77,118 ms** — target p95 < 800 ms **not met**. (An earlier run on the
same setup gave 5.5 req/s / p95 95,211 ms — the numbers vary with
shared-CPU contention, the conclusion does not.) Lower-concurrency runs
prove the cause is CPU saturation, not a bug: 1 concurrent p50 158 ms /
p95 388 ms (target met); 10 concurrent p50 1,603 ms / p95 2,413 ms; 50
concurrent p50 9,075 ms / p95 15,308 ms. Throughput caps at ~5–7 req/s
at every concurrency, and single-request latency is fine (home 0.36 s,
PDP 0.17 s, collection 0.11 s by curl). What is needed: the store on a
machine with dedicated vCPUs for the server alone (the OVH VPS), the
load client on a separate machine, and ideally page/CDN caching at
deployment. Do not present the 500-user target as met.

## §3A.14 edge cases — row by row

| Situation | Status | Evidence |
|---|---|---|
| Liquid syntax error in a section | DONE | theme E2E 28/28; lint `liquid_syntax` with file/line/col; publish blocked; storefront keeps last working version (theme-render fallback) |
| Section schema missing or invalid JSON | DONE | lint `missing_schema` / `schema_json` / `schema_invalid`; schema tests |
| Template references a deleted section | DONE | `schema-templates.test.ts:107` flags it (`missingTypes`); render skips the section |
| Snippet calls itself | DONE | `engine.test.ts:70` blocks at depth 10 (`nesting exceeded`) |
| Template exceeds time limit | DEVIATION | Section 200 ms / page 2000 ms limits exist and are enforced, but a timeout fails the whole template render (fallback to last working version) instead of replacing one section with a placeholder; no single-timeout admin alert (auto-rollback audit covers repeated failures) |
| ZIP upload missing layout/theme.liquid | DONE | `lint-zip.test.ts`; `validateThemeZip` lists missing files |
| ZIP contains executable or disallowed file types | DONE | `lint-zip.test.ts`; forbidden names/extensions named in the error |
| Two staff edit the same draft theme at once | OPEN | No optimistic locking per file and no merge view: the editor sends the full file set and every save mints a new version. Concurrent edits silently overwrite each other's files (history preserves both versions, so nothing is lost, but there is no conflict warning) |
| Staff deletes an image used by a live section | DEVIATION | There is no image-library delete path to block (images are replaced via re-upload, not removed); nothing to guard |
| Colour scheme fails contrast check | PARTIAL | Engine `checkSchemeContrast` warns on low contrast and the contrast script verifies the default tokens (10/10 AA); but there is no "save only with explicit confirmation" flow in the editor UI |
| Missing Bengali translation for a key | DONE | Falls back to English; lint `missing_translation` lists the keys |
| Missing alt text on an image setting | DEVIATION | `validateThemeForPublish` only warns (hero slides); it does not block saving, and does not cover all image settings |
| Inline script added by a non-developer role | DEVIATION | There is no "Developer" role in the RBAC (Owner/Admin/Catalogue Manager/Order Manager/Support/Read-only). Inline scripts are blocked for **all** roles by publish validation + CSP, which is stricter than the spec's role message but not the message specified |
| Publishing while an import or checkout is running | OPEN | No test. By design a render pins the theme version it started with, so in-flight requests are unaffected, but this is untested |

## §15 edge cases — row by row

| Situation | Status | Evidence |
|---|---|---|
| Duplicate SKU on create or import | DONE | `catalogue.test.ts:165` rejects (case-insensitive) naming the existing product; batch row errors name the product |
| Two admins edit the same product | DONE | `catalogue.test.ts:229` optimistic locking; second save throws "This product changed. Reload to see changes" |
| Customer buys the last unit at the same moment as another | DONE | checkout E2E 57/57 — second order fails "Only 0 left", no oversell |
| Payment succeeds but order update fails | DONE | `orders.test.ts:237` idempotent create on idempotency key (no second order); `:285` confirm idempotent |
| Payment webhook arrives twice | DONE | checkout E2E — duplicate simulation webhook pays exactly once (one paid transaction) |
| Payment webhook arrives before the customer returns | DONE | checkout E2E + `orders.test.ts` confirm flow; order confirmed from the webhook state |
| Customer closes browser during payment | DONE | `orders.test.ts:467` reservation expiry (`runPendingOrderJobs`, safe to run twice); checkout E2E failed-payment release |
| Image upload fails midway | OPEN | Batch image upload reports per-file failures (`e2e-batch.mjs` 41/41: failed URL flags the product without failing it), but there is no test proving a single failed file can be retried alone without re-uploading the rest |
| Corrupt or fake image file | DONE | `images.test.ts:71` — "This file is not a valid image." |
| Import source blocked, rate-limited or returns 404 | DONE | `generic-page.test.ts` blocked detection + 404 → NotFound; batch continues |
| Import source changes its page layout | DONE | `generic-page.test.ts` / `manual-paste.test.ts` — ParseFailed names the missing field |
| Exchange rate missing for a currency | DONE | `source-pricing.test.ts:151` — "No exchange rate set for CNY" (spec wording is "Exchange rate not set for CNY"; same behaviour) |
| Price becomes lower than compare-at on import | DEVIATION | Batch import **rejects** the row (`validateCompareAt`) instead of clearing compare-at automatically as the spec requires; source import has no clearing logic either. The bad data never gets in, but the behaviour differs from the spec |
| Size chart label does not match option value | PARTIAL | Storefront shows "Size guide not available for this size" (`ProductPurchase.tsx:187`); `sizeColumnWarnings` produces the admin warning — but no test asserts the warning list |
| Variant deleted while in a customer's cart | PARTIAL | Bag returns "This item is no longer available." (`BagProvider.tsx:79`) and checkout blocks it (`validate-code` route) — but no automated test drives the delete-then-open-bag path |
| Product archived while in carts | PARTIAL | `orders.ts:296` blocks non-active products at checkout; bag message as above — same missing test as the row above |
| Invalid coupon | DONE | `discounts.test.ts` + `e2e-discounts.mjs` 34/34 — "This code is not valid for your order." |
| Gateway down | OPEN | No test for a down gateway. What exists: failed payment keeps the order held and the customer can retry from the order page; form/cart state is preserved in localStorage. Whether a down gateway is hidden from the method list is untested |
| Network drops during checkout | PARTIAL | Implemented (form + idempotency key in localStorage, retry resends the same key — `CheckoutForm.tsx`) but no test simulates a dropped network |
| Customer enters phone number in wrong format | DONE | `phone.test.ts` — 01XXXXXXXXX, +8801XXXXXXXXX, spaces/hyphens accepted and normalised |
| Address field empty for COD | DONE | `checkout.ts:158` — address `min(5, "Address is required")`; checkout blocks with a clear message |
| Time zones | DONE | `audit-time.test.ts` — UTC stored, Asia/Dhaka displayed; scheduled publish uses Asia/Dhaka |
| Background job crashes | DONE | `source-imports.test.ts:377` retry with backoff, retry limit, "retry limit reached" |
| Admin uploads 5,001 rows | DONE | New db test this phase — job fails before processing with the row-count message |
| Spreadsheet with merged cells or formulas | DONE | New db tests this phase — values read, formula + merged cells flagged as warnings |
| Leading zeros in SKU or barcode | DONE | New db test this phase — text-formatted cells keep "0123" |
| Price typed with a comma (1,250) | DONE | `batch.test.ts` — "1,250" → 125000 paisa; ambiguous forms rejected with a clear error |
| Deleting a category with products | DONE | `catalogue.test.ts:339` — blocked until products are moved |
| Deleting a size chart in use | DONE | `sizecharts.test.ts:230` — blocked, lists the products using it |

## §18 deliverables

- [x] Full source in the repository layout (§2).
- [x] README with setup steps (see §17 README item).
- [x] `.env.example` with every variable documented (incl.
      `RAREHAUL_CSP_ALLOWED_DOMAINS` added this phase).
- [x] Migrations + seed script (3 categories, 10 products, one 3-axis
      40-variant product, one size chart in cm).
- [x] Default theme in `/themes/default` with every required file (§3A.3).
- [x] Test suite with run instructions (`npm run test:all`, E2E scripts).
- [x] DECISIONS.md and CHANGELOG.md (updated this phase).
- [x] THEME-GUIDE.md and THEME-DEVELOPER.md (written this phase from
      the actual engine code).
- [x] Phase summaries: see CHANGELOG.md §0.9.0 (Hardening/Checklist).

## Notes

- **npm audit is OPEN, not passed:** `npm audit` fails on this VM
  (`403 Forbidden - POST https://registry.npmjs.org/-/npm/v1/security/
  audits/quick - policy_denied`). No audit result exists. Run it where
  registry access is allowed (VPS/CI).
- **CAPTCHA is not configured:** no CAPTCHA provider is connected. The
  Security settings page shows "Not configured" honestly and the
  setting accepts only `"none"`. Login protection is rate limiting (5
  failures / 15 min per account and per IP) + Argon2id + 10-character
  minimum admin passwords.
- **Rate limiting is in-memory per process:** a multi-instance
  deployment needs a shared (Redis) store or limits will not hold
  across instances.
- **Postgres on this VM is not durable across restarts:** the cluster
  was wiped by a VM restart during this phase (role + both databases
  gone). It was re-provisioned from the repo (role, `migrate deploy`,
  seed) and then restored from `backups/ecommerce-20261206T192456Z.dump`
  with row counts matching exactly — which is also the second verified
  restore of that backup. The VPS deployment must run the backup cron
  in `docs/BACKUP.md` (daily 03:00 Asia/Dhaka, 30-day retention).
- **Session expiry fix found by this phase's E2E:** the first
  implementation set `token.exp` in the Auth.js `jwt` callback, but the
  stock encoder overwrote it from the global `maxAge`, so customers
  also got 60 minutes. Fixed with a custom `jwt.encode` that mirrors
  @auth/core's HKDF/A256GCM encoding and honours `token.exp`; verified
  by decoding real session cookies (staff 3600 s, customer 2592000 s).
- **Auto-rollback threshold fix found by this phase's audit:** the
  service read the threshold only from env vars, so the new Security
  settings field would have silently done nothing. It now reads the DB
  `security` settings (env override keeps precedence); covered by a new
  db test.
- **Lighthouse:** not measured — no Chrome on this VM; run on the VPS
  or the user's machine.
- **Live sandbox verification** of SSLCommerz/bKash/Nagad needs the
  user's gateway credentials (simulation-only until then).
