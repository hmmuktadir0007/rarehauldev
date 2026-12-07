# CHANGELOG.md

## 0.10.0 — Phase 9: MCP server (2026-12-07)

> Phase 9 complete and verified: 676 tests passing (648 + 28 new);
> build + lint green; scripted E2E `scripts/e2e-mcp.mjs` **30/30**
> against a freshly started production server using a REAL MCP client
> (official SDK, Streamable HTTP). Regression: all 10 earlier E2E
> suites green on the same server (catalogue 15/15, storefront 36/36,
> theme 28/28, sizecharts 36/36, batch 41/41, checkout 57/57, import
> 59/59, discounts 34/34, settings 87/87, hardening 47/47); zero
> genuine server errors. The full §17 checklist (25 of 26 DONE, one
> PARTIAL) is unchanged by this phase. Nothing is deployed.

### MCP server (§16 Phase 9)

- **Transport** — official MCP TypeScript SDK 1.32.2,
  `WebStandardStreamableHTTPServerTransport` (stateful sessions,
  `Mcp-Session-Id`, protocol 2025-11-25) at `POST /mcp` (GET opens the
  SSE stream, DELETE terminates the session). One McpServer per
  session, sessions kept in a module-level map capped at 1,000
  (oldest dropped). Origin header validated (spec DNS-rebinding
  rule: a present Origin must be same-origin or localhost;
  non-browser clients send none).
- **Auth — scoped tokens, never a master key** — migration
  `20261207020000_phase9_mcp` (additive, applied to both `ecommerce`
  and `ecommerce_test`): new `McpToken` (name, owner, SHA-256 hash
  only — the raw `rh_mcp_…` token is shown once at creation and never
  stored or shown again, scopes as text[], expiry, last-used,
  revoked-at). Tokens are created/revoked in Settings → MCP server
  (Owner/Admin only, audit-logged); scopes are capped by the owner's
  effective role permissions; expiry choices 30/90/180/365 days
  (default 90). A revoked or expired token is refused with 401.
- **Tools (8)** — read: `search_products`, `get_product` (variants +
  stock), `check_stock`, `list_orders`, `get_order`, `store_stats`
  (live DB: dashboard stats + top products, last 30 days); write:
  `draft_product` (Draft only — never publishes), `adjust_stock`
  (non-zero delta + reason, via the catalogue service so the audit
  trail and stock rules are the same as the admin UI). Every call is
  gated by the token's scopes and written to the audit log
  (action `mcp.call`, tool + audit-safe argument summary + result),
  including denied calls. Money is integer paisa with a formatted BDT
  string alongside; times are ISO UTC.
- **Safety** — per-token rate limit 60 calls/minute (429 with
  Retry-After), request bodies capped at 1 MB (413), sessions bound
  to the token that created them (401 on mismatch), no tool exposes
  secrets (no credentials, hashes, raw tokens or internal paths).
- **Admin UI** — Settings → MCP server: connection instructions with
  the live endpoint URL and a client config example, create-token
  form (staff member, scopes, expiry), token table (status, last
  used, revoke), and recent MCP calls from the audit log.
- **Verification fixes (found while building)** — (1) `toCoreRole` /
  `toPrismaRole` mishandled the Read-only role (`"Read_only"` mapped
  to `"Read only"`, a role with no permissions, so Read-only staff
  resolved to zero effective permissions; `toPrismaRole` could never
  produce the Prisma enum for it either). Both mappers now handle it
  explicitly; the db tests cover Read-only scope caps. (2) The MCP
  client component imported `@ecommerce/core/mcp` (Node crypto) into
  the browser bundle — scope constants now live in the browser-safe
  `mcp-scopes.ts` module.
- **Tests** — core 11 new (token format/hashing, scope→permission
  map, scope caps, rate limiter, argument redaction), db 9 new
  (create/verify/revoke/expiry/last-used, scope caps per role,
  audit entries), storefront 8 new (protocol-level, in-memory
  transport pair: tool listing, read-tool purity — no domain writes
  — scope denials, draft-only creation, stock adjust + audit).
  E2E `scripts/e2e-mcp.mjs` 30/30: unauthenticated/garbage 401s,
  token creation, real client connect + all read tools against seed
  data, audit-log proof on the MCP page, read-only write refusals
  with no side effects, session binding, revoked-token 401, draft
  creation (invisible on the storefront), stock +3, rate-limit 429,
  session termination 404, GET without session 404. Cleanup verified
  (0 tokens, 0 mcp audit rows, 12 products left in the DB).
- **Known limits** — sessions live only in the serving process (a
  restart drops them; clients re-initialize, per spec); rate limiting
  is in-memory per process (multi-instance needs a shared store, as
  with the login limiter); no token usage analytics beyond the audit
  log; the 2026-07-28 MCP revision removes protocol sessions, but the
  SDK and current clients still speak the session-based 2025-11-25
  transport — revisit when the SDK moves.

## 0.9.0 — Phase 8: Polish/launch (2026-12-06 → 2026-12-07)

> Phase 8 complete and verified by the coordinator: 648 tests passing;
> all 10 E2E suites green on freshly started production servers (440
> checks); CHECKLIST.md records 25 of 26 §17 items DONE with evidence
> and one item PARTIAL (33 of 43 edge-case rows have a passing test;
> the 10 open rows are named there). Honest open items: load-test p95
> target not met on this 1.5-CPU VM (74 s at 500 concurrent; needs VPS
> cores + a separate load client), npm audit blocked by VM registry
> policy, real-browser keyboard/mobile pass and Lighthouse still need a
> machine with a working browser. Nothing is deployed.

### Discounts (§11)

- **Schema (§11.1)** — migration
  `20261207000000_phase8_discounts` (additive, applied to both
  `ecommerce` and `ecommerce_test`): new `Discount` (code +
  `codeNormalized` unique, name, description, type
  percentage|fixed|free_shipping|buy_x_get_y, `valueBps` /
  `valuePaisa` / `buyQty`+`getQty`, scope order|products|collections|
  variants with `productIds`/`collectionIds`/`variantIds`, `minSubtotalPaisa`,
  `minQuantity`, `customerGroup` default `"all"`, `firstOrderOnly`,
  `usageLimitTotal`, `usageLimitPerCustomer`, `startsAt`/`endsAt`,
  `isAutomatic`, `isActive`, `createdById`) and `DiscountUsage`
  (discountId, orderId, customerId, customerEmail, amountPaisa;
  unique on discountId + orderId). `Order` gained `discountCode`
  (the code as entered, uppercased) and `discountId` (FK, SetNull).
- **Engine (`packages/core/src/discounts.ts`, §11.2)** — pure
  integer-paisa functions: `validateDiscountCode` (4–30 chars,
  letters and digits only, uppercased),
  `validateDiscount` (inactive / not started / expired / min
  subtotal / min quantity / first-order-only / customer group /
  usage limits / no eligible lines / zero amount — internal
  reasons only), `computeDiscountAmount`,
  `applyDiscounts`, `eligibleLines`, `orderSubtotal`. Percentage
  uses integer half-up rounding, capped at the eligible subtotal;
  fixed capped at the eligible subtotal; free shipping zeroes
  shipping only; buy-X-get-Y frees the cheapest qualifying items
  (see DECISIONS.md). Per-line allocation is proportional by line
  value (percentage/fixed) or cheapest-first (buy-X-get-Y) with an
  exact integer sum. Stacking: each discount is computed
  independently against pre-discount prices, then combined and
  clamped at the order subtotal — never negative. The invalid-code
  message is exactly `"This code is not valid for your order."`
  (§15), with no hints, at preview and at order time.
  `validateCouponFormat` in `storefront.ts` widened 4–20 → 4–30
  chars per §11; `dhakaToLocalInput` added to `time.ts` (UTC →
  `YYYY-MM-DDTHH:mm` in Asia/Dhaka).
- **Stacking setting (§11.2)** — new `"discounts"` settings key:
  `maxCodesPerOrder` (1–5, default 1). Default behaviour: one code
  per order plus automatic discounts.
- **Service (`packages/db/src/discounts.ts`)** — zod-validated
  CRUD (`createDiscount`, `updateDiscount`, `listDiscounts` with
  usage/order counts, `getDiscount`, `findDiscountByCode`,
  `setDiscountActive`, `deleteDiscount`, `listDiscountUsage`) and
  `evaluateDiscountsForOrder` (server-side, never trusts the
  client: normalises the code, loads the code discount + active
  automatic discounts, resolves collection membership incl.
  automated rules, checks first-order by customerId/email and
  usage counts). `deleteDiscount` is blocked while any usage
  exists (the message names the count and says to disable
  instead); never-used discounts delete cleanly.
  `recordDiscountUsage` re-checks total/per-customer limits and
  first-order-only under a `SELECT … FOR UPDATE` row lock inside
  the order transaction, so a usage limit cannot be exceeded under
  concurrency — a limit hit by a concurrent checkout fails the
  whole order with the exact invalid-code message.
- **Checkout wiring (§11.4, §10)** — `checkoutInputSchema` and
  `CheckoutInput` accept an optional `discountCode`; `createOrder`
  re-validates the code server-side at order creation, applies
  free shipping, stores `discountCode`/`discountId` (code discount
  if one was used, else the largest automatic discount) and
  per-line `discountPaisa`, and records a `DiscountUsage` row for
  every applied discount inside the same transaction. The CSV
  export gained `discount_paisa` + `discount_code` columns; the
  PDF invoice totals block shows `Discount (CODE)` when a code is
  present; the admin order detail page shows the code. New preview
  endpoint `POST /api/checkout/validate-code` returns
  `{ok, code, discountPaisa, freeShipping, applied[]}` (invalid
  code → HTTP 200 with `{ok:false, message}` — a validation
  result, not an error); nothing is recorded until order creation.
- **Admin UI (§11.3)** — the Phase 8 placeholder page is replaced:
  discounts list (status, type, usage, Dhaka dates, empty state),
  create/edit form with every §11 field (type-specific inputs,
  scope pickers for products/collections/variants, conditions,
  usage limits, Dhaka date range, automatic + active toggles),
  enable/disable inline, delete with a confirmation dialog that
  repeats the discount name and explains the blocked-when-used
  rule, usage view (order number, customer, amount, Dhaka date,
  total discounted). Server actions + API routes
  (`/api/admin/discounts`, `/api/admin/discounts/[id]`,
  `/api/admin/discounts/[id]/usage`) gated on
  `discounts.manage`, with audit-log entries, validation, error,
  empty and loading states.
- **Storefront (§11.4)** — coupon input on the checkout page and
  the bag page, both server-validated via the preview endpoint
  (the bag previously validated format only); the applied code is
  remembered in localStorage (`rarehaul-discount-code`), shown as
  its own line in the live totals with the free-shipping line
  zeroed, automatic discounts noted without a code, and the code
  cleared if the server rejects it at order time. The
  free-delivery threshold uses the pre-discount subtotal.
