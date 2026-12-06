#!/usr/bin/env node
/**
 * Scripted end-to-end check for Phase 8 Settings + Reporting + Carried
 * fixes (spec §13, §10, §12, §16). Playwright-free, same shape as
 * scripts/e2e-discounts.mjs.
 *
 * Against a FRESHLY STARTED production server (default http://localhost:3000)
 * — start it fresh before running, because the no-restart image-serving
 * check only means anything on a server that was already running:
 *   npm run build && npm start
 * then, in another shell:
 *   ADMIN_PASSWORD=$ADMIN_SEED_PASSWORD admin password> npx tsx --env-file=.env scripts/e2e-settings.mjs
 *
 * What it checks:
 *   1. Unauthenticated admin settings API rejects (401).
 *   2. Every settings section saves + validates + is audit-logged:
 *      store details, currency, catalogue, size charts, SEO, privacy,
 *      staff policy, backups, domains, import, checkout, tax,
 *      notifications, payments (COD fee), shipping rate, locations,
 *      legal pages (version history), redirects (incl. the 301 via
 *      middleware), staff invite + custom role, customer groups.
 *      Every section is also restored to its prior value afterwards.
 *   3. All 18 settings pages + dashboard + analytics + customers pages
 *      render for a signed-in admin.
 *   4. Sales report numbers match the DB with CSV export; the dashboard
 *      shows the real orders/revenue.
 *   5. An image uploaded while the server runs serves 200 WITHOUT a
 *      restart (the Phase 5 local-disk bug).
 *   6. A scheduled publish flips via POST /api/jobs/tick (JOB_TICK_KEY).
 *   7. Generate-missing-SKUs fills a blank SKU (preview count + generate
 *      + audit entry).
 *   8. Store-credit issue/use/refund moves the ledger balance correctly;
 *      over-use is rejected (422) and the balance is unchanged.
 *   9. Per-variant dimensions save and display on the product edit page.
 *
 * What this does NOT cover: clicking through the admin forms in a
 * browser (manual acceptance flow). The pages call the same routes and
 * server actions verified here.
 *
 * All E2E orders/products/customers/groups/locations/redirects/staff
 * created here are purged at the end and the settings are restored to
 * their prior values (unless E2E_KEEP=1).
 */
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";

const BASE = process.argv.find((a) => a.startsWith("http")) ?? "http://localhost:3000";
const EMAIL = process.env.ADMIN_EMAIL ?? "admin@store.local";
const PASSWORD = process.env.ADMIN_PASSWORD;
if (!PASSWORD) {
  console.error("Set ADMIN_PASSWORD (the seed admin password) before running.");
  process.exit(2);
}
const KEEP = process.env.E2E_KEEP === "1";

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function envValue(key) {
  const text = await readFile(join(process.cwd(), ".env"), "utf-8").catch(() => "");
  const m = text.match(new RegExp(`^${key}="([^"]*)"`, "m")) ?? text.match(new RegExp(`^${key}=([^\n]*)`, "m"));
  return m ? m[1].trim() : "";
}

async function login(email, password) {
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`);
  const { csrfToken } = await csrfRes.json();
  const csrfCookie = (csrfRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const loginRes = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: csrfCookie },
    body: new URLSearchParams({ csrfToken, email, password }),
    redirect: "manual",
  });
  const sessionCookie = (loginRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  return { Cookie: sessionCookie };
}

function checkoutBody(variantId, quantity, overrides = {}) {
  const k = Math.random().toString(36).slice(2, 8);
  return {
    lines: [{ variantId, quantity }],
    customer: { email: `e2e-settings-${k}@example.com`, firstName: "E2E", lastName: "Settings", phone: "01712345678" },
    shippingAddress: {
      fullName: "E2E Settings",
      phone: "01712 345678",
      addressLine1: "House 1, Road 2, Dhanmondi",
      district: "Dhaka",
      division: "Dhaka",
      postalCode: "1205",
    },
    shippingMethod: "standard",
    paymentMethod: "cod",
    idempotencyKey: `e2e-settings-${k}-${Date.now()}`,
    ...overrides,
  };
}

/** 1x1 transparent PNG, base64. */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function main() {
  const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
  process.chdir(join(REPO_ROOT, "apps/storefront"));
  const DATABASE_URL = await envValue("DATABASE_URL");
  if (!DATABASE_URL) throw new Error("DATABASE_URL not found in apps/storefront/.env");
  const JOB_TICK_KEY = await envValue("JOB_TICK_KEY");
  if (!JOB_TICK_KEY) throw new Error("JOB_TICK_KEY not found in apps/storefront/.env");
  process.env.DATABASE_URL = DATABASE_URL;
  process.env.ENCRYPTION_KEY = (await envValue("ENCRYPTION_KEY")) || Buffer.alloc(32, 7).toString("hex");

  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const { createProduct } = await import("@ecommerce/db/catalogue");
  const { setPaymentGateway, getPaymentSettings } = await import("@ecommerce/db/settings");
  const { issueStoreCredit } = await import("@ecommerce/db/store-credit");

  const admin = await prisma.user.findUnique({ where: { email: EMAIL }, select: { id: true } });
  if (!admin) throw new Error(`Seed admin user ${EMAIL} not found — run db:seed first.`);
  const ACTOR = { id: admin.id, email: EMAIL, role: "Owner" };

  const createdOrderIds = [];
  const createdProductIds = [];
  const createdCustomerIds = [];
  const createdLocationIds = [];
  const createdRedirectIds = [];
  const createdGroupIds = [];
  const createdStaffIds = [];
  const createdRoleIds = [];
  const restoredSettings = [];
  const gatewayBefore = {};
  let uploadedPath = null;

  const auth = await login(EMAIL, PASSWORD);

  async function adminApi(path, { method = "GET", body = undefined, headers = {} } = {}) {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    return { res, json };
  }
  async function adminPage(path) {
    const res = await fetch(`${BASE}${path}`, { headers: auth, redirect: "manual" });
    const text = await res.text();
    return { res, text };
  }
  /** Save a settings key via the API, verify it reads back, restore it. */
  async function saveRestore(key, patch, restore, verify) {
    const before = (await adminApi(`/api/admin/settings/${key}`, { headers: auth })).json.value;
    const { res, json } = await adminApi(`/api/admin/settings/${key}`, { method: "PATCH", body: patch, headers: auth });
    if (res.status !== 200) throw new Error(`PATCH ${key} failed (${res.status}): ${JSON.stringify(json)}`);
    const after = (await adminApi(`/api/admin/settings/${key}`, { headers: auth })).json.value;
    const ok = verify(after, before);
    check(`settings: ${key} saves + reads back`, ok, JSON.stringify(patch));
    restoredSettings.push([key, restore ?? before]);
    return { before, after };
  }
  async function restoreAllSettings() {
    for (const [key, value] of restoredSettings) {
      await adminApi(`/api/admin/settings/${key}`, { method: "PATCH", body: value, headers: auth });
    }
  }

  try {
    // --- 0. Setup: enable COD, create the test product ------------------
    const before = await getPaymentSettings();
    gatewayBefore.cod = before.cod ?? {};
    await setPaymentGateway("cod", { enabled: true, testMode: false }, ACTOR);

    const k = Date.now().toString(36);
    const product = await createProduct(
      {
        title: "E2E Settings Tee",
        handle: `e2e-settings-tee-${k}`,
        status: "active",
        optionNames: ["Size"],
        optionValues: { Size: [{ value: "M", swatchHex: null, order: 0 }] },
        variants: [
          {
            variantKey: "Size=M",
            optionValues: { Size: "M" },
            sku: `E2E-SET-TEE-${k}`.slice(0, 32),
            pricePaisa: 100000, // ৳1,000
            compareAtPaisa: null,
            barcode: null,
            weightGrams: 180,
            lengthCm: 30,
            widthCm: 22.5,
            heightCm: 2,
            stock: 100,
            status: "active",
          },
        ],
        images: [{ url: "https://example.com/test.jpg", altText: "Test product", width: 800, height: 800, fileSize: 1000, sortOrder: 0 }],
      },
      ACTOR,
    );
    createdProductIds.push(product.id);
    const variant = await prisma.variant.findFirst({ where: { productId: product.id }, select: { id: true, sku: true } });
    if (!variant) throw new Error("Test product variant not found.");

    // --- 1. Unauthenticated admin settings API rejects -------------------
    {
      const res = await fetch(`${BASE}/api/admin/settings/store_details`);
      check("settings API rejects unauthenticated requests (401)", res.status === 401, `got ${res.status}`);
    }

    // --- 2. Every settings section saves + validates --------------------
    await saveRestore("store_details", { email: "e2e@rarehaul.store" }, null, (a) => a.email === "e2e@rarehaul.store");
    {
      const { res } = await adminApi("/api/admin/settings/store_details", { method: "PATCH", body: { email: "not-an-email" }, headers: auth });
      check("settings: store_details rejects a bad email (422)", res.status === 422, `got ${res.status}`);
    }
    await saveRestore("currency", { decimalPlaces: 0 }, null, (a) => a.decimalPlaces === 0);
    {
      const { res } = await adminApi("/api/admin/settings/currency", { method: "PATCH", body: { decimalPlaces: 5 }, headers: auth });
      check("settings: currency rejects decimalPlaces 5 (422)", res.status === 422, `got ${res.status}`);
    }
    await saveRestore("catalogue", { defaultVariantLimit: 300 }, null, (a) => a.defaultVariantLimit === 300);
    {
      const { res } = await adminApi("/api/admin/settings/catalogue", { method: "PATCH", body: { defaultVariantLimit: 0 }, headers: auth });
      check("settings: catalogue rejects variant limit 0 (422)", res.status === 422, `got ${res.status}`);
    }
    await saveRestore("size_charts", { defaultUnit: "in" }, null, (a) => a.defaultUnit === "in");
    {
      const { res } = await adminApi("/api/admin/settings/size_charts", { method: "PATCH", body: { defaultUnit: "cm2" }, headers: auth });
      check("settings: size_charts rejects an unknown unit (422)", res.status === 422, `got ${res.status}`);
    }
    await saveRestore("seo", { analyticsId: "G-E2E123" }, null, (a) => a.analyticsId === "G-E2E123");
    await saveRestore("privacy", { dataRetentionDays: 180 }, null, (a) => a.dataRetentionDays === 180);
    {
      const { res } = await adminApi("/api/admin/settings/privacy", { method: "PATCH", body: { dataRetentionDays: -1 }, headers: auth });
      check("settings: privacy rejects negative retention (422)", res.status === 422, `got ${res.status}`);
    }
    await saveRestore("staff", { enforce2faOwnerAdmin: true }, null, (a) => a.enforce2faOwnerAdmin === true);
    await saveRestore("backups", { retentionDays: 60 }, null, (a) => a.retentionDays === 60);
    await saveRestore("domains", { httpsEnforced: false }, null, (a) => a.httpsEnforced === false);
    await saveRestore("import", { markupPct: 12.5 }, null, (a) => a.markupPct === 12.5);
    {
      const { res } = await adminApi("/api/admin/settings/import", { method: "PATCH", body: { crawlerContact: "not-an-email" }, headers: auth });
      check("settings: import rejects a bad crawler contact (422)", res.status === 422, `got ${res.status}`);
    }
    await saveRestore("checkout", { minOrderPaisa: 5000 }, null, (a) => a.minOrderPaisa === 5000);
    {
      const { res } = await adminApi("/api/admin/settings/checkout", { method: "PATCH", body: { maxQtyPerItem: 0 }, headers: auth });
      check("settings: checkout rejects maxQtyPerItem 0 (422)", res.status === 422, `got ${res.status}`);
    }
    await saveRestore("tax", { vatRateBps: 1500 }, null, (a) => a.vatRateBps === 1500);
    {
      const { res } = await adminApi("/api/admin/settings/tax", { method: "PATCH", body: { vatRateBps: 10001 }, headers: auth });
      check("settings: tax rejects VAT above 100% (422)", res.status === 422, `got ${res.status}`);
    }
    await saveRestore("notifications", { senderName: "Rarehaul E2E" }, null, (a) => a.senderName === "Rarehaul E2E");
    {
      const { res, json } = await adminApi("/api/admin/settings/discounts", { headers: auth });
      check("settings: discounts section reads (owned by the discounts workstream)", res.status === 200 && json.value != null, `got ${res.status}`);
    }

    // Payments: COD fee via the gateway route (Owner-only).
    {
      const feeBefore = before.cod?.codFeePaisa ?? 0;
      const { res } = await adminApi("/api/admin/settings/payments/cod", { method: "PATCH", body: { codFeePaisa: 5000 }, headers: auth });
      const after = await getPaymentSettings();
      check("settings: payments COD fee saves", res.status === 200 && after.cod?.codFeePaisa === 5000, `got ${res.status}`);
      const bad = await adminApi("/api/admin/settings/payments/not-a-gateway", { method: "PATCH", body: { enabled: true }, headers: auth });
      check("settings: payments rejects an unknown gateway (422)", bad.res.status === 422, `got ${bad.res.status}`);
      await setPaymentGateway("cod", { codFeePaisa: feeBefore }, ACTOR);
    }

    // Shipping: patch one existing rate, then restore.
    {
      const rate = await prisma.shippingRate.findFirst({ select: { id: true, flatPaisa: true } });
      if (!rate) throw new Error("No shipping rate found to patch — run db:seed first.");
      const { res } = await adminApi(`/api/admin/settings/shipping/rates/${rate.id}`, {
        method: "PATCH", body: { flatPaisa: (rate.flatPaisa ?? 0) + 100 }, headers: auth,
      });
      const after = await prisma.shippingRate.findUnique({ where: { id: rate.id }, select: { flatPaisa: true } });
      check("settings: shipping rate saves", res.status === 200 && after?.flatPaisa === (rate.flatPaisa ?? 0) + 100, `got ${res.status}`);
      await adminApi(`/api/admin/settings/shipping/rates/${rate.id}`, { method: "PATCH", body: { flatPaisa: rate.flatPaisa }, headers: auth });
    }

    // Locations: create + rename + deactivate.
    {
      const { res, json } = await adminApi("/api/admin/locations", { method: "POST", body: { name: "E2E Warehouse", address: "Dhaka" }, headers: auth });
      check("settings: location creates (201)", res.status === 201 && json.location?.id, `got ${res.status}`);
      const locId = json.location.id;
      createdLocationIds.push(locId);
      const renamed = await adminApi(`/api/admin/locations/${locId}`, { method: "PATCH", body: { name: "E2E Warehouse Renamed" }, headers: auth });
      check("settings: location renames", renamed.res.status === 200 && renamed.json.location?.name === "E2E Warehouse Renamed", `got ${renamed.res.status}`);
      const deactivated = await adminApi(`/api/admin/locations/${locId}`, { method: "PATCH", body: { isActive: false }, headers: auth });
      check("settings: location deactivates", deactivated.res.status === 200 && deactivated.json.location?.isActive === false, `got ${deactivated.res.status}`);
    }

    // Legal pages: save bumps the version, history keeps the old one.
    // (Two saves: the first save of a never-saved page has no prior
    // snapshot, so the second save is what creates version history.)
    let legalVersion = 0;
    {
      const beforePage = await adminApi("/api/admin/legal/privacy", { headers: auth });
      legalVersion = beforePage.json.page?.version ?? 0;
      const body = `<p>E2E privacy v${legalVersion + 1} — ${new Date().toISOString()}</p>`;
      const { res, json } = await adminApi("/api/admin/legal/privacy", { method: "PATCH", body: { title: "Privacy Policy", bodyHtml: body }, headers: auth });
      check("settings: legal page saves + version bumps", res.status === 200 && json.page?.version === legalVersion + 1, `got ${res.status}, version ${json.page?.version}`);
      const body2 = `<p>E2E privacy v${legalVersion + 2} — ${new Date().toISOString()}</p>`;
      const second = await adminApi("/api/admin/legal/privacy", { method: "PATCH", body: { title: "Privacy Policy", bodyHtml: body2 }, headers: auth });
      check("settings: second legal save bumps again", second.res.status === 200 && second.json.page?.version === legalVersion + 2, `got ${second.res.status}`);
      const versions = await adminApi("/api/admin/legal/privacy", { headers: auth });
      check("settings: legal version history keeps the old version", versions.json.versions?.length >= 1, `${versions.json.versions?.length ?? 0} versions`);
      // Restore the previous content as a new version (history is never rewritten).
      const restored = await adminApi("/api/admin/legal/privacy", { method: "POST", body: { version: legalVersion + 1 }, headers: auth });
      check("settings: legal restore writes a new version", restored.res.status === 200 && restored.json.page?.version === legalVersion + 3, `got ${restored.res.status}`);
      // Leave the page with its pre-test content (as another new version).
      await adminApi("/api/admin/legal/privacy", {
        method: "PATCH",
        body: { title: beforePage.json.page?.title ?? "Privacy Policy", bodyHtml: beforePage.json.page?.bodyHtml ?? "" },
        headers: auth,
      });
    }

    // Redirects: create + lookup + the 301 via middleware + delete.
    {
      const fromPath = `/e2e-old-${k}`;
      const { res, json } = await adminApi("/api/admin/redirects", { method: "POST", body: { fromPath, toPath: "/products" }, headers: auth });
      check("settings: redirect creates (201)", res.status === 201 && json.redirect?.id, `got ${res.status}`);
      createdRedirectIds.push(json.redirect.id);
      const lookup = await fetch(`${BASE}/api/redirects/lookup?path=${encodeURIComponent(fromPath)}`);
      const lookupJson = await lookup.json();
      check("settings: redirect lookup returns the target", lookupJson.toPath === "/products", JSON.stringify(lookupJson));
      const hit = await fetch(`${BASE}${fromPath}`, { redirect: "manual" });
      check("settings: redirect 301s through middleware", hit.status === 301, `got ${hit.status}`);
      const deleted = await adminApi(`/api/admin/redirects/${json.redirect.id}`, { method: "DELETE", headers: auth });
      check("settings: redirect deletes", deleted.res.status === 200, `got ${deleted.res.status}`);
      createdRedirectIds.pop();
    }

    // Staff: invite + custom role (service layer — the page calls the same actions).
    {
      const { inviteStaff, listStaff, createCustomRole, deleteCustomRole } = await import("@ecommerce/db/staff");
      const staffEmail = `e2e-staff-${k}@example.com`;
      const invited = await inviteStaff({ email: staffEmail, role: "Support", tempPassword: "E2eTempPass123" }, ACTOR);
      createdStaffIds.push(invited.id);
      const staff = await listStaff();
      check("settings: staff invite creates a user", staff.some((s) => s.email === staffEmail), `${staff.length} staff`);
      const role = await createCustomRole({ name: `E2E Role ${k}`, permissions: ["orders.view"] }, ACTOR);
      createdRoleIds.push(role.id);
      const roles = await listStaff().then(() => import("@ecommerce/db/staff")).then((m) => m.listCustomRoles());
      check("settings: custom role creates", roles.some((r) => r.id === role.id), `${roles.length} roles`);
      await deleteCustomRole(role.id, ACTOR);
      createdRoleIds.pop();
    }

    // Customer groups: create + rename + deactivate.
    let groupId = null;
    {
      const { res, json } = await adminApi("/api/admin/customer-groups", { method: "POST", body: { name: `E2E Group ${k}` }, headers: auth });
      check("settings: customer group creates (201)", res.status === 201 && json.group?.id, `got ${res.status}`);
      groupId = json.group.id;
      createdGroupIds.push(groupId);
      const renamed = await adminApi(`/api/admin/customer-groups/${groupId}`, { method: "PATCH", body: { name: `E2E Group ${k} Renamed` }, headers: auth });
      check("settings: customer group renames", renamed.res.status === 200 && renamed.json.group?.name.endsWith("Renamed"), `got ${renamed.res.status}`);
      // Deactivation is checked after the assignment in §8 — a customer
      // can only be assigned to an active group.
    }

    // Audit log: the saves above must be recorded.
    {
      const since = new Date(Date.now() - 30 * 60 * 1000);
      const entries = await prisma.auditLog.findMany({
        where: { entity: "StoreSetting", action: "settings.update", createdAt: { gte: since } },
        select: { entityId: true },
      });
      const keys = new Set(entries.map((e) => e.entityId));
      const expected = ["store_details", "currency", "catalogue", "size_charts", "seo", "privacy", "staff", "backups", "domains", "import", "checkout", "tax", "notifications"];
      check("settings: every section save appears in the audit log", expected.every((x) => keys.has(x)), `logged: ${[...keys].sort().join(", ")}`);
    }

    // --- 3. Pages render --------------------------------------------------
    for (const p of [
      "/admin/settings/store", "/admin/settings/currency", "/admin/settings/locations",
      "/admin/settings/shipping", "/admin/settings/taxes", "/admin/settings/payments",
      "/admin/settings/checkout", "/admin/settings/notifications", "/admin/settings/staff",
      "/admin/settings/catalogue", "/admin/settings/size-charts", "/admin/settings/import-sources",
      "/admin/settings/online-store", "/admin/settings/legal", "/admin/settings/seo",
      "/admin/settings/domains", "/admin/settings/data", "/admin/settings/backups",
      "/admin", "/admin/analytics", "/admin/customers",
    ]) {
      const { res } = await adminPage(p);
      check(`page renders: ${p}`, res.status === 200, `got ${res.status}`);
    }

    // --- 4. Sales report + dashboard (real orders) ------------------------
    let orderTotal = 0;
    let orderNumbers = [];
    {
      for (const qty of [2, 1]) {
        const body = checkoutBody(variant.id, qty);
        const { res, json } = await fetch(`${BASE}/api/checkout`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        }).then(async (r) => ({ res: r, json: await r.json().catch(() => ({})) }));
        if (res.status !== 201 && res.status !== 200) throw new Error(`Checkout failed (${res.status}): ${JSON.stringify(json)}`);
        const order = await prisma.order.findUnique({ where: { orderNumber: json.orderNumber }, select: { id: true, totalPaisa: true, customerId: true } });
        createdOrderIds.push(order.id);
        if (order.customerId) createdCustomerIds.push(order.customerId);
        orderTotal += order.totalPaisa;
        orderNumbers.push(json.orderNumber);
      }
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      const { res, json } = await adminApi(`/api/admin/reports/sales?from=${today}&to=${today}`, { headers: auth });
      const report = json.report ?? {};
      const dbRevenue = await prisma.order.aggregate({
        where: { status: { not: "cancelled" }, createdAt: { gte: new Date(`${today}T00:00:00+06:00`), lte: new Date(`${today}T23:59:59.999+06:00`) } },
        _sum: { totalPaisa: true }, _count: { _all: true },
      });
      check(
        "reporting: sales report revenue + order count match the DB",
        res.status === 200 && report.revenuePaisa === dbRevenue._sum.totalPaisa && report.orders === dbRevenue._count._all,
        `api ${report.revenuePaisa}/${report.orders} vs db ${dbRevenue._sum.totalPaisa}/${dbRevenue._count._all}`,
      );
      check("reporting: report includes the E2E orders", report.revenuePaisa >= orderTotal, `revenue ${report.revenuePaisa}, e2e total ${orderTotal}`);
      const csvRes = await fetch(`${BASE}/api/admin/reports/sales.csv?from=${today}&to=${today}`, { headers: auth });
      const csv = await csvRes.text();
      check("reporting: CSV export contains the revenue", csvRes.status === 200 && csv.includes(String(report.revenuePaisa)), `csv ${csvRes.status}`);
      const dash = await adminPage("/admin");
      check(
        "dashboard: shows the real order numbers",
        dash.res.status === 200 && orderNumbers.every((n) => dash.text.includes(n)),
        `orders ${orderNumbers.join(", ")}`,
      );
      const analytics = await adminPage(`/admin/analytics?from=${today}&to=${today}`);
      check("analytics: shows the real revenue", analytics.res.status === 200 && analytics.text.replace(/,/g, "").includes(String(Math.floor(report.revenuePaisa / 100))), `revenue ${report.revenuePaisa}`);
    }

    // --- 5. Image upload serves 200 without restart ----------------------
    // Uploads require >= 800x800 px, so generate a real 800x800 PNG.
    {
      const sharp = (await import("sharp")).default;
      const png = await sharp({ create: { width: 800, height: 800, channels: 3, background: { r: 37, g: 99, b: 235 } } }).png().toBuffer();
      const form = new FormData();
      form.append("files", new Blob([png], { type: "image/png" }), "e2e-settings.png");
      const uploadRes = await fetch(`${BASE}/api/admin/uploads`, { method: "POST", headers: auth, body: form });
      const uploadJson = await uploadRes.json().catch(() => ({}));
      const url = uploadJson.results?.[0]?.url;
      check("uploads: image uploads while the server runs", uploadRes.status === 200 && typeof url === "string", `got ${uploadRes.status}: ${JSON.stringify(uploadJson).slice(0, 200)}`);
      if (url) {
        uploadedPath = url;
        const fetchRes = await fetch(`${BASE}${url}`);
        check("uploads: uploaded image serves 200 WITHOUT a restart", fetchRes.status === 200, `got ${fetchRes.status} for ${url}`);
        const bad = await fetch(`${BASE}/uploads/../.env`);
        check("uploads: path traversal is blocked", bad.status === 404, `got ${bad.status}`);
      }
    }

    // --- 6. Scheduled publish flips via tick ------------------------------
    {
      const due = new Date(Date.now() - 60_000).toISOString();
      const sched = await createProduct(
        {
          title: "E2E Scheduled Tee",
          handle: `e2e-scheduled-tee-${k}`,
          status: "draft",
          scheduledPublishAt: due,
          optionNames: ["Size"],
          optionValues: { Size: [{ value: "M", swatchHex: null, order: 0 }] },
          variants: [{
            variantKey: "Size=M", optionValues: { Size: "M" }, sku: `E2E-SCHED-${k}`.slice(0, 32),
            pricePaisa: 100000, compareAtPaisa: null, barcode: null, weightGrams: 180, stock: 10, status: "active",
          }],
          images: [{ url: "https://example.com/test.jpg", altText: "Test product", width: 800, height: 800, fileSize: 1000, sortOrder: 0 }],
        },
        ACTOR,
      );
      createdProductIds.push(sched.id);
      const beforeStatus = await prisma.product.findUnique({ where: { id: sched.id }, select: { status: true, scheduledPublishAt: true } });
      check("scheduled publish: product is a draft with a due date", beforeStatus?.status === "draft" && beforeStatus?.scheduledPublishAt != null, JSON.stringify(beforeStatus));
      const tickRes = await fetch(`${BASE}/api/jobs/tick`, { headers: { "x-rarehaul-job-key": JOB_TICK_KEY } });
      const tickJson = await tickRes.json().catch(() => ({}));
      const afterStatus = await prisma.product.findUnique({ where: { id: sched.id }, select: { status: true } });
      check("scheduled publish: tick flips it to active", tickRes.status === 200 && afterStatus?.status === "active", `tick ${tickRes.status} ${JSON.stringify(tickJson)}, status ${afterStatus?.status}`);
      const noKey = await fetch(`${BASE}/api/jobs/tick`);
      check("scheduled publish: tick without a key is rejected (401)", noKey.status === 401, `got ${noKey.status}`);
    }

    // --- 7. Generate missing SKUs -----------------------------------------
    {
      await prisma.variant.update({ where: { id: variant.id }, data: { sku: "" } });
      const preview = await adminApi(`/api/admin/products/generate-skus?productIds=${product.id}`, { headers: auth });
      check("generate SKUs: preview counts the blank SKU", preview.res.status === 200 && preview.json.missing === 1, `got ${JSON.stringify(preview.json)}`);
      const gen = await adminApi("/api/admin/products/generate-skus", { method: "POST", body: { productIds: [product.id] }, headers: auth });
      const filled = await prisma.variant.findUnique({ where: { id: variant.id }, select: { sku: true } });
      check("generate SKUs: blank SKU is filled", gen.res.status === 200 && gen.json.generated >= 1 && filled?.sku?.length > 0, `sku now ${filled?.sku}`);
      const audit = await prisma.auditLog.findFirst({ where: { entity: "Product", entityId: product.id, action: "product.generate_skus" } });
      check("generate SKUs: audit entry written", !!audit, audit ? "found" : "missing");
    }

    // --- 8. Store credit ledger -------------------------------------------
    {
      const customerId = createdCustomerIds[0];
      if (!customerId) throw new Error("No customer from the E2E orders — cannot test store credit.");
      // Assign the customer to the E2E group first (group management end-to-end),
      // then deactivate the group — assignment requires an active group.
      const assigned = await adminApi(`/api/admin/customers/${customerId}/group`, { method: "PATCH", body: { groupId }, headers: auth });
      const assignedRow = await prisma.customer.findUnique({ where: { id: customerId }, select: { groupId: true } });
      check("customer groups: assign a customer to a group", assigned.res.status === 200 && assignedRow?.groupId === groupId, `got ${assigned.res.status}`);
      const deactivated = await adminApi(`/api/admin/customer-groups/${groupId}`, { method: "PATCH", body: { isActive: false }, headers: auth });
      check("settings: customer group deactivates", deactivated.res.status === 200 && deactivated.json.group?.isActive === false, `got ${deactivated.res.status}`);
      const issue = await adminApi(`/api/admin/customers/${customerId}/credit`, { method: "POST", body: { kind: "issue", amountPaisa: 50000, note: "E2E issue" }, headers: auth });
      check("store credit: issue ৳500", issue.res.status === 200 && issue.json.balancePaisa === 50000, `got ${issue.res.status}: ${JSON.stringify(issue.json)}`);
      const use = await adminApi(`/api/admin/customers/${customerId}/credit`, { method: "POST", body: { kind: "use", amountPaisa: 20000, note: "E2E use" }, headers: auth });
      check("store credit: use ৳200 leaves ৳300", use.res.status === 200 && use.json.balancePaisa === 30000, `got ${use.res.status}`);
      const over = await adminApi(`/api/admin/customers/${customerId}/credit`, { method: "POST", body: { kind: "use", amountPaisa: 30001, note: "E2E over-use" }, headers: auth });
      const still = await prisma.customer.findUnique({ where: { id: customerId }, select: { storeCreditBalancePaisa: true } });
      check("store credit: over-use rejected (422), balance unchanged", over.res.status === 422 && still?.storeCreditBalancePaisa === 30000, `got ${over.res.status}, balance ${still?.storeCreditBalancePaisa}`);
      const refund = await adminApi(`/api/admin/customers/${customerId}/credit`, { method: "POST", body: { kind: "refund", amountPaisa: 10000, note: "E2E refund" }, headers: auth });
      check("store credit: refund ৳100 leaves ৳400", refund.res.status === 200 && refund.json.balancePaisa === 40000, `got ${refund.res.status}`);
      const ledger = await adminApi(`/api/admin/customers/${customerId}/credit`, { headers: auth });
      check("store credit: ledger lists issue/use/refund", ledger.res.status === 200 && ledger.json.ledger?.length === 3, `${ledger.json.ledger?.length ?? 0} entries`);
      // Return with store credit writes to the ledger (service-level).
      const order = await prisma.order.findFirst({ where: { id: createdOrderIds[0] }, select: { id: true, lines: { select: { id: true }, take: 1 } } });
      await prisma.order.update({ where: { id: order.id }, data: { status: "delivered" } });
      const { requestReturn, receiveReturn } = await import("@ecommerce/db/orders");
      const ret = await requestReturn(order.id, { lines: [{ orderLineId: order.lines[0].id, quantity: 1 }], reason: "E2E return" }, ACTOR);
      await receiveReturn(ret.id, ACTOR, { restock: true, storeCreditPaisa: 25000 });
      const afterReturn = await prisma.customer.findUnique({ where: { id: customerId }, select: { storeCreditBalancePaisa: true } });
      check("store credit: return with credit issues to the ledger", afterReturn?.storeCreditBalancePaisa === 65000, `balance ${afterReturn?.storeCreditBalancePaisa}`);
      void issueStoreCredit;
    }

    // --- 9. Per-variant dimensions save + display -------------------------
    {
      const stored = await prisma.variant.findUnique({ where: { id: variant.id }, select: { lengthCm: true, widthCm: true, heightCm: true } });
      check("dimensions: stored on the variant (30 × 22.5 × 2 cm)", stored?.lengthCm === 30 && stored?.widthCm === 22.5 && stored?.heightCm === 2, JSON.stringify(stored));
      const edit = await adminPage(`/admin/products/${product.id}`);
      check(
        "dimensions: edit page shows the L/W/H inputs with the values",
        edit.res.status === 200 && edit.text.includes("Length in cm") && edit.text.includes('value="30"') && edit.text.includes('value="22.5"'),
        `got ${edit.res.status}`,
      );
    }
  } finally {
    if (!KEEP) {
      // Restore settings first so the store is left as found.
      await restoreAllSettings().catch((e) => console.error("restore settings failed:", e));
      await setPaymentGateway("cod", { enabled: gatewayBefore.cod?.enabled ?? false, testMode: gatewayBefore.cod?.testMode ?? false, codFeePaisa: gatewayBefore.cod?.codFeePaisa ?? 0 }, ACTOR).catch(() => {});
      for (const id of createdOrderIds) {
        await prisma.orderLine.deleteMany({ where: { orderId: id } }).catch(() => {});
        await prisma.order.delete({ where: { id } }).catch(() => {});
      }
      for (const id of createdProductIds) {
        await prisma.variant.deleteMany({ where: { productId: id } }).catch(() => {});
        await prisma.product.delete({ where: { id } }).catch(() => {});
      }
      for (const id of createdCustomerIds) {
        await prisma.customer.delete({ where: { id } }).catch(() => {});
      }
      for (const id of createdLocationIds) {
        await prisma.location.delete({ where: { id } }).catch(() => {});
      }
      for (const id of createdRedirectIds) {
        await prisma.redirect.delete({ where: { id } }).catch(() => {});
      }
      for (const id of createdGroupIds) {
        await prisma.customerGroup.delete({ where: { id } }).catch(() => {});
      }
      for (const id of createdStaffIds) {
        await prisma.user.delete({ where: { id } }).catch(() => {});
      }
      for (const id of createdRoleIds) {
        await prisma.customRole.delete({ where: { id } }).catch(() => {});
      }
      if (uploadedPath) {
        const fs = await import("node:fs/promises");
        await fs.unlink(join(process.cwd(), "public", uploadedPath.replace(/^\/uploads\//, "uploads/").replace(/^uploads\//, ""))).catch(() => {});
      }
    } else {
      console.log("E2E_KEEP=1 — created records were NOT purged.");
    }
    await prisma.$disconnect();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) {
    console.log("Failed:");
    for (const f of failed) console.log(`  - ${f.name}${f.detail ? ` — ${f.detail}` : ""}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