- **Sale display (§11)** — verified, no new code: the sale badge
  already renders when `compareAt > price` (`ProductCard.tsx` and
  the default theme's `product-card.liquid`), and the automated
  "Sale" collection (`col-sale`, rule `compare_at_present`) already
  exists in the seed with compare-at products (Classic Cotton Tee,
  Oxford Shirt, Floral Summer Dress, Kids Party Frock); covered
  by the discounts E2E.
- **Tests** — 607 total (was 549): core 275 (+28 discounts),
  db 139 (+21 discounts, incl. the usage-limit concurrency test:
  10 simultaneous checkouts with limit 1 → exactly 1 succeeds,
  9 fail with the exact message, 1 usage row), storefront 48 (+9
  discounts). Importers 82, payments 10, theme-engine 53
  unchanged. Production build passes; `npm run lint` + core/db
  typechecks clean.
- **Scripted E2E (`scripts/e2e-discounts.mjs`, 34/34)** — against a
  freshly started production server: admin API create (201) +
  case-insensitive duplicate rejected (422); code + automatic
  discount preview and stack (10% + 5% of ৳2,000 = ৳300);
  checkout with the code (total ৳1,700, code + per-line discounts
  stored); automatic-only checkout; usage limits total (1) and
  per-customer (1) enforced with the exact message; first-order-only
  enforced on the second order; expired and unknown codes rejected
  with the exact message; a fixed discount larger than the order
  clamped at total ৳0 with a free-shipping automatic discount;
  free-shipping code zeroes shipping; buy 2 get 1 frees one
  ৳1,000 unit; usage view lists the order; delete blocked for a
  used discount (422) and works for an unused one; disable works
  and the disabled code is rejected; the invoice PDF contains the
  code; `/collections/sale` lists a compare-at product with the
  badge; admin discounts page renders. Regression E2E on the same
  server: checkout 57/57, catalogue 15/15, storefront 36/36, theme
  28/28, sizecharts 36/36, batch 40/41 + 7/7 serve checks after
  restart (the 1 is the known pre-restart local-disk serving
  limitation), import 59/59. The E2E purges everything it creates
  (orders, customers, products, discounts) and restores the COD
  gateway setting.

### Settings panel (§13)

- **Schema (§13)** — migration
  `20261207010000_phase8_settings_reporting` (additive, applied to
  both `ecommerce` and `ecommerce_test`): new `CustomerGroup`
  (name unique, description, isActive) + `Customer.groupId` (FK,
  SetNull) + `Customer.storeCreditBalancePaisa`; `StoreCreditLedger`
  (customerId, kind `issue|use|refund`, amountPaisa always
  positive, balanceAfterPaisa, orderId, returnId, note, createdById;
  index on customerId+createdAt); `LegalPage` (key PK
  privacy|terms|refund|shipping, title, bodyHtml, version,
  updatedBy) + `LegalPageVersion` (unique pageKey+version);
  `Redirect` (fromPath unique, toPath, isActive); `CustomRole`
  (name unique, permissions Json string[], isActive) +
  `User.customRoleId` (FK, SetNull). Back-relations on
  `Order.creditLedger` and `ReturnRequest.creditLedger`.
- **Service (`packages/db/src/settings.ts`, extended)** — typed
  getters + merge-updaters (validated, audit-logged) for the new
  sections: `store_details` (logoUrl, faviconUrl, socialLinks,
  timezone default `Asia/Dhaka`, defaultLanguage `en|bn`;
  contact email is now format-validated, blank allowed),
  `currency` (baseCurrency BDT, displayFormat symbol|code|tk,
  decimalPlaces 0|2, numberFormat en-IN|en-US, dateFormat),
  `catalogue` (defaultVariantLimit 1–1000, maxImagesPerProduct,
  maxImageSizeMb, allowedFormats, defaultProductStatus,
  skuFormat, importOnExisting update|skip|fail), `size_charts`
  (defaultUnit, defaultHowToMeasure, showFitGuide,
  contactChannel), `seo` (defaultMetaTitle/Description, Search
  Console verification, analyticsId, trackingPixels), `privacy`
  (cookieBannerText, cookieCategories, dataRetentionDays),
  `staff` (enforce2faOwnerAdmin), `backups` (schedule text,
  retentionDays), `domains` (primaryDomain `rarehaul.store`,
  httpsEnforced). Locations CRUD with guards (cannot deactivate
  the default location or the last active one; the default
  "Main Warehouse" is seeded on first read). New merge-updaters
  for the Phase 6 keys (`updateCheckoutSettings`,
  `updateTaxSettings`, `updateNotificationSettings`) so the
  settings API can save them with the same validation + audit.
  New services: `reporting.ts` (`getSalesReport`,
  `salesReportCsv`, `getDashboardStats`), `store-credit.ts`
  (issue/use/refund + ledger, balance moved only by conditional
  updates so "use" can never exceed the balance, even under
  concurrency), `customer-groups.ts` (groups CRUD + assign +
  `listAdminCustomers`/`getAdminCustomerDetail`),
  `legal.ts` (legal pages + versions + redirects),
  `staff.ts` (invite, deactivate, custom roles, effective
  permissions), `customer-data.ts` (export + anonymise-in-place
  delete), `skucodes.ts` (`listMissingSkus`/`countMissingSkus`/
  `generateMissingSkus`). `receiveReturn` now writes store credit
  to the ledger when `storeCreditPaisa > 0` on an order with a
  customer (guest orders cannot receive credit). Subpath exports
  added to `packages/db/package.json` for the new modules.
- **Admin UI (§13)** — `/admin/settings` with a left sub-menu and
  18 sections, each its own page, all actually saving (validated,
  confirmation message, audit-log entry): Store details, Currency
  & formats, Locations, Shipping & delivery, Taxes, Payments
  (Owner-only `settings.payments`), Checkout, Notifications,
  Staff & permissions, Products & catalogue, Size charts, Import
  sources, Online Store (links to Themes / Notification templates /
  Content only — no theme changes from settings), Legal pages
  (rich text + version history, restore writes a NEW version),
  SEO & analytics, Domains (primary domain + 301 redirects table
  + HTTPS enforcement), Data & privacy (export/delete explainer),
  Backups & audit (schedule display + audit-log link + pg_dump
  procedure note). Generic `SettingsSectionForm` client component
  (text/email/url/number/textarea/checkbox/select/lines/
  multicheck/moneyBdt, saving/success/error states). Staff page
  is honest about 2FA: `User.twoFactorEnabled` exists but no
  authenticator/TOTP flow is built, so the setting records the
  policy only and login does NOT block on it — enforcing it
  without an authenticator would lock staff out. Staff invites
  use a temporary password (min 10 chars, Argon2id) shared out of
  band; no invite email is sent. Custom roles: effective
  permissions = built-in role permissions PLUS the active custom
  role's, enforced server-side in `actor()` and the API gates.
  New admin API routes: `settings/[key]` (GET/PATCH incl.
  checkout/tax/notifications/discounts merge),
  `settings/payments/[gateway]` (PATCH),
  `settings/shipping/rates/[id]` (PATCH), locations, legal,
  redirects, customer-groups, customers `[id]/group|credit|export`,
  reports `sales` + `sales.csv`, `products/generate-skus`.
  `GET /api/redirects/lookup` (public) backs the Edge middleware
  (`apps/storefront/src/middleware.ts`): active redirects 301,
  production-only HTTPS enforcement, lookup failure never blocks
  the request.
- **Customer groups (§13, needed by discounts)** — minimal
  management: create/rename/deactivate groups on the admin
  customers page, assign a customer to a group from the customer
  detail page (assignment requires an active group). The discount
  `customerGroup` condition is now usable.
- **Customers admin** — the Phase 1 placeholder is replaced: real
  list (search, group filter, pagination, order counts, lifetime
  spend) and a customer detail page (group assignment, store-credit
  balance + full ledger, orders, data export, delete-data action
  with confirmation). Data deletion anonymises the customer row
  in place (email becomes `deleted-<id>@deleted.invalid`, name/
  phone/addresses cleared, group removed, credit forfeited with a
  ledger entry); orders are KEPT as financial records but unlinked
  (`customerId: null`).

### Reporting + dashboard (§10)

- **Sales reports** — `getSalesReport({from, to})` from real
  orders in Postgres (Asia/Dhaka calendar dates → UTC bounds):
  revenue, orders, average order value, top 10 products by
  revenue, sales by channel, by payment method, and by day.
  Revenue counts orders that were not cancelled; refunded amounts
  are NOT subtracted — a refunded order still shows its original
  total (see DECISIONS.md). CSV export
  (`salesReportCsv`) with summary + daily + top products +
  channel + payment method sections. Admin Analytics page
  rewired to it (`?from&to` Dhaka date inputs, CSV download link);
  admin dashboard rewired to `getDashboardStats()` (orders,
  revenue, active products, total variants, low-stock, sold-out,
  customers, recent orders/products). The stale "arrives in
  Phase 6" text is removed.

### Carried fixes (Phase 8-owned)

- **Local-disk image serving (Phase 5 finding)** — new
  disk-streaming route handler `GET /uploads/[...path]`
  (`apps/storefront/src/app/uploads/[...path]/route.ts`): serves
  files from the local-disk backend with an image-extension
  allow-list + MIME map, path-traversal guard (resolved path must
  stay under the uploads dir), 404 otherwise, `Cache-Control:
  public, max-age=86400`. On S3/R2 the existing path stays.
  Uploaded files now serve 200 without a server restart — the
  batch E2E went from 40/41 to 41/41.
- **Scheduled-publish scheduler** — verified end-to-end: a draft
  with a past `scheduledPublishAt` flips to active via
  `POST /api/jobs/tick` (already wired through
  `runPendingOrderJobs()` → `applyScheduledPublishes`).
  `scripts/tick-cron.sh` + a per-minute crontab entry on this VM
  call the tick endpoint with `JOB_TICK_KEY` (cron installed and
  the daemon started 2026-12-07; the daemon does NOT auto-start
  after a VM restart — re-run `/usr/sbin/cron` — and the crontab
  lives outside `~`, so it is not durable across a VM
  replacement; the production cron is documented in README).
- **"Generate missing SKUs" bulk action (Phase 5 bonus)** — on
  the product list: preview/count of blank-SKU variants in the
  selection, then generate via the Phase 5 item-code generator
  (per variant, atomic per-type counters, collision-safe), with
  one audit entry per product touched. "Missing" = blank SKU
  (`sku: ""`); the single-product form and batch import both
  require a SKU, so blanks can only come from legacy/imported
  rows. API: `GET/POST /api/admin/products/generate-skus`.
- **Store-credit ledger (Phase 6)** — real ledger (see Schema
  above): issue/use/refund per customer with a running balance,
  visible on the customer record and the order/return it came
  from; "use" can never exceed the balance (conditional update,
  verified in the E2E: over-use 422, balance unchanged). Amounts
  are always positive; `kind` gives the direction. Credit is
  forfeited on data deletion.
- **Per-variant dimensions (Phase 2 gap)** — length/width/height
  per variant (cm, optional, 0.1–300) in the product form
  (L/W/H columns after Weight, validated client + server via
  `variantInputSchema`), stored on `Variant`, shown on the
  product edit page. Shipping rates use weight only
  (`weightGrams`); dimensions are NOT used by shipping — no
  volumetric pricing in §12 (see DECISIONS.md).
- **Tests** — 619 total (was 607): core 276 (+1 dimension
  validation), db 150 (+11 settings/reporting: settings
  defaults/validation/merge/audit + unknown-key rejection,
  locations guards, sales report vs DB + CSV + bad-date rejection,
  dashboard stats, customer groups, store-credit issue/use/
  refund + over-use blocked, return-with-credit ledger write,
  legal version/restore + script stripping, redirects, staff
  invite/custom roles/effective permissions + self-deactivation
  guard, customer export/delete, generate-missing-SKUs).
  Production build passes; `npm run lint` + core/db typechecks
  clean. Fixed along the way: currency settings page passed an
  inline wrapper to a Client Component (Next.js cannot serialise
  it) — the server action now coerces `decimalPlaces` itself;
  `updateDiscountSettings`/`updateNotificationSettings` already
  existed (duplicate declarations removed); store-details email
  is now format-validated (the E2E caught a silently-stripped
  `contactEmail` field name).
- **Scripted E2E (`scripts/e2e-settings.mjs`, 87/87)** — against a
  freshly started production server: unauthenticated settings API
  rejects (401); every settings section saves + validates (422 on
  bad input) + reads back, and every save appears in the audit
  log (incl. legal-page version history + restore-as-new-version);
  all 18 settings pages + dashboard + analytics + customers
  render (200); sales report revenue + order count match the DB
  with CSV export; dashboard shows the real order numbers and
  analytics the real revenue; an image uploaded while the server
  runs serves 200 WITHOUT a restart and path traversal is blocked
  (404); a scheduled publish flips via tick (tick without a key
  → 401); generate-missing-SKUs preview counts 1 and fills the
  blank SKU with an audit entry; store-credit issue ৳500 → use
  ৳200 → balance ৳300 → over-use ৳300.01 rejected (422, balance
  unchanged) → refund ৳100 → balance ৳400, ledger lists all
  three, and a return with ৳250 credit issues to the ledger;
  per-variant dimensions (30 × 22.5 × 2 cm) stored and shown on
  the edit page. The E2E purges everything it creates and
  restores every setting to its prior value. Regression E2E on
  the same server: discounts 34/34, checkout 57/57, catalogue
  15/15, storefront 36/36, theme 28/28, sizecharts 36/36, batch
  41/41 (the known pre-restart serving limitation is fixed),
  import 59/59.

### Hardening (§14, §16) — 2026-12-07

- **CSP** — middleware sets a per-request nonce + strict
  Content-Security-Policy (`script-src 'self' 'nonce-…'`, never
  `unsafe-inline`; `object-src 'none'`, `frame-ancestors 'none'`,
  `form-action 'self'`), plus `Referrer-Policy`,
  `X-Content-Type-Options`, `Permissions-Policy`; allow-list from
  `RAREHAUL_CSP_ALLOWED_DOMAINS` (connect/img/font only, never
  script-src). Verified live (home/PDP/admin login).
- **Login rate limiting** — 5 failures / 15 min per account AND per
  IP, enforced before the password check; a blocked attempt is
  distinguishable from a wrong password. In-memory per process
  (multi-instance needs a shared store — see DECISIONS.md).
- **Sessions** — staff 60 min, customer 30 days, enforced by a
  custom Auth.js `jwt.encode` that honours `token.exp` (the stock
  encoder overwrote it — caught by the hardening E2E, which decodes
  the real cookie: staff `exp-iat` 3600, customer 2592000).
- **CAPTCHA** — no provider connected; the Security settings page
  shows "Not configured" honestly and the setting accepts only
  `"none"`.
- **CSRF** — origin/referer check on mutating `/api/*` requests
  (cross-origin → 403; Auth.js + payment webhooks exempt for their
  own verification). Verified live.
- **Security audit** — `scripts/audit-security.mjs`, 122/122 checks
  (RBAC gates, input validation, CSP/CSRF/rate-limit controls).
- **Secret scanner** — `.gitleaks.toml` + `scripts/secret-scan.mjs`
  + `.githooks/pre-commit`; clean (437 files). It found a real
  issue: the literal dev seed password in README + all 10 E2E
  usage comments — replaced with `$ADMIN_SEED_PASSWORD` references.
- **PII in logs** — `logError` redacts phones/emails; audit entries
  contain no customer PII by design.
- **Auto-rollback threshold wiring (bug found by audit)** — the
  service read the threshold only from env vars, so the Security
  settings field would have silently done nothing; it now reads
  the DB `security` settings (env override keeps precedence).
- **§15 fixes** — comma prices accepted/normalised ("1,250" →
  125000 paisa, ambiguous forms rejected); XLSX `raw: false` keeps
  leading zeros; formula + merged cells flagged as warnings; new
  db test: a 5,001-row file is rejected before processing.
- **Accessibility** — axe-core + jsdom: 8/8 pages 0 violations,
  13/13 keyboard/mobile/i18n checks, contrast 10/10 AA. Fixed:
  muted text `#757575` → `#6E6E6E` (failed AA on the `#F5F5F5`
  surface; a deliberate deviation from the spec §3.1 token) and
  `aria-pressed` on filter `<Link>`s → `aria-current`.
- **Backup** — `scripts/backup-db.sh` (pg_dump custom format +
  sha256) + `docs/BACKUP.md` runbook. Verified twice, including a
  real restore after a VM restart wiped the Postgres cluster.
- **Load test** — `scripts/load-test.mjs`: 500 concurrent users,
  0 errors, 7.3 req/s, p50 68 s / p95 74 s — **target p95 < 800 ms
  NOT met on this VM** (1.5 shared CPUs saturate; single-user p95
  388 ms meets the target). Needs dedicated VPS cores + a separate
  load client; see CHECKLIST.md.
- **npm audit** — blocked on this VM (registry 403); not a pass,
  must run on VPS/CI.
- **Tests** — 648 total (was 619): core 300 (+24: rate-limit,
  session, log-mask, CSP, pinned 6×27 RBAC matrix, comma prices),
  db 155 (+5: security settings, XLSX, 5,001-row rejection,
  auto-rollback threshold), others unchanged. New
  `scripts/e2e-hardening.mjs` **47/47** on a freshly started
  production server.

### Final checklist (§17) — 2026-12-07

- **`CHECKLIST.md`** at the repo root: every §17 item with its
  evidence (test, script run, or recorded check), plus §3A.14 and
  §15 row-by-row tables and the §18 deliverables list.
- **DONE with evidence:** 25 of 26 §17 items (the 26th — "every edge
  case has a passing test" — is partial: 33 of 43 rows have a passing
  test; the 10 gaps are named in CHECKLIST.md with the exact
  behaviour: theme optimistic locking/merge view, contrast
  confirmation on save, alt-text save block, per-section timeout
  placeholder, publish-while-import/checkout test, "Developer role
  required", image-in-use delete, compare-at auto-clear on import,
  gateway-down alternatives, network-drop retry, bag removal and
  size-chart mismatch warning tests).
- **Missing docs (§18) written from the actual engine code:**
  `THEME-GUIDE.md` (staff: editor, versions, publish, ZIP,
  preview) and `THEME-DEVELOPER.md` (Liquid objects, filters,
  tags, schema reference, linter, ZIP, versioning/rollback).
- **README/DECISIONS updated:** README tests section (648 tests,
  hardening E2E, security/a11y/load/backup scripts), backups
  section (script + runbook + the second DB wipe/restore);
  `.env.example` gains `RAREHAUL_CSP_ALLOWED_DOMAINS` and the
  auto-rollback env overrides; DECISIONS.md gains the full
  Phase 8 hardening section.
- **Open (not hidden):** load-test target at 500 concurrent users;
  npm audit; real-browser keyboard/mobile pass; Lighthouse mobile
  PDP score; live gateway sandbox verification (needs the user's
  credentials); CAPTCHA (no provider connected).

## 0.8.0 — Phase 7: Import from other websites (2026-12-06)

> Backend (schema, adapters, pricing, service, tests) and admin UI
> + API routes + scripted E2E — Phase 7 complete. Deviations from
> the task spec are listed in DECISIONS.md, Phase 7. Nothing is
> deployed.

### Built

- **Schema (§8.1)** — migration
  `20261206220000_phase7_source_imports` (additive, applied to both
  `ecommerce` and `ecommerce_test`): `Product` gained `sourceUrl`,
  `sourceSku`, `rightsConfirmed` (default false), `autoSyncPrices`
  (default false), `importAdapterId` (indexes on `sourceUrl`,
  `sourceSku`); `Variant` gained `sourcePriceMinor`,
  `sourceCurrency`, `sourceSku`; new `SourceImportItem` (job FK
  `import_jobs` SetNull, `adapterId`, `ref`, status string
  pending|fetching|imported|skipped|blocked|failed|needs_review|
  published, `reason`, `rawData`/`mappedData`/`diff` JSON,
  `priceAlert`, `retryCount`, `nextRetryAt`, `rightsConfirmed`,
  `productId` FK SetNull, `createdById`; indexes on jobId, status,
  productId); new `AttributeMapping` (adapterId default `"global"`,
  unique on adapterId + sourceAttribute + sourceValue); new
  `SourceCredential` (adapterId unique, `encryptedBlob` AES-256-GCM
  via `core/secrets`, never plain text). `ImportJob` gained the
  `sourceImportItems` relation; job kind `"source-import"` and the
  new job status `"paused"` need no schema change (status is a plain
  string; the duplicate choice lives in the job's `preview` JSON).
- **Adapters (`packages/importers/src`, §8.2)** — `ManualPasteAdapter`
  ("manual-paste", live): JSON paste validated by hand (title
  3–150 chars, images http(s), variants accept `sourcePrice` minor
  units > `price` major units > `pricePaisa`) or CSV via the Phase 5
  core batch parser; title-only paste → one default variant with no
  price. `GenericPageAdapter` ("generic-page", live): robots.txt
  first (24h in-process cache; 404 = allowed, other HTTP errors =
  allowed, network failure = NetworkError; named-agent group beats
  wildcard, longest rule wins, Allow beats Disallow on a tie),
  `RarehaulBot/1.0 (+<contact>)` user-agent, JSON-LD Product parsing
  (offers → variants with sku/price/currency, availability →
  stock, no offers → one priceless variant), 1 request per 3s per
  domain, 429/503 retried 3× (3s/6s/12s) then RateLimited, 401/403/
  402/CAPTCHA markers/login redirect → Blocked, page bodies cached
  24h per URL. `AmazonSpApiAdapter` ("amazon-spapi",
  credential-gated): LWA token exchange + SigV4-signed GET to the
  SP-API Catalog Items endpoint; no credentials → AuthFailed with a
  clear message; catalog returns no price, so all variants need
  review. `Alibaba1688Adapter` ("1688-open", credential-gated):
  MD5-signed POST to the 1688 open-platform item API; signing and
  mapping unit-tested with canned responses — **not verified against
  the live sandbox** (no credentials exist yet), same honesty rule
  as the Phase 6 Nagad adapter. `ManualCsvAdapter` kept (its
  fetchProduct refusal stays — CSV goes through Phase 5). Registry
  order: amazon-spapi, 1688-open, manual-paste, manual-csv,
  generic-page (manual adapters precede generic-page so `.csv` URLs
  and `manual:` refs are not shadowed); `adapterFor`,
  `registerAdapter`/`unregisterAdapter`, `createAdapter(adapterId,
  deps)` factory. Shein has NO adapter: generic-page refuses
  shein.com (and amazon.*/1688.com) hosts with Unsupported. Host
  helpers (`isAmazonHost`, `extractAsin`, …), `DomainRateLimiter`
  (injectable clock/sleep), `TtlCache` (24h), robots parser and
  `applyAttributeMappings` (adapter row beats global, case-insensitive
  match, unmapped flagged never guessed) are separate modules with
  unit tests. `MAX_IMPORT_BATCH = 100`.
- **Pricing (`packages/core/src/source-pricing.ts`, §8.3)** — pure
  functions: `convertToBdtPaisa` (converted = round(sourceMinor ×
  rate); BDT rate 1; unknown currency → typed
  `UnknownCurrencyError` "No exchange rate set for USD"),
  `applyMarkup` (integer paisa, markup share rounded half-up),
  `roundPrice` with modes `"nearest10-end9"` (smallest BDT amount
  ≥ input whose whole-BDT part ends in 9 — ৳1,250 → ৳1,259; 0 →
  ৳9), `"nearest10-end0"` (ceil to next multiple of ৳10; exact
  multiples stay), `"none"`, and `priceImportedVariant` returning
  the full review-screen breakdown incl. `shippingWarning: true`.
  Note: the end-9 rule DIFFERS from core `roundUpToNearest10("9")`
  (which gives ৳1,249 for ৳1,250); the import flow uses the new
  module. `applyMarkup` name clash with `pricing.ts` is resolved by
  explicit re-exports in `core/src/index.ts`; canonical path
  `@ecommerce/core/source-pricing`.
- **Import settings (`packages/db/src/settings.ts`, §8.4)** —
  `importSettingsSchema` (zod) under key `"import"`:
  `markupPct` (≥ 0, default 0), `fixedFeePaisa` (int ≥ 0, default 0),
  `rounding` (default `"nearest10-end9"`), `exchangeRates` (currency
  → `{ rate, date }`, default `{}`), `rateSource` (literal
  `"manual"` only — no rate-provider integration), `crawlerContact`
  (email or empty, default `""` — falls back to the store contact
  email), `defaultAdapter` (default `"manual-paste"`).
  `getImportSettings()` / `updateImportSettings(patch, actor)`
  (merge + validate + audit).
- **Service (`packages/db/src/source-imports.ts`, §8.4–8.6)** — the
  only place that writes source-import data; follows the batch.ts
  conventions (actor param, `import.source.*` audit entries,
  per-product transactions). Exact exported API (the UI worker's
  contract): `createSourceImportJob` (refs max 100, each non-empty;
  creates ImportJob kind `"source-import"` status `"uploaded"` +
  one pending `SourceImportItem` per ref; does NOT kick the runner),
  `runPendingSourceImportJobs` (claims unclaimed jobs, 5-min stale
  window, one pass at a time, safe to call repeatedly),
  `processSourceImportJob(jobId, opts?: { adapter?; maxRunMs? })`
  (one adapter instance per job; 30-min default cap → status
  `"paused"` after the current item; items whose `nextRetryAt` is in
  the future are skipped and the job stays `"uploaded"` so a later
  tick picks them up; error-report CSV at
  `imports/<jobId>/source-errors.csv` when any item failed/blocked),
  `listSourceImportItems` / `getSourceImportItem` (view with draft,
  per-variant price breakdown, diff, unmapped list, linked product),
  `updateSourceImportDraft` (title/description/prices/sizeChartId/
  variants/machineTranslated; writes through to the linked draft
  product immediately), `publishSourceImportItem` (REQUIRES
  `rightsConfirmed: true`, else the "Tick 'I have the rights…'"
  error; uses catalogue `publishProduct`, so a no-image draft fails
  with the catalogue message) + `publishSourceImportItems` (per-item
  results), `resolveDuplicate` ("prices" | "everything" | "skip"),
  `getSourceImportJobReport` (totals, duration, counts by status,
  per-item list, `errorReportKey`), `resumeSourceImportJob`
  (paused → `"uploaded"`, kicks the runner), `retryFailedSourceImportItems`
  (retryCount < 3 → pending with `nextRetryAt = now + 60s ×
  2^retryCount`, re-opens the job to `"uploaded"`; at the limit the
  item stays failed with reason "retry limit reached"),
  `listAttributeMappings` / `upsertAttributeMapping` /
  `deleteAttributeMapping`, `getSourceCredentialStatus` (masked via
  `maskSecret`) / `saveSourceCredential` (validates JSON, encrypts,
  upserts; never logs or returns the plain value) /
  `deleteSourceCredential` / server-only
  `getDecryptedSourceCredential`, `translateSourceText` (no provider
  → original text, `machineTranslated: false`, `provider: null` —
  never fabricates) / `confirmTranslation` (clears the flag),
  `getSourceImportJob` / `listSourceImportJobs`. Per-item flow:
  fetch → sanitise description → apply attribute mappings → price
  with current import settings → duplicate check by `sourceUrl` OR
  `sourceSku` (live product with `autoSyncPrices` gets prices+stock
  applied immediately with `priceAlert` when a price moved;
  otherwise needs_review with a field-level diff) → create the
  Product as Draft (`allowActiveWithoutImages`, source fields set,
  `rightsConfirmed: false`) → download images (max 20, 15s timeout,
  10MB cap, validated like manual uploads; a failed image flags the
  product `imageMissing` and is recorded, never fails the item).
  Missing price / unknown currency / >3 option axes / duplicate
  variant keys / final price ≤ 0 → needs_review with a reason.
  Handle collisions auto-suffixed (`-2`, `-3`, …). Source data
  never carries a weight — drafts get 100g flagged
  `weightDefaulted: true`.
- **Tests** — core 16 new pricing tests (247 total, was 231);
  importers 82 tests in 9 files (registration + canHandle incl.
  Shein/Amazon routing, robots allow/disallow incl. wildcard +
  named-agent, rate limiter + backoff, generic-page JSON-LD mapping
  + blocked detection + cache TTL, Amazon/1688 credential gating +
  SigV4/MD5 signing + canned-response mapping, manual-paste JSON +
  CSV, mapping helper, translation provider); db 20 new tests
  (117 total, was 97) against `ecommerce_test` covering the full
  service flow (create → process with the real manual-paste adapter
  → draft with source fields + ৳1,259 price → publish rights gate →
  duplicate + three resolutions + price-alert diff → auto-sync →
  retry limit → 30-min pause + resume → blocked item + batch
  continues → missing exchange rate → needs_review → markup/fee →
  unmapped flagging → credentials encrypted/masked → settings
  defaults/validation → draft edits → translation never fabricated
  → job report + error CSV). Full suite after the UI work: **549
  tests passing** (39 storefront + 247 core + 118 db + 82 importers
  + 10 payments + 53 theme-engine). `npm run build` green. All
  three typechecks green.

### Fixed during verification

- **VM replaced mid-phase; dev Postgres wiped (again).** The
  replacement VM had Postgres 16 installed but the cluster down
  and `/var/lib/postgresql` empty (fresh initdb — no `ecommerce`
  role, no databases). Recovered per the README pattern: started
  the cluster, recreated the `ecommerce` role + `ecommerce` /
  `ecommerce_test` databases from `.env`, `prisma migrate deploy`
  (all migrations incl. Phase 7), `npm run seed` (10 products, 3
  categories, 1 size chart). Same standing warning: the dev DB is
  rebuildable from the repo but NOT durable — real data belongs on
  the VPS.
- **Retry re-queue could never run.** `retryFailedSourceImportItems`
  re-queued failed items on a `completed` job, which no worker ever
  picks up — it now re-opens the job to `"uploaded"` (claimedAt /
  completedAt cleared) when items are re-queued.
- **A run that only skips future-retry items must not complete the
  job.** `processSourceImportJob` now marks the job `"completed"`
  only when no pending/fetching items remain; otherwise it leaves
  the job `"uploaded"`. `runPendingSourceImportJobs` tracks the jobs
  handled in one pass so it never spins on the same waiting job.
- **Robots.txt group precedence.** The first version applied the
  wildcard group AND a named-agent group together; now the
  most-specific matching group wins.
- **Adapter order shadowing.** Generic-page matched any https URL,
  so `.csv` URLs went to it instead of manual-csv; manual adapters
  now precede generic-page in the registry.
- **Importers typecheck:** `NoTranslationProvider.translate` was
  declared with no parameters (interface requires two); fixed.

### UI (added 2026-12-06, same release)

- **Admin pages** (all under the admin shell, RBAC
  `imports.run` / `imports.review`, audit-logged):
  `/admin/imports/sources` (job list, filter by status/adapter),
  `/admin/imports/sources/new` (paste URLs/IDs up to 100 or upload
  a file of links, adapter select with live auto-detection, per-
  adapter live vs needs-credentials statement with a link to
  settings, onDuplicate choice up front, manual-paste JSON/CSV
  textarea with a worked example + link to the Phase 5 bulk
  upload; redirects to the job detail with live progress),
  `/admin/imports/sources/[id]` (job detail: progress, per-item
  statuses + reasons, report totals/duration, retry-failed with
  retry-limit state, resume for paused jobs, error-CSV download,
  bulk publish behind the rights checkbox),
  `/admin/imports/sources/items/[itemId]` (review: title/
  description edit, machine-translated badge + confirm button with
  an honest "translation is not connected" note, images, variant
  grid with the full per-variant price breakdown — source price +
  currency, exchange rate + its date, converted, markup %, fixed
  fee, final price — shipping/customs warning, 100 g default-weight
  flag, size-chart select, unmapped attributes flagged with a
  mapping link, field-level diff, price-change alert, duplicate
  resolution buttons, publish gated on the rights tick),
  `/admin/imports/sources/mappings` (mapping dictionary:
  list/add/edit/delete, uniqueness rule shown, prefill from the
  review page), `/admin/imports/sources/settings` (credentials per
  adapter masked, save/delete; pricing: markup %, fixed fee,
  rounding, exchange-rates table, crawler contact, default
  adapter). Sidebar gained an "Import Sources" entry; the imports
  index links the new pages. The batch list links source-import
  jobs to their source job detail (the batch detail page would
  render them wrongly).
- **API routes** under `/api/admin/sources/` (consistent subtree,
  distinct from Phase 5 `/api/admin/imports/`): jobs (list with
  `?status=&adapter=`, create 201, run, get + items + report,
  retry, resume, errors.csv), items (get, patch draft, publish,
  resolve-duplicate, confirm-translation, bulk publish), mappings
  (GET/POST/DELETE), credentials (statuses, save, delete),
  settings (GET/PATCH). All: Auth.js session + RBAC + zod +
  audit. Create-job kicks `runPendingSourceImportJobs()` via
  `after()`; `/api/jobs/tick` also kicks it now, so retry-delayed
  items are picked up by the minute cron. Decrypted credentials
  are never returned.
- **Permissions.** Reads `imports.review`; mutations
  `imports.run`; import pricing settings `settings.edit`
  (Owner/Admin — Catalogue Managers run imports but don't set
  pricing); source API credentials `settings.payments`
  (Owner-only, same rule as Phase 6 payment gateway credentials);
  mappings CRUD `imports.run`.
- **Scripted E2E** `scripts/e2e-import.mjs`: **59/59 checks
  passed** against a freshly started production server — manual
  CSV import → review → edit title/price → publish with the rights
  tick → product live on the PDP with converted + marked-up prices
  (USD 12.50 × 120 × 1.10 → ৳1,379 end-9); paste import of the same
  shape (৳1,659); duplicate detection with all three choices
  (live price unchanged on "prices" until approved, changed after
  approval; "skip" leaves it unchanged); robots-disallowed page
  reported blocked with the batch continuing (local 127.0.0.1 test
  server — the generic-page adapter accepts local hosts as-is, so
  no test-only allowance was needed); price-change alert with
  field-level diff and no live change without approval; publish
  without the rights tick fails 422; retry-failed ×3 then the
  limit enforced; mappings CRUD; credential status/save validation;
  bulk publish with/without the tick. Cleans up after itself
  (purges its own test products at start) unless `E2E_KEEP=1`.
- **Regression re-run on the same server:** catalogue 15/15,
  storefront 36/36, theme 28/28, sizecharts 36/36, batch 40/41
  (same known pre-restart serving limitation) + 7/7 serve checks
  after restart, checkout 57/57; zero server errors in the log.
- **Backend fix found by the UI work (genuine bug).** Price-missing
  items (Amazon — the catalog returns no price — and missing-
  exchange-rate items) landed in `needs_review` with a draft but
  NO draft product, so `updateSourceImportDraft` threw "This item
  has no draft product yet" and the admin could never enter a price
  on review — contradicting the requirement that Amazon imports get
  a price entered on review. Fixed in `packages/db/src/source-
  imports.ts`: draft-product creation extracted into shared helper
  `createDraftProductFromDraft`; `updateSourceImportDraft` now
  applies the patch to the stored draft first, and if no product
  exists and every variant is priced > 0 it runs the same duplicate
  + SKU-collision checks as the worker, creates the draft product
  and flips the item to "imported" (or links the duplicate and
  keeps needs_review with the diff); if any variant is still ≤ ৳0
  it saves the draft only and stays needs_review. New db test
  "lets the review screen price a priceless item, then publish it".
- **Server-side image downloads were broken on this VM — fixed.**
  Every server-side image download failed ("Could not load the
  \"sharp\" module using the linux-x64 runtime"): webpack bundles
  the dynamic `import("sharp")` in `packages/db/src/image-
  processing.ts` into a server chunk despite
  `serverExternalPackages: ["sharp"]`, and the bundled copy cannot
  load its native `.node` binding. This broke source imports,
  batch image uploads and product image uploads alike (the batch
  E2E's image checks would have failed too). Fixed in
  `loadSharp` (`image-processing.ts`): try the native dynamic
  import first (works in tests and `next dev`); on failure, find
  the installed sharp package's `main` entry on disk (0.34.x
  `lib/index.js`, 0.35.x `dist/index.cjs`) and load it with a
  dynamic `import()` evaluated through indirect `eval`, which
  webpack cannot see — the eval'd code runs as plain Node. Two
  approaches that did NOT survive webpack are recorded in the code
  comment: `createRequire` (compiled to `(void 0)("sharp")`) and a
  direct file-URL `import()` (replaced by webpack's chunk loader).
  Verified: `scripts/e2e-import.mjs` 59/59, `scripts/e2e-batch.mjs`
  40/41 + 7/7 serve checks, db tests 118/118.
- **Form/E2E correction (adapter contract).** `sourceCurrency` is
  read per VARIANT by `mapPastedVariant` (`packages/importers/src/
  manual-paste.ts`); a top-level `sourceCurrency` on the pasted
  JSON is ignored. The new-import form's example JSON and the E2E
  paste payload now put `sourceCurrency: "USD"` on the variant.

### Not done (later phases)

- No real translation provider is connected (translation is
  on-demand via `translateSourceText` + `updateSourceImportDraft`;
  the UI says translation isn't connected until one is added).
  Amazon SP-API / 1688 live verification still needs the user's
  stored credentials. No manual browser click-through of the new
  admin pages yet.
- No rate-provider integration (`rateSource: "manual"`); no
  scheduled publish; no per-variant dimensions on the import form.

## 0.7.0 — Phase 6: Checkout, orders, payments, inventory (2026-12-06)

> **Backend + UI complete.** The service layer below plus the
> storefront/admin UI, API routes and scripted E2E added the same day
> (see "UI" below). Nothing here is deployed.

### Built

- **Schema (§9, §10, §12)** — migration
  `20261206210000_phase6_orders` (additive, applied to both `ecommerce`
  and `ecommerce_test`): `OrderNumberCounter` (atomic sequential
  numbers, ORD-10001 first), `OrderStatusHistory` (every status change
  with time + user), `Shipment` (multi-shipment, `lineIds` JSON),
  `ReturnRequest` (lines JSON, `storeCreditPaisa`), `PaymentTransaction`
  (idempotent by unique `idempotencyKey`), `ShippingZone` +
  `ShippingRate` (flat / weight / price / free_above), `Invoice`
  (sequential INV-10001 via the same counter pattern),
  `NotificationLog` (every notification attempt, honestly `not_sent`
  until sending is connected). Order gained `fulfilmentStatus`,
  `channel`, `reservationExpiresAt`, `codFeePaisa`; OrderLine gained
  `taxPaisa`; `@@index([paymentStatus])` + `@@index([customerId])`
  added. The inventory check constraints (`onHand >= 0`,
  `reserved >= 0`) were verified present in the live DB — not
  duplicated. Note: the generated diff also dropped the stray DB
  defaults on `sku_counters.updatedAt` / `store_settings.updatedAt`
  (the schema never declared them) — harmless drift cleanup.
- **Checkout core (`packages/core/src/checkout.ts`, §3.6/§9/§10/§12/§15)**:
  all 8 divisions + all 64 districts with division mapping and alias
  spellings (Jessore → Jashore, Bogra → Bogura, Chittagong →
  Chattogram, Comilla → Cumilla); `checkoutAddressSchema` (zod —
  BD phone normalisation reused from `phone.ts`, real-district check,
  division-must-match-district); `calcTotals` (integer paisa only;
  tax on subtotal − discount + shipping when prices exclude tax,
  extracted when they include tax; `discountPaisa` field exists and
  stays 0 — discounts are Phase 8); `shippingQuote` (flat / weight
  per started kg / price / free_above); `ORDER_NUMBER_RE` +
  `formatOrderNumber`.
- **Secrets (`packages/core/src/secrets.ts`, §14)**: AES-256-GCM
  `encryptSecret` / `decryptSecret`, key only from `ENCRYPTION_KEY`
  (32-byte hex or base64; clear error at call time when unset — never
  a hard-coded fallback), `maskSecret` (first 4 + "…" + last 4),
  `hmacHex` (simulation tokens). Wire format `v1:` + base64(iv ||
  tag || ciphertext). No real key anywhere in the repo.
- **Settings (`packages/db/src/settings.ts`, §12/§13)**: typed
  StoreSetting-backed accessors with defaults — `getCheckoutSettings`
  (guest checkout, min order, max 10/item, 15-min reservation,
  `restockOnRefund`), `getShippingSettings` (zones + rates from the
  DB, seeded on first read), `getTaxSettings` (VAT 0 bps, prices
  exclude tax), `getPaymentSettings` (per-gateway enabled/testMode/
  min/max/COD fee, credentials masked + `hasCredentials`, never the
  full secret), `getStoreDetails`, `getNotificationSettings`;
  `setSetting` (zod-validated per key, audit-logged best-effort) and
  `setPaymentGateway` (encrypts plain-text credentials on save;
  audit log redacts them). `getDecryptedGatewayCredentials` is
  server-only, for adapter construction.
- **Inventory (`packages/db/src/inventory.ts`, §9)** — the only
  inventory write path besides `catalogue.adjustInventory`:
  `getAvailable`, `reserveStock` (ONE raw conditional update via
  parameterised `$executeRaw`, never string interpolation; honours
  `trackInventory=false` and `allowBackorder` with a `backordered`
  flag), `releaseReservation`, `convertReservationToSale` (on_hand
  and reserved drop together in one conditional update),
  `restock`, `checkLowStock` (records a low-stock alert via the
  notification template when at/below threshold).
- **Orders (`packages/db/src/orders.ts`, §10/§15)** — the only order
  write path: `nextOrderNumber` (atomic counter, retry-create on
  missing row), `createOrder` (one Prisma transaction: zod
  validation, guest/min-order/max-qty rules, product/variant active
  checks, payment method enabled + min/max, shipping quote for the
  district, totals via core, per-line conditional reservation —
  failure aborts the WHOLE order with `Only N left` naming the
  variant + available qty, order lines priced at order time with SKU/
  size/colour and `sizeChartVersion` = the product's chart version at
  that moment, `reservationExpiresAt` = now + 15 min for online
  payment, `PaymentTransaction` initiated, history + audit, order_
  placed notification rendered + recorded not-sent; idempotent on
  `idempotencyKey`), `getOrder` / `getOrderByNumber` / `listOrders`
  (status, payment, Dhaka date range, channel, tags, district
  location, search, pagination) / `exportOrdersCsv`,
  `confirmOrderPayment` (idempotent on idempotencyKey /
  gatewayReference; amount must match the total; transaction row is
  written as `received` BEFORE the sale conversion so a retry
  completes it; converts reservations to sales; sets paid + history
  + audit + payment_confirmed notification),
  `failOrderPayment` (releases reservations, stays pending_payment,
  retryable, no notification), `releaseExpiredReservations`
  (claim-by-status-flip in the same transaction as the release, so
  concurrent runs cannot double-release) + `runPendingOrderJobs`
  (expiry + `applyScheduledPublishes` with the first active
  Owner/Admin as actor; skipped when no staff user exists),
  `setOrderStatus` (validated transition map — see DECISIONS.md for
  the COD `pending_payment → preparing` path and the `on_hold`
  return states), `cancelOrder`, `refundOrder` (partial per-line and
  full; restock per `restockOnRefund`; per-line refunded quantities
  tracked in the refund transaction's `rawPayload` so a full refund
  after a partial one never double-restocks; amount-only refunds
  never restock), `createShipment` / `markShipmentDelivered`
  (delivered when all shipments delivered), `requestReturn` /
  `receiveReturn` (restock on receipt; refund to the original method
  only — store credit is recorded as a note + `storeCreditPaisa` on
  the return, no credit ledger in Phase 6), `getOrderInvoiceData`.
  `OrderView` carries `createdAtDhaka` / `updatedAtDhaka` plus
  per-history-entry Dhaka dates.
- **Payments (`packages/payments/src/index.ts`, §10/§12/§15)**:
  `SslcommerzAdapter` (sandbox init + validation API + IPN hash
  verification per their documented `verify_key`/`verify_sign`
  algorithm), `BkashAdapter` (tokenized checkout: grant → create →
  execute/query), `NagadAdapter` (initialize + verify with RSA
  encryption/signing per their PGW docs — field order must be
  confirmed against the live sandbox once credentials exist),
  keeping the existing `PaymentAdapter` interface + `CodAdapter`
  (now with COD-fee support). **Simulation mode (mandatory, clearly
  labelled):** any gateway with no credentials returns
  `redirectUrl: /checkout/payment-simulate?gateway=<id>&order=<n>&token=<hmac>`
  and every simulation message says "Sandbox simulation — no real
  payment was processed"; the token is an HMAC of
  `simulate:<gateway>:<orderNumber>` with `ENCRYPTION_KEY`, verified
  on the simulation webhook. `getAdapterForMethod` +
  `listAvailableMethods(totalPaisa, settings)` (enabled + min/max).
  Webhook idempotency via an injected `WebhookIdempotencyStore`
  (`InMemoryWebhookStore` default; the UI worker wires a
  Prisma-backed one) — the DB-level idempotency in
  `confirmOrderPayment` is authoritative.
- **Invoices (`packages/db/src/invoice.ts`, §12)** — pdfkit (installed
  in `@ecommerce/db`, `^0.21.0`; `@types/pdfkit` dev): real PDFs
  (verified: `%PDF` header + parseable xref + decoded text contains
  order/invoice numbers), `generateInvoicePdf` /
  `generatePackingSlipPdf` / `generateShippingLabelPdf`,
  `getInvoicePdf(orderId)` (creates the Invoice row on first call,
  idempotent). pdfkit is in `serverExternalPackages` in
  `next.config.ts` — bundling it pulls the browser build and crashes
  page-data collection (same class of problem as sharp).
- **Notifications (`packages/db/src/notifications.ts`, §10/§3A.13)**:
  `ensureNotificationTemplates` seeds 13 Liquid templates
  (`order_placed_*`, `payment_confirmed_*`, `shipped_*`,
  `delivered_*`, `cancelled_*`, `refunded_*` email + sms,
  `low_stock_email`) if absent, never overwriting staff edits;
  `renderNotification` reuses the Phase 3A Liquid renderer
  (`renderNotificationTemplate`); `triggerNotification` renders and
  records the attempt in `NotificationLog` as NOT SENT with reason
  "Email/SMS sending is not connected" — nothing is ever faked as
  sent. Low-stock alerts go to the admin recipients from settings.
- **Tests**: core 231 (was 207: +17 checkout, +7 secrets incl. HMAC),
  db 97 (was 69: +25 orders/inventory/settings incl. the 50-orders-
  for-10-units concurrency test, +3 invoice), payments 10 (new:
  simulation per gateway, webhook idempotency, forged-token
  rejection, SSLCommerz IPN hash, COD fee, method availability),
  theme-engine 53, storefront 9. **Total 400, all passing.**
  Production build green; `npm run lint` (storefront typecheck) and
  the core/db/payments typechecks all clean.
- **Also fixed (pre-existing, found while typechecking this phase)**:
  db `Actor` type was imported but never re-exported by `batch.ts`,
  `sizecharts.ts`, `skucodes.ts` (their tests imported it — 3 errors);
  two wrong test casts (`batch.test.ts` missing `error` field,
  `sizecharts.test.ts` cell shape); core's typecheck script could
  never pass (`rootDir: src` + `include: tests` — every test file
  failed TS6059 since Phase 1; the script now overrides
  `--rootDir .` for the no-emit check, emit layout unchanged).

### UI (added 2026-12-06, same release)

- **Checkout page (`/checkout`, replaces the Phase 3 placeholder)** —
  guest + signed-in, saved-address picker, 64-district/division
  select, BD phone normalisation, order note per setting, shipping
  method radio with live price + estimated days, payment methods
  filtered by `listAvailableMethods` (enabled + min/max for the
  total), live totals (subtotal + shipping + tax + COD fee, integer
  paisa), min-order + max-10/item enforced, stock re-checked on load
  and before submit (names exactly what changed, corrects the bag),
  form state + idempotency key in localStorage so a network drop or
  gateway failure never loses the cart or the form. Checkout strings
  are plain English in the component (no new Bengali locale keys).
- **API routes** — `POST /api/checkout` (zod server-side, server
  idempotency key, COD → pending + cash message, online → adapter
  `initiatePayment`, 502 with order number on gateway failure);
  `POST /api/checkout/simulate` (HMAC token verified, simulation
  gateways only, 403 on forged tokens); `GET /api/checkout/stock`
  (live availability); `POST /api/payments/webhook/[gateway]`
  (signature verified, Prisma-backed idempotency, always 200 on
  duplicates/unknown orders, 400 on signature failure);
  `GET /api/payments/verify` (success page polls it, also returns
  `totalPaisa`); `GET /api/jobs/tick` (`x-rarehaul-job-key` header
  vs `JOB_TICK_KEY`, 401 without/wrong, 503 if unset — production
  cron must call it every minute); `GET /api/admin/orders/export`
  (new `orders.export` RBAC permission, CSV via `exportOrdersCsv`);
  `GET /api/orders/[id]/invoice|packing-slip` and
  `/shipping-label/[shipmentId]` (staff or owning customer, 404 for
  others); `GET /api/orders/by-number/[number]` (public summary for
  the success page — number/status/payment only, no name/email/
  address/lines).
- **Payment simulation page (`/checkout/payment-simulate`)** — order
  number + amount + "Sandbox simulation — no real payment was
  processed", simulate-success / simulate-failed buttons; unreachable
  usefully without a valid token. **Success page
  (`/checkout/success`)** — status + what-happens-next (COD: pay
  cash on delivery), clears the bag only after confirmed order
  creation (guarded so a reload cannot clear a new bag), polls the
  verify endpoint while an online payment is pending.
- **Customer account orders** — list now shows payment status,
  fulfilment status and tracking per order, plus a guest lookup form
  (order number + email, read-only, new public page
  `/account/orders/guest`); detail shows payment/fulfilment/tracking
  cards, size-chart version per line, COD fee, transactions,
  returns, invoice + packing-slip links, and a return-request form
  (delivered orders only; customer requests bypass the staff audit
  log — `AuditLog.userId` is a staff User FK).
- **Admin orders** — list with working filters (status, payment
  status, Dhaka date range, channel, tags, district, search) +
  pagination + CSV export; detail with lines (SKU/size/colour/
  price-at-order + size-chart version), addresses, totals,
  transactions, status-history timeline (Dhaka times), shipments,
  returns; actions: status change (validated transitions), create
  shipment (carrier + tracking + optional partial lineIds), mark
  delivered, cancel (restock choice), refund (per-line / amount-only,
  restock toggle), request/receive return, notes/tags editing, PDF
  downloads. All behind `orders.view/edit/refund/cancel` RBAC.
  Inventory page low-stock section now uses each variant's own
  `lowStockThreshold` (was hard-coded ≤ 2) plus a sold-out count.
- **Admin settings (editable, the five Phase 6 sections only)** —
  Payments (per-gateway enable/test-mode/min/max/COD fee, credentials
  entry masked + blank-keeps-stored, Owner-only `settings.payments`;
  live sandbox verification still needs the user's credentials),
  Shipping (zones + rates: flat/weight/price/free-above, estimated
  days, add-rate, zone activate/deactivate), Taxes (VAT rate, price
  includes/excludes tax), Checkout (guest, phone required, order
  note, min order, max qty, reservation minutes, restock-on-refund),
  Notifications (sender, admin recipients, template list with
  test-render preview, honest "sending is not connected" note).
- **Prisma-backed webhook store
  (`apps/storefront/src/lib/webhook-store.ts`)** — persists adapter
  webhook results in `PaymentTransaction` rows under namespaced key
  `webhook-store:<key>`, in-memory fallback when the order row is not
  resolvable yet. **Found and fixed in E2E (2026-12-06):** the first
  version stored the row with the webhook outcome as its status
  ("paid") and the gateway's reference — `confirmOrderPayment`'s
  by-reference dedup then short-circuited on that row and never
  applied the payment, and the row counted as a second paid
  transaction. The row is now stored as status "received" with the
  outcome in `rawPayload.webhookStatus`, so it can never collide
  with a real payment; the store round-trips the outcome from the
  payload. See DECISIONS.md.
- **Small core/db additions** — `orders.export` permission (RBAC,
  Order Manager role); `getAllShippingZones` / `updateShippingRate` /
  `createShippingRate` / `setShippingZoneActive` in settings;
  storefront test script now wires the test DB URL like the db
  package. `ENCRYPTION_KEY` / `JOB_TICK_KEY` were missing from both
  `.env` files — generated locally (gitignored) and documented in
  `.env.example`.
- **Tests**: storefront 27 (was 9: +18 — simulation token verify/
  forged, checkout validation incl. phone normalisation + Jessore→
  Jashore alias, totals incl. free-shipping threshold + COD fee +
  VAT, Prisma webhook-store integration, guest lookup). **Total 418,
  all passing** (core 231, db 97, payments 10, theme-engine 53,
  storefront 27). Build green; `npm run lint` clean.
- **E2E `scripts/e2e-checkout.mjs` — 57/57 checks passed** against a
  freshly started production server: guest COD (order → reservation
  → confirm → sale, stock −2), COD fee ৳50 when set, signed-in
  checkout attaches `customerId`, guest lookup correct/wrong email,
  simulation failed payment releases the reservation, 15-minute
  expiry via `/api/jobs/tick` (order cancelled, stock back),
  size-chart version recorded on the Panjabi line (v1, size M),
  admin list/filter/CSV/detail, invoice + packing-slip PDFs
  (%PDF), unauthenticated export/invoice rejected, **concurrency:
  exactly 10 of 50 simultaneous checkouts succeed for a 10-unit
  variant (40 fail "Only N left", 10 reserved, 0 oversold)**,
  simulation success for SSLCommerz, bKash and Nagad (each: page
  renders with the sandbox notice → simulate paid → order paid +
  stock converted → verify endpoint paid → forged token 403),
  duplicate simulation webhook pays exactly once (one paid
  transaction). Regression: catalogue 15/15, storefront 36/36
  (one stale Phase 3 check updated — it asserted the checkout
  placeholder still existed), theme 28/28, sizecharts 36/36,
  batch 40/41 (same as before).

### Not done (later phases)
- Discounts are Phase 8 (totals carry `discountPaisa: 0`); email/SMS
  sending is Phase 8; store-credit ledger is not built (return
  notes only).

## 0.6.0 — Phase 5: Batch upload (2026-12-06)

### Built

- **Batch product upload, service layer (§6.2)**: CSV (UTF-8, BOM
  tolerated) and XLSX, 5 MB / 5,000-row limits with plain-language
  split-the-file errors. Exact case-sensitive columns (25, `BATCH_COLUMNS`
  in `packages/core/src/batch.ts`); missing required columns fail the
  whole job with the list; every row is validated and ALL errors are
  collected (row, column, value, rule, suggested fix) — never stops at
  the first. Preview counts (products/variants to create/update, rows
  with errors); error report CSV with an extra `error` column; commit
  only on admin confirmation, in per-product transactions; rows with
  errors block the commit unless "Import valid rows only" is chosen.
  Progress as percentage + current row. Idempotency: products matched
  by `product_handle`, variants by SKU; re-upload updates (or skips /
  fails per the `onExisting` setting) and never duplicates. Image
  download runs as a separate job per product; a failed URL is recorded
  in the report and flags the product "image missing" (Active → draft
  when no image succeeds) without failing the product. Job report:
  totals, duration, created/updated/skipped/failed with links,
  downloadable error file; jobs kept 90 days. Rollback within 24 hours
  when no orders reference the batch's variants (checked via
  `OrderLine`; orders don't exist yet — Phase 6 — so the check is
  trivially true until then). Migration
  `20261206190000_phase5_batch_upload` (additive): `import_jobs` table
  + `Product.imageMissing`.
- **Background jobs: Postgres, not Redis** (DECISIONS.md): Redis is not
  running on this VM, so jobs are `import_jobs` rows with an in-process
  worker (`runPendingImportJobs`), kicked with Next.js `after()`. The
  job model is the same one a BullMQ adapter would use. Jobs are
  claimed atomically (`claimedAt`, 5-minute stale window) so two kicks
  can never process the same job twice — found during verification,
  when concurrent kicks created duplicate products.
- **Batch image upload (user-added, 2026-12-06)**: standalone bulk
  image upload from the same import area. Drag-drop + file picker;
  magic-byte validation (corrupt files rejected per file with a clear
  message, rest continue; >10 MB rejected). Every image is converted
  to WebP as the canonical stored file (also for images downloaded
  from CSV `image_urls`). Matching: filename stem = variant SKU, exact
  and case-insensitive — confirmed by the user: `TYM-WZX-043.jpg`
  attaches to the variant with `SKU: TYM-WZX-043`. No SKU match → try
  the product handle (product gallery). Neither → unmatched list with
  reason, not attached. Multiple images per SKU attach in upload
  order; max 20 images per product enforced, extras reported not
  dropped. Preview before commit; same job/report model (90 days);
  audit-logged. Pinned by the `TYM-WZX-043` test in
  `packages/core/tests/batch-images.test.ts`.
- **Item code (SKU) generator (user-added, 2026-12-06)**: format
  `{STORE}-{TYPE}-{NNNN}`, e.g. `RH-TSH-0001`. Store short defaults to
  `RH`, changeable in settings; existing issued codes never change.
  Type codes per product type (T-Shirt → TSH, Panjabi → PNJ, Kurta →
  KRT, Frock → FRK as defaults), manageable at
  `/admin/imports/sku-codes` with auto-suggestion from the type name
  (first consonants) and validation (A–Z only, 2–4 chars, unique).
  Numbering is sequential per type prefix, zero-padded to 4 digits,
  with an atomic per-prefix counter in Postgres
  (`sku_counters`, single-statement increment — parallel generations
  never return the same code; a colliding code is skipped, never
  fails the creation). Works in three places: a Generate button next
  to the SKU field in the single-product form (type = product type,
  else category, else General); batch import rows with a blank SKU get
  one generated at parse time, shown in the preview
  (`preview.generatedSkus`) and the job report; the "generate missing
  SKUs" bulk action is a bonus left for Phase 8. Codes are per variant
  (a T-shirt in 3 sizes gets three sequential codes). Generated SKUs
  pass the same validation as manual ones. Tests: core 9, db 7 (incl.
  10-way parallel generation), batch blank-SKU preview/commit test.
- **Admin UI (§6.2 + §6.3)**: jobs list at `/admin/imports` (status,
  progress, report link, rollback where eligible, "Item codes" link to
  the SKU-code editor); new-import page `/admin/imports/new` (XHR
  upload with a real progress bar, `onExisting` update/skip/fail,
  create-categories toggle; a failed upload can be retried without
  re-uploading the whole batch); job detail `/admin/imports/[id]`
  (2 s polling while active, preview counts + per-product table, full
  error table, error-CSV download, commit blocked by default while
  rows have errors unless "Import valid rows only" is ticked, report
  with product links + image results, rollback within 24 h with a
  blocked-when-ordered explanation, retry parse); batch-images page
  `/admin/imports/images` (multi-file XHR, per-file rejected feedback,
  match preview + confirm on the job page); SKU-code editor at
  `/admin/imports/sku-codes` (store short + type→code table with
  next-code preview, add/remove, auto-suggest-on-typing, save with
  validation). Route handlers under `/api/admin/imports/`: `POST
  /upload` (201 + jobId, duplicate flag), `GET /[id]/status`, `GET
  /template?format=csv|xlsx`, `GET /[id]/errors.csv` (stored report,
  or error-list CSV fallback; 404 when no errors), `POST /jobs/run`,
  `POST /images` (201 + per-file rejected list) — all session + RBAC
  first (401 unauthenticated / 403 unauthorised). Server actions in
  `lib/admin-imports.ts` (list/get jobs, create upload job, retry
  parse, request commit with validOnly, rollback, image-batch
  create/commit; all gated via `actor("imports.run" |
  "imports.review")`, worker kicked with `after()`), plus
  `lib/import-guards.ts` (401-vs-403 session check, 5 MB/type file
  validation with the split message, 50-file image-batch guard) and
  `lib/format-dhaka.ts` (Asia/Dhaka display + durations). §6.3 on the
  product list: bulk set status, add/remove tags, assign manual
  collection, assign/remove size chart, price change by percent OR
  fixed amount with a preview modal listing every SKU old → new before
  applying, archive, delete; inline price/stock editing with undo for
  single-variant products (multi-variant rows link to the edit page).
  Nothing deferred to Phase 8 — every §6.3 item is implemented.
- **Tests**: core 207 (incl. 23 batch + 7 batch-images + 9 SKU-generator, incl. the
  `TYM-WZX-043` SKU-match test), db 69 (incl. 13 batch-service tests:
  parse, missing columns, all-errors collection + commit block,
  valid-only commit, idempotent re-upload, XLSX parity, image download
  good/bad URL, rollback within 24h + blocked after an order, XLSX
  template, WebP conversion, SKU/handle image matching, blank-SKU
  generation in preview + report; plus 7 SKU-generator service tests
  incl. 10-way parallel generation; plus 1 storage-path regression
  test), theme-engine 53, storefront 9 (import guards). **Total 338,
  all passing.** Typecheck clean; production build green.
- **Verification (2026-12-06)**: scripted E2E `scripts/e2e-batch.mjs`
  against a freshly started production server — **40/41 checks passed**
  (valid CSV → preview with blank-SKU generated code → commit → PDPs
  200; bad CSV → all errors, commit blocked by default, valid-only
  commit; re-upload → 0 creates / 2 updates, no duplicates; image
  URLs good → WebP, bad → imageMissing + draft; image batch 2 SKU
  matches / 1 unmatched / 1 rejected; rollback within 24 h). The one
  failure was the "attached WebP serves 200" check — see the
  `next start` public-dir finding below. Re-run after a server restart
  with `scripts/e2e-batch.mjs --serve-only`: **7/7 serve checks passed**
  (3 WebP images serve 200 with `image/webp`, PDPs embed them).
  Other suites re-run green against the same fresh server: catalogue
  15/15, storefront 36/36, theme 28/28, sizecharts 36/36.

### Fixed during verification
- Rollback order check was blind: created products recorded
  `variantIds: []`, so an order for a batch variant never blocked the
  rollback (the delete then failed on the FK constraint and was
  swallowed as "skipped"). Now records the real variant IDs after
  creation, and the union of before + after IDs for updates.
- CSV image-URL downloads stored the original format; now converted
  to WebP canonical like the batch image upload.
- Test DB migration drift: the Phase 5 migration SQL gained
  `claimedAt` after it was already recorded as applied in the dev/test
  databases, so `migrate deploy` skipped it and the column was missing.
  Applied manually to both dev databases; fresh databases get it from
  the migration file. Never edit an applied migration again — new
  change, new migration.
- **LocalDiskStorage path bug (found by E2E):** `put(key)` wrote to
  `<rootDir>/<key>` while the returned URL claimed
  `/uploads/<key>` — every uploaded image 404d. The doc comment said
  files go under `<root>/public/uploads`, and all callers pass
  `process.cwd() + "/public"` as root, so the fix was in
  `LocalDiskStorage` (`packages/db/src/storage.ts`): all paths now
  resolve under `rootDir/uploads` via a private `resolve()` helper
  (put/delete/get). Seed images are data-URI SVGs, so the storefront
  never exercised real file serving until now — that is why nobody
  caught it. Regression test: `packages/db/tests/storage.test.ts`
  (writes under root/uploads, URL matches, get round-trips, delete
  removes). The pre-existing image test in
  `packages/db/tests/catalogue.test.ts` passed the uploads dir itself
  as the root, compensating for the bug — updated to pass the public
  dir as root, matching the documented contract. Misplaced files from
  the broken path (untracked `apps/storefront/public/{imports,
  products}` and `packages/db/public/{imports,products,test}` —
  E2E/smoke artifacts only) were deleted, and `.gitignore` gained
  `**/public/uploads/`.
- **SKU churn on re-upload (found by E2E):** re-uploading a file with a
  blank SKU allocated a NEW generated code each time instead of reusing
  the existing variant's SKU — every re-import churned the item code,
  breaking "issued codes never change". Fixed in `runParseJob`: on the
  update path, a blank row whose variantKey matches an existing variant
  of the existing product reuses that variant's SKU (pinned by a db
  test). The reuse also now sets the variant action to "update" and
  corrects the preview counts (they previously said 1 variant to
  create on a re-upload).
- **`next start` serves only the public/ tree as of startup (found by
  E2E, verified 2026-12-06):** a file written to
  `apps/storefront/public/uploads/` while the production server runs
  returns 404 until the server restarts — even a plain `test.txt`
  probe 404d, and new files/subdirectories created after start 404d
  while pre-start files served 200; after a restart everything served.
  This is a serving-layer behaviour, not a storage bug (the storage
  layer is proven by unit test). Operational consequence: on the
  local-disk backend, images uploaded at runtime need a server restart
  (or a reverse-proxy/static mount) to become visible; on S3/R2 (the
  production storage path) URLs serve immediately, so this does not
  apply there. The E2E script documents it and splits the serving
  check into `scripts/e2e-batch.mjs --serve-only`, run after a fresh
  restart (with `E2E_KEEP=1` on the main run). A proper fix — e.g. a
  route handler streaming uploads from disk — is a Phase 8 /
  deployment decision, not a Phase 5 change.

## 0.5.0 — Phase 4: Size charts (2026-12-06)

### Built

- **Data model (§7.2)**: `SizeChart` gained `fitGuide` and
  `howToMeasureImage`; new `SizeChartVersion` model (snapshot JSON,
  `@@unique([chartId, version])`). Migration
  `20261206173000_phase4_size_charts` (additive only). All values stored
  canonically in centimetres; 1 inch = 2.54 cm, rounded to one decimal
  (`packages/core/src/sizecharts.ts`: `cmToInches`/`inchesToCm`/`toCm`/
  `fromCm`, `validateSizeChart`, `parseCellText`, `parsePastedGrid`,
  `gridToChartDraft`, `parseSizeChartCsv`, `sizeColumnWarnings`,
  `checkAssignToProduct`). Cells are a single value or a min–max range;
  empty means "not applicable" (dash). Fit notes per size. `lib/catalog.ts`
  `cmToInches` now delegates to core (no duplication); `SeedSizeChart`
  carries `fitNote`/`fitGuide`/`howToMeasureImage`.
- **Admin chart editor (§7.3)**: DB-backed list (`/admin/size-charts`),
  `new` and `[id]` pages sharing `SizeChartEditor` (client component)
  with server actions in `lib/admin-size-charts.ts` (auth +
  `size_charts.manage` RBAC, audit via the service). Visual grid editor
  (add/remove rows and columns, drag reorder + ↑/↓ buttons, cell text
  "96" or "96–100", entry-unit switch cm/in that converts entered
  values), paste from a spreadsheet (Ctrl+V into a textarea, tab/newline
  parsing), CSV/XLSX import with error preview before commit
  (`previewSizeChartImportAction` / `commitSizeChartImportAction`),
  customer preview in cm/in at desktop/mobile widths, assignment to
  products individually (search + checkboxes, warnings for sizes with no
  column, error for no-Size-axis products unless confirmed) or by rule
  (category incl. children, or collection), version history with view
  and restore, duplicate, delete blocked while products use the chart
  (blocking list shown). Validation before saving: name required ≤100
  chars, ≥1 measurement and ≥1 size, size labels unique
  case-insensitively, cells 0–300 cm after conversion, min ≤ max.
  Versioning: editing a chart in use snapshots the old version and
  bumps the version; editing an unused chart edits in place.
  Optimistic locking (`expectedVersion`) with a conflict banner that
  keeps the user's edits.
- **Storefront display (§7.4)**: `size-guide-modal.liquid` rewritten as
  a real `<dialog>` with accessible tabs (Size chart / How to measure /
  Fit guide — the last only when the chart has fit-guide content and
  both the section and global settings allow it), cm/in unit toggle
  remembered per visitor (localStorage + cookie), the selected size's
  column highlighted (server-side from the selected variant, re-applied
  by JS on size-pill clicks), per-measurement how-to instructions,
  fit notes per size, and a "Not sure?" line with WhatsApp/email/phone
  links from settings. `theme.js` gains the `size-guide-modal` section
  init (unit toggle, tab switching incl. arrow keys, highlight); the
  root layout now loads `/theme-assets/theme.js` (it was never loaded —
  section inits never ran). The `size_chart_table` filter accepts the DB
  chart shape directly, renders `data-cm`/`data-in` per cell, localises
  the "Measurement" header, and marks the selected column. React
  fallback `SizeGuideModal.tsx` upgraded the same way (tabs, fit guide,
  contact links, single-value cells). JSON-LD names the chart as plain
  text only (Liquid `additionalProperty`, React description suffix) —
  never a structured table.
- **Settings (§7 + §14)**: "Size charts" group (default unit, default
  "how to measure" text, show Fit guide tab) and "Contact" group
  (WhatsApp, email, phone) added to `settings_schema.json` +
  `settings_data.json` and the `ThemeSettings` type; shown read-only on
  the admin settings page (editing lands in Phase 8). Locales gained a
  `size_guide` group (en + bn).
- **Dev workflow**: `scripts/reseed-theme.mjs` syncs the repo theme
  files into the live theme (create draft → publish → delete the old
  theme; the live theme can never be edited in place). The storefront
  renders from the live theme's file map in Postgres, so repo theme
  edits need this sync (or a ZIP upload / the code editor) to go live.
- **Verification**: tests 268 passing (167 core + 48 db + 53
  theme-engine); production build green (65 routes); scripted E2E
  `scripts/e2e-sizecharts.mjs` **36/36** (create by hand / paste / CSV /
  XLSX, bad CSV rejected with row errors, assign incl. no-Size-axis
  block + confirm, PDP both units with 100 cm = 39.4 in and the M
  column highlighted, version bump + snapshot + restore, delete
  blocked then allowed); catalogue E2E 15/15, storefront 36/36, theme
  28/28 re-run green. Smoke test: public routes 200, admin routes 307
  to login, `/theme-assets/theme.js` 200, zero server errors. The seed
  "Men's Tops" chart is assigned to the panjabi and kurta — their PDPs
  render the full size guide live.
- **Incident**: the VM/service restarted mid-Phase 4 and wiped the dev
  Postgres again (`/var/lib` is ephemeral — same as the Phase 3
  reboot). Re-provisioned from the repo in minutes (role + databases,
  migrate deploy incl. the Phase 4 migration, seed); no code lost.
  `pg_ctlcluster` is at `/usr/bin/pg_ctlcluster` (use the full path —
  bare `pg_ctlcluster` was not on PATH after the restart).

### Fixed during verification

- `resolveSizeChart` did not recognise a bare DB-shaped chart object
  (only `{headers, rows}`, a `size_chart` property, or a handle/id
  lookup) — `renderSizeChartTable` returned `""` for 3 of 6 new
  theme-engine tests. Now accepts objects with `measurements` + `sizes`.
- The E2E's conversion check looked for `data-in="39.4"`; range cells
  render `data-in="37.8–39.4"`. Check corrected, not the code.

## 0.4.0 — Phase 3A: Theme engine (2026-12-06)

### Built

- **Liquid renderer (§3A.2, §3A.4)**: `packages/theme-engine` — LiquidJS
  v10.31, server-side only, in-memory file map (no filesystem, network,
  env or DB access from Liquid). Global objects (shop, request, routes,
  localization, settings, linklists, template, content_for_header,
  content_for_layout, section, block, cart, customer, page_title,
  page_description, canonical_url) and page objects (product with
  variants/options/selected_or_first_available_variant/images/metafields,
  variant, collection, search, article, blog, page, order with `order.url`,
  gift_card); tags (render with short-name resolution + 10-level depth
  cap, section, form for contact/customer forms, paginate with a
  runtime-evaluated `by` value, capped for with limit/offset/reversed/
  forloop, if/unless/case/capture/assign/cycle/tablerow, layout no-op,
  content_for, style, schema, comment, raw, liquid, javascript
  developer-role only under CSP nonce, stylesheet); filters (asset_url,
  asset_img_url, image_url with width/crop, img_tag with srcset/lazy/
  width/height/alt, script_tag with an allow-list, stylesheet_tag,
  inline_asset_content, svg; money family formatting BDT from integer
  paisa, e.g. ৳1,250.00; escape/strip_html/truncate/upcase/downcase/
  handleize/replace/append/split/join/first/last/size/default/json/date
  defaulting Asia/Dhaka/url_encode/newline_to_br; plus/minus/times/
  divided_by/round/floor/ceil/abs/at_least/at_most; map/where/sort/uniq/
  reverse/concat; url_for/link_to/link_to_type/link_to_vendor; `t` with
  bn → en → key fallback; size_chart_table, variant_option_values,
  in_stock_label). Output escaped by default; `raw` marks output
  unescaped (the developer-role gate is enforced at edit time by the
  linter/save validation, not at render time). Limits enforced:
  512 KB/file, 200 ms/section, 2 s/page, 1,000 loop iterations,
  10 render depth. Verified LiquidJS API findings (MapFS `templates`
  mapping, `outputEscape` function form, `renderLimit`/`memoryLimit`,
  `Context.spawn()` sharing globals, 3-arg Tag constructors) are
  recorded in DECISIONS.md.
- **Section schema + template loader (§3A.5, §3A.6)**: all 26 setting
  types validated (label required except header/paragraph display
  settings, which carry content; id lowercase with underscores; default
  must match type — link_list accepts a menu handle string or an array;
  select/radio need options; range needs min < max; max_blocks required
  when blocks exist, max 50; presets required for addable sections;
  disabled_on/enabled_on honoured). Template JSON (sections map + order
  array) supports add/remove/reorder/hide (disabled kept in JSON)/
  duplicate; a template referencing a missing section type errors in
  the editor, skips the section on the storefront, and still renders
  the page.
- **Global settings + CSS variables (§3A.7)**: settings_schema.json
  groups validated; `settingsToCssVars` generates `--color-primary`,
  `--font-heading-family`, `--page-max-width`, `--button-radius`,
  `--scheme-<name>-*` etc. at render time; WCAG AA contrast check
  (4.5:1 text/bg, 3:1 button/bg) warns on failure. Colour schemes up
  to 5 (Light, Dark, Sale) as flat objects.
- **CSS/JS rules (§3A.8)**: assets/ only, loaded via stylesheet_tag/
  script_tag (defer by default); inline scripts developer-role only
  under nonce CSP; 300 KB/file, 1 MB total CSS; third-party scripts
  only from an allow-list (other domains blocked by CSP and reported
  in the editor). Sections register JS via
  `window.Storefront.registerSection(type, initFn)`; the platform runs
  it on load, on editor re-render and on removal (cleanup); one
  section's script error never stops others.
- **Theme linter (§3A.10)**: `lintTheme`/`lintLiquidSource` — Liquid
  syntax errors (strictFilters makes unknown filters a parse error),
  unknown tags/filters (static scan, comment/raw blocks skipped),
  JSON errors, missing schema fields, unused snippets, a11y warnings
  (img without alt, button without label, icon-only link,
  outline:none without :focus), hard-coded colours in CSS (warnings),
  file-name/size rules (CSS 300 KB/file, 1 MB total CSS; JS 300 KB/
  file), missing Bengali translations (warnings). Errors block
  publishing; warnings don't. **The default theme passes with ZERO
  errors** (47 engine tests, incl. the default-theme lint test).
- **Themes library, versioning, safe publishing (§3A.11)**: Prisma
  models `Theme`, `ThemeVersion`, `ThemePreviewToken`,
  `ThemeRenderLog`, `NotificationTemplate` (migration
  `20261206110000_phase3a_themes`). Service in
  `packages/db/src/themes.ts`: library list, create/duplicate/rename/
  archive/delete (never the live theme), save-as-version with diff
  summary, diff between versions, rollback (creates a new version,
  never deletes history), ZIP import/export with validation
  (structure, size, file types, schema, no forbidden files; a single
  top-level folder is stripped), preview tokens (7-day expiry),
  publish with the §3A.12 validation pass + test render of every
  template, render logging, auto-rollback (see DECISIONS.md for how
  it is measured). API routes under `/api/admin/themes/*` (list,
  detail, files, versions, diff, rollback, publish, validate,
  preview-token, download, duplicate, archive, notifications).
- **Visual theme editor + code editor (§3A.9, §3A.10)**: admin UI
  under `/admin/online-store` — themes library, visual editor
  (split view, section list with drag reorder, add picker, duplicate,
  hide/show, remove with 30-second undo, block management, per-type
  setting controls, global settings panel, template switcher, device
  preview 360/768/1440, EN/Bengali preview, 50-step undo/redo,
  10-second autosave, Saved/Saving/Unsaved indicator, publish with
  confirmation, shareable preview link), code editor (file tree,
  tabs, find/replace, preview before save, create/rename/duplicate/
  delete with reference blocking, theme check), versions page
  (history, diff view, rollback with confirmation), notifications
  templates page (Liquid templates, test render; sending not
  connected). Local dev CLI is OPTIONAL per spec — NOT implemented
  (see DECISIONS.md). Git integration out of scope (repo already in
  GitHub).
- **Default theme rebuilt as Liquid (§3A.3)**: all 23 sections
  rewritten/completed as real Liquid section files + 5 icon snippets
  (child agent, 2026-12-06), with schemas and presets, `card_badge_style`
  setting (pill/square/minimal, default pill) and scheme_light/
  scheme_dark/scheme_sale settings. Hero carousel uses global
  `settings.hero_slides` (image_handle resolved to an image object by
  the storefront wiring); `enabled_on` restrictions on
  template-specific sections; presets only on editor-addable sections;
  locale parity en↔bn (153 `t` keys); no hard-coded hex, no unused
  snippets.
- **Storefront wiring (hybrid rendering)**: home, collection and
  product pages first render their template sections through the
  Liquid engine using the LIVE theme's files from Postgres
  (`apps/storefront/src/lib/theme-render.ts` — section-handle
  resolution for collection/product settings, hero slide image
  resolution, `?preview_theme=<token>` draft preview, per-render
  logging + auto-rollback check on failure); any render failure falls
  back to the existing React sections. The React shell (header/footer)
  stays in place — Liquid layout sections are not rendered by the
  storefront yet. Checkout and account-security flows stay platform
  code (§3A.13). Theme assets served from `/theme-assets/*`.
  Email/SMS notification templates are Liquid templates in admin
  (same engine/objects); sending is not connected yet.
- **Tests + E2E**: 47 theme-engine tests (renderer subset, sandbox/
  limits, schema validation, template loader, linter incl. default
  theme zero errors, ZIP validation, scope builders, version diff,
  nested-locale `t` interpolation, all §3A.14 edge cases at engine
  level); 10 new db integration
  tests (themes service: create/version/save/publish-block/rollback/
  duplicate/delete/preview-token/auto-rollback/notification render).
  Totals: 148 core + 47 theme-engine + 35 db = 230 tests passing.
  `scripts/e2e-theme.mjs` — scripted acceptance (duplicate → edit
  section order + hero headline + primary colour + badge style →
  preview → publish → live reflects → broken Liquid blocks publish
  and live unchanged → linter zero errors → rollback → cleanup):
  28/28 passed against the production build. Regression: the Phase 3
  scripts still pass (storefront 36/36, catalogue 15/15).
  Production build green (route count grew with the new API routes
  and admin pages).

### Fixed (found by tests during 3A)

- LiquidJS `render`/`section` lookups append the `.liquid` extension
  themselves — the engine's path resolvers must not add it (double
  extension caused ENOENT).
- LiquidJS `Context.get()` takes a path array, not a string
  (`get("request")` silently looked up key `"r"`); paginate now
  passes `["request"]` / `[root]`.
- Section schemas: `header`/`paragraph` settings legitimately have
  no id/label (they carry `content`); the validator now allows that.
  `link_list` defaults may be a menu handle string.
- Linter filename rule rejected the spec's own required names
  (`settings_schema.json`, `en.default.json`, `gift_card.json`) —
  underscores and dots are now allowed.
- Linter filter scan matched `| square` inside `{% comment %}`
  blocks — comment/raw blocks are now blanked (line numbers kept).
- ZIP validation rejected valid exports: `exportThemeZip` wraps
  files in a top-level folder, which the validator now strips.
- `diffFiles` returns unchanged files too — the service now counts
  only changed files for version summaries.
- Publish validation flagged `<script type="application/ld+json">`
  as an inline script — JSON-LD data blocks are now exempt.
- Auto-rollback reverted to the version before the published
  snapshot, which can carry identical content — it now reverts to
  the newest version whose files actually differ from the live files.
- `saveThemeFiles` audit failed in tests: `AuditLog.userId` is a
  foreign key — the test actor user must exist (as in catalogue
  tests).
- Final verification (storefront E2E 32/36 → 36/36): the `t` filter
  only did flat locale lookups, but the real theme locale files are
  nested objects — `translate` now walks dotted paths (bn → en → key);
  LiquidJS passes named filter args as `[name, value]` tuples, so the
  `t` filter now collects them into vars; interpolation now accepts
  both `{{ count }}` and `{{count}}`. Home template: rail-new heading
  "New" → "New arrivals" and a best-sellers rail added, matching the
  Phase 3 storefront copy (the Liquid home had dropped it). Root
  layout now takes CSS variables + announcement copy from the LIVE
  theme's settings (Postgres), so publishing a new primary colour
  recolours the whole site; rendered sections also prepend a `:root`
  variables block so draft previews show their own colours.
- Production build failed at page-data collection: sharp's native
  binding cannot load when Next.js bundles `image-processing.ts`
  into a server chunk — sharp is now imported lazily inside
  `processImage` (dynamic import at call time; `serverExternalPackages:
  ["sharp"]` in next.config.ts alone did not help). Uploads still
  work (sharp loads fine from node_modules at runtime).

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

### Fixed (verification, 2026-12-06)
- **Cold-start DB probe race (real production bug):** `dbAvailable()` in
  `apps/storefront/src/lib/db-catalog.ts` set the probe timestamp before
  the probe finished, so every concurrent page render during the first
  (cold) Prisma probe got the stale cached `false` and fell back to seed
  data. The PDP's `generateMetadata` and page render race each other, so
  a product that only exists in the DB (e.g. one just created via the
  admin) 404'd on the first render after a server restart, while the PLP
  showed it. The probe is now a shared promise: concurrent callers wait
  for the in-flight probe, and the timestamp updates when the probe
  completes. Verified: cold-start PDP for the E2E product returns 200
  (was 404); catalogue E2E 15/15 on a freshly started server.
