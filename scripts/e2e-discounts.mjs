#!/usr/bin/env node
/**
 * Scripted end-to-end check for Phase 8 discounts (spec §11/§15).
 * Playwright-free, same shape as scripts/e2e-checkout.mjs.
 *
 * Against a FRESHLY STARTED production server (default http://localhost:3000)
 * — start it fresh before running, because cold-start behaviour only
 * shows on a fresh server:
 *   npm run build && npm start
 * then, in another shell:
 *   ADMIN_PASSWORD=$ADMIN_SEED_PASSWORD admin password> npx tsx --env-file=.env scripts/e2e-discounts.mjs
 *
 * What it checks:
 *   1. Unauthenticated admin discounts API rejects (401).
 *   2. Admin API creates a percentage code (201); a duplicate code in
 *      different case is rejected (422).
 *   3. An automatic 5% discount applies without a code; a code + the
 *      automatic discount stack (one code + automatic, the default).
 *   4. Checkout with the code: the order total is reduced correctly and
 *      the order stores the code, discount total and per-line discounts.
 *   5. Usage limits: total (1) and per-customer (1) enforced — the
 *      second order fails with the exact message.
 *   6. First-order-only: the second order for the same email fails with
 *      the exact message.
 *   7. An expired code and an unknown code are rejected with the exact
 *      message: "This code is not valid for your order."
 *   8. A discount larger than the order is clamped at zero (total 0,
 *      never negative) with a free-shipping automatic discount.
 *   9. A free-shipping code zeroes the shipping line.
 *  10. Buy 2 get 1: the cheapest unit is free.
 *  11. Usage view lists the orders; delete is blocked for a used
 *      discount (422) and works for an unused one; disable works.
 *  12. The invoice PDF for a discounted order contains the code.
 *  13. The automated Sale collection (/collections/sale) lists a product
 *      with a compare-at price and the sale badge.
 *  14. The admin discounts page renders for a signed-in admin.
 *
 * What this does NOT cover: clicking through the admin discount form,
 * the bag coupon field and the checkout coupon field in a browser
 * (manual acceptance flow). The pages call the same routes and server
 * actions verified here.
 *
 * All E2E orders/products/customers/discounts created here are purged
 * at the end and the gateway settings are restored to their prior values.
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
const INVALID = "This code is not valid for your order.";

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/** Read a KEY=value line from the storefront .env (JOB_TICK_KEY lives there). */
async function envValue(key) {
  const text = await readFile(join(process.cwd(), ".env"), "utf-8").catch(() => "");
  const m = text.match(new RegExp(`^${key}="([^"]*)"`, "m")) ?? text.match(new RegExp(`^${key}=([^\\n]*)`, "m"));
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
    customer: { email: `e2e-discount-${k}@example.com`, firstName: "E2E", lastName: "Buyer", phone: "01712345678" },
    shippingAddress: {
      fullName: "E2E Buyer",
      phone: "01712 345678",
      addressLine1: "House 1, Road 2, Dhanmondi",
      district: "Dhaka",
      division: "Dhaka",
      postalCode: "1205",
    },
    shippingMethod: "standard",
    paymentMethod: "cod",
    idempotencyKey: `e2e-${k}-${Date.now()}`,
    ...overrides,
  };
}

async function postCheckout(body, headers = {}) {
  const res = await fetch(`${BASE}/api/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { res, json };
}

async function main() {
  const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
  process.chdir(join(REPO_ROOT, "apps/storefront"));
  const DATABASE_URL = await envValue("DATABASE_URL");
  if (!DATABASE_URL) throw new Error("DATABASE_URL not found in apps/storefront/.env");
  process.env.DATABASE_URL = DATABASE_URL;
  process.env.ENCRYPTION_KEY = (await envValue("ENCRYPTION_KEY")) || Buffer.alloc(32, 7).toString("hex");

  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const { createProduct } = await import("@ecommerce/db/catalogue");
  const { setPaymentGateway, getPaymentSettings } = await import("@ecommerce/db/settings");

  const admin = await prisma.user.findUnique({ where: { email: EMAIL }, select: { id: true } });
  if (!admin) throw new Error(`Seed admin user ${EMAIL} not found — run db:seed first.`);
  const ACTOR = { id: admin.id, email: EMAIL, role: "Owner" };

  const createdOrderIds = [];
  const createdDiscountIds = [];
  let testProductIds = [];
  let variantA = null; // ৳1,000, stock 100
  let variantB = null; // ৳500, stock 100
  const gatewayBefore = {};

  async function trackOrder(orderNumber) {
    if (!orderNumber) return null;
    const order = await prisma.order.findUnique({ where: { orderNumber }, select: { id: true } });
    if (order) createdOrderIds.push(order.id);
    return order;
  }

  async function adminApi(path, { method = "GET", body = undefined, headers = {} } = {}) {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    return { res, json };
  }

  function discountBody(over = {}) {
    return {
      code: `E2E${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      name: "E2E discount",
      description: null,
      type: "percentage",
      valueBps: 1000,
      valuePaisa: null,
      buyQty: null,
      getQty: null,
      scope: "order",
      productIds: [],
      collectionIds: [],
      variantIds: [],
      minSubtotalPaisa: 0,
      minQuantity: 0,
      customerGroup: "all",
      firstOrderOnly: false,
      usageLimitTotal: null,
      usageLimitPerCustomer: null,
      startsAt: null,
      endsAt: null,
      isAutomatic: false,
      isActive: true,
      ...over,
    };
  }

  try {
    // --- 0. Setup: enable COD, create the test product ------------------
    const before = await getPaymentSettings();
    gatewayBefore.cod = before.cod?.enabled ?? false;
    await setPaymentGateway("cod", { enabled: true, testMode: false }, ACTOR);

    const k = Date.now().toString(36);
    const product = await createProduct(
      {
        title: "E2E Discount Tee",
        handle: `e2e-discount-tee-${k}`,
        status: "active",
        optionNames: ["Size", "Colour"],
        optionValues: {
          Size: [{ value: "S", swatchHex: null, order: 0 }],
          Colour: [{ value: "Black", swatchHex: null, order: 0 }],
        },
        variants: [
          { variantKey: "S|Black|A", optionValues: { Size: "S", Colour: "Black" }, sku: `E2E-DSC-${k}-A`, pricePaisa: 100000, weightGrams: 200, stock: 100 },
          { variantKey: "S|Black|B", optionValues: { Size: "S", Colour: "Black" }, sku: `E2E-DSC-${k}-B`, pricePaisa: 50000, weightGrams: 200, stock: 100 },
        ],
        images: [{ url: "https://example.com/test.jpg", altText: "Test product", width: 800, height: 800, fileSize: 1000, sortOrder: 0 }],
      },
      ACTOR
    );
    testProductIds = [product.id];
    const variants = await prisma.variant.findMany({ where: { productId: product.id }, orderBy: { sku: "asc" } });
    variantA = variants.find((v) => v.pricePaisa === 100000).id;
    variantB = variants.find((v) => v.pricePaisa === 50000).id;

    // --- 1. Unauthenticated ---------------------------------------------
    const unauth = await fetch(`${BASE}/api/admin/discounts`);
    check("discounts API rejects unauthenticated requests (401)", unauth.status === 401, `HTTP ${unauth.status}`);

    // --- 2. Admin login ---------------------------------------------------
    const H = await login(EMAIL, PASSWORD);
    check("admin credentials login returns a session cookie", H.Cookie.length > 0);
    if (!H.Cookie) throw new Error("admin login failed");

    // --- 3. Create the percentage code + automatic discount --------------
    const pctCode = `SAVE${k.slice(-4).toUpperCase()}`;
    const { res: createRes, json: createJson } = await adminApi("/api/admin/discounts", {
      method: "POST",
      body: discountBody({ code: pctCode, name: "E2E Save 10%" }),
      headers: H,
    });
    check("admin API creates a percentage code (201)", createRes.status === 201 && createJson.discount?.code === pctCode, `HTTP ${createRes.status}`);
    if (createJson.discount?.id) createdDiscountIds.push(createJson.discount.id);

    const { res: dupeRes } = await adminApi("/api/admin/discounts", {
      method: "POST",
      body: discountBody({ code: pctCode.toLowerCase(), name: "Duplicate" }),
      headers: H,
    });
    check("duplicate code rejected case-insensitively (422)", dupeRes.status === 422, `HTTP ${dupeRes.status}`);

    const { res: autoRes, json: autoJson } = await adminApi("/api/admin/discounts", {
      method: "POST",
      body: discountBody({ code: null, name: "E2E Auto 5%", valueBps: 500, isAutomatic: true }),
      headers: H,
    });
    check("admin API creates an automatic discount (201)", autoRes.status === 201 && autoJson.discount?.isAutomatic === true, `HTTP ${autoRes.status}`);
    const autoId = autoJson.discount?.id;
    if (autoId) createdDiscountIds.push(autoId);

    // --- 4. Preview: code + automatic stack -------------------------------
    const previewRes = await fetch(`${BASE}/api/checkout/validate-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pctCode, lines: [{ variantId: variantA, quantity: 2 }] }),
    });
    const preview = await previewRes.json();
    check(
      "validate-code previews the code + automatic discount stacked (10% + 5% of ৳2,000)",
      preview.ok === true && preview.discountPaisa === 30000 && preview.applied?.length === 2,
      `discountPaisa=${preview.discountPaisa}`
    );

    const autoPreviewRes = await fetch(`${BASE}/api/checkout/validate-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lines: [{ variantId: variantA, quantity: 2 }] }),
    });
    const autoPreview = await autoPreviewRes.json();
    check(
      "validate-code applies the automatic discount with no code (5% of ৳2,000)",
      autoPreview.ok === true && autoPreview.discountPaisa === 10000,
      `discountPaisa=${autoPreview.discountPaisa}`
    );

    // --- 5. Checkout with the code ----------------------------------------
    const { res: orderRes, json: orderJson } = await postCheckout(
      checkoutBody(variantA, 2, { discountCode: pctCode })
    );
    check("checkout with the code succeeds", orderRes.status === 200 && Boolean(orderJson.orderNumber), `HTTP ${orderRes.status} ${orderJson.error ?? ""}`);
    await trackOrder(orderJson.orderNumber);
    const orderRow = await prisma.order.findUnique({
      where: { orderNumber: orderJson.orderNumber },
      include: { lines: true },
    });
    check(
      "order stores the code, discount total and per-line discounts (subtotal ৳2,000 − ৳300 + ৳0 shipping = ৳1,700)",
      orderRow?.discountPaisa === 30000 &&
        orderRow?.discountCode === pctCode &&
        orderRow?.totalPaisa === 170000 &&
        orderRow?.shippingPaisa === 0 &&
        orderRow.lines.reduce((n, l) => n + l.discountPaisa, 0) === 30000,
      `discount=${orderRow?.discountPaisa} total=${orderRow?.totalPaisa} shipping=${orderRow?.shippingPaisa}`
    );
    const pctDiscountId = createJson.discount?.id;

    // Automatic-only checkout (no code): 5% off, shipping free above ৳2,000 anyway.
    const { res: autoOrderRes, json: autoOrderJson } = await postCheckout(checkoutBody(variantA, 1));
    await trackOrder(autoOrderJson.orderNumber);
    const autoOrderRow = await prisma.order.findUnique({ where: { orderNumber: autoOrderJson.orderNumber } });
    check(
      "automatic-only checkout discounts without a code (5% of ৳1,000)",
      autoOrderRes.status === 200 && autoOrderRow?.discountPaisa === 5000 && autoOrderRow?.discountCode === null,
      `discount=${autoOrderRow?.discountPaisa}`
    );

    // Disable the automatic discount so later checks have predictable totals.
    const { json: autoGet } = await adminApi(`/api/admin/discounts/${autoId}`, { headers: H });
    const { res: autoOffRes } = await adminApi(`/api/admin/discounts/${autoId}`, {
      method: "PATCH",
      body: { ...autoGet.discount, isActive: false },
      headers: H,
    });
    check("automatic discount disabled via admin API (200)", autoOffRes.status === 200, `HTTP ${autoOffRes.status}`);

    // --- 6. Usage limits ---------------------------------------------------
    const limitCode = `LIMIT${k.slice(-4).toUpperCase()}`;
    await adminApi("/api/admin/discounts", { method: "POST", body: discountBody({ code: limitCode, usageLimitTotal: 1 }), headers: H })
      .then(({ json }) => json.discount?.id && createdDiscountIds.push(json.discount.id));
    const { res: limit1Res, json: limit1Json } = await postCheckout(checkoutBody(variantA, 1, { discountCode: limitCode }));
    await trackOrder(limit1Json.orderNumber);
    check("first use of a usage-limit-1 code succeeds", limit1Res.status === 200, `HTTP ${limit1Res.status}`);
    const { res: limit2Res, json: limit2Json } = await postCheckout(checkoutBody(variantA, 1, { discountCode: limitCode }));
    check(
      "second use of a usage-limit-1 code fails with the exact message",
      limit2Res.status === 400 && limit2Json.error === INVALID,
      `HTTP ${limit2Res.status} error=${limit2Json.error ?? ""}`
    );

    const perCode = `PERC${k.slice(-4).toUpperCase()}`;
    await adminApi("/api/admin/discounts", { method: "POST", body: discountBody({ code: perCode, usageLimitPerCustomer: 1 }), headers: H })
      .then(({ json }) => json.discount?.id && createdDiscountIds.push(json.discount.id));
    const perEmail = `e2e-discount-per-${k}@example.com`;
    const perCustomer = { email: perEmail, firstName: "Per", lastName: "Customer", phone: "01712345678" };
    const { res: per1Res, json: per1Json } = await postCheckout(checkoutBody(variantA, 1, { discountCode: perCode, customer: perCustomer }));
    await trackOrder(per1Json.orderNumber);
    check("first use per customer succeeds", per1Res.status === 200, `HTTP ${per1Res.status}`);
    const { res: per2Res, json: per2Json } = await postCheckout(checkoutBody(variantA, 1, { discountCode: perCode, customer: perCustomer }));
    check(
      "second use by the same customer fails with the exact message",
      per2Res.status === 400 && per2Json.error === INVALID,
      `HTTP ${per2Res.status} error=${per2Json.error ?? ""}`
    );
    const { res: per3Res, json: per3Json } = await postCheckout(checkoutBody(variantA, 1, { discountCode: perCode }));
    await trackOrder(per3Json.orderNumber);
    check("a different customer can still use the code", per3Res.status === 200, `HTTP ${per3Res.status}`);

    // --- 7. First-order-only ----------------------------------------------
    const firstCode = `FIRST${k.slice(-4).toUpperCase()}`;
    await adminApi("/api/admin/discounts", { method: "POST", body: discountBody({ code: firstCode, firstOrderOnly: true }), headers: H })
      .then(({ json }) => json.discount?.id && createdDiscountIds.push(json.discount.id));
    const firstEmail = `e2e-discount-first-${k}@example.com`;
    const firstCustomer = { email: firstEmail, firstName: "First", lastName: "Buyer", phone: "01712345678" };
    const { res: first1Res, json: first1Json } = await postCheckout(checkoutBody(variantA, 1, { discountCode: firstCode, customer: firstCustomer }));
    await trackOrder(first1Json.orderNumber);
    check("first order with a first-order-only code succeeds", first1Res.status === 200, `HTTP ${first1Res.status}`);
    const { res: first2Res, json: first2Json } = await postCheckout(checkoutBody(variantA, 1, { discountCode: firstCode, customer: firstCustomer }));
    check(
      "second order for the same email fails with the exact message",
      first2Res.status === 400 && first2Json.error === INVALID,
      `HTTP ${first2Res.status} error=${first2Json.error ?? ""}`
    );

    // --- 8. Expired + unknown codes -----------------------------------------
    const expiredCode = `EXP${k.slice(-4).toUpperCase()}`;
    await adminApi("/api/admin/discounts", {
      method: "POST",
      body: discountBody({
        code: expiredCode,
        startsAt: "2026-01-01T00:00:00.000Z",
        endsAt: "2026-01-31T00:00:00.000Z",
      }),
      headers: H,
    }).then(({ json }) => json.discount?.id && createdDiscountIds.push(json.discount.id));
    const { res: expRes, json: expJson } = await postCheckout(checkoutBody(variantA, 1, { discountCode: expiredCode }));
    check(
      "expired code fails with the exact message",
      expRes.status === 400 && expJson.error === INVALID,
      `HTTP ${expRes.status} error=${expJson.error ?? ""}`
    );
    const expPreviewRes = await fetch(`${BASE}/api/checkout/validate-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: expiredCode, lines: [{ variantId: variantA, quantity: 1 }] }),
    });
    const expPreview = await expPreviewRes.json();
    check(
      "validate-code reports an expired code with the exact message",
      expPreview.ok === false && expPreview.message === INVALID,
      `message=${expPreview.message ?? ""}`
    );
    const { res: unknownRes, json: unknownJson } = await postCheckout(checkoutBody(variantA, 1, { discountCode: "NOPE99" }));
    check(
      "unknown code fails with the exact message",
      unknownRes.status === 400 && unknownJson.error === INVALID,
      `HTTP ${unknownRes.status} error=${unknownJson.error ?? ""}`
    );

    // --- 9. Clamp at zero ---------------------------------------------------
    const hugeCode = `HUGE${k.slice(-4).toUpperCase()}`;
    await adminApi("/api/admin/discounts", {
      method: "POST",
      body: discountBody({ code: hugeCode, type: "fixed", valueBps: null, valuePaisa: 99999999 }),
      headers: H,
    }).then(({ json }) => json.discount?.id && createdDiscountIds.push(json.discount.id));
    const { json: freeShipJson } = await adminApi("/api/admin/discounts", {
      method: "POST",
      body: discountBody({ code: null, name: "E2E Free delivery", type: "free_shipping", valueBps: null, isAutomatic: true }),
      headers: H,
    });
    const freeShipId = freeShipJson.discount?.id;
    if (freeShipId) createdDiscountIds.push(freeShipId);
    const { res: hugeRes, json: hugeJson } = await postCheckout(checkoutBody(variantA, 1, { discountCode: hugeCode }));
    await trackOrder(hugeJson.orderNumber);
    const hugeRow = await prisma.order.findUnique({ where: { orderNumber: hugeJson.orderNumber } });
    check(
      "a discount larger than the order is clamped at zero (never negative)",
      hugeRes.status === 200 && hugeRow?.discountPaisa === 100000 && hugeRow?.shippingPaisa === 0 && hugeRow?.totalPaisa === 0,
      `discount=${hugeRow?.discountPaisa} total=${hugeRow?.totalPaisa}`
    );
    // Disable the free-shipping automatic discount again.
    const { json: freeGet } = await adminApi(`/api/admin/discounts/${freeShipId}`, { headers: H });
    await adminApi(`/api/admin/discounts/${freeShipId}`, {
      method: "PATCH",
      body: { ...freeGet.discount, isActive: false },
      headers: H,
    });

    // --- 10. Free-shipping code --------------------------------------------
    const shipCode = `SHIP${k.slice(-4).toUpperCase()}`;
    await adminApi("/api/admin/discounts", {
      method: "POST",
      body: discountBody({ code: shipCode, type: "free_shipping", valueBps: null }),
      headers: H,
    }).then(({ json }) => json.discount?.id && createdDiscountIds.push(json.discount.id));
    const { res: shipRes, json: shipJson } = await postCheckout(checkoutBody(variantA, 1, { discountCode: shipCode }));
    await trackOrder(shipJson.orderNumber);
    const shipRow = await prisma.order.findUnique({ where: { orderNumber: shipJson.orderNumber } });
    check(
      "free-shipping code zeroes the shipping line (subtotal ৳1,000, total ৳1,000)",
      shipRes.status === 200 && shipRow?.shippingPaisa === 0 && shipRow?.totalPaisa === 100000,
      `shipping=${shipRow?.shippingPaisa} total=${shipRow?.totalPaisa}`
    );

    // --- 11. Buy X get Y -----------------------------------------------------
    const b2gCode = `B2G${k.slice(-4).toUpperCase()}`;
    await adminApi("/api/admin/discounts", {
      method: "POST",
      body: discountBody({ code: b2gCode, type: "buy_x_get_y", valueBps: null, buyQty: 2, getQty: 1 }),
      headers: H,
    }).then(({ json }) => json.discount?.id && createdDiscountIds.push(json.discount.id));
    const { res: b2gRes, json: b2gJson } = await postCheckout(checkoutBody(variantA, 3, { discountCode: b2gCode }));
    await trackOrder(b2gJson.orderNumber);
    const b2gRow = await prisma.order.findUnique({ where: { orderNumber: b2gJson.orderNumber } });
    check(
      "buy 2 get 1: one of three ৳1,000 units is free (discount ৳1,000, total ৳2,000)",
      b2gRes.status === 200 && b2gRow?.discountPaisa === 100000 && b2gRow?.totalPaisa === 200000,
      `discount=${b2gRow?.discountPaisa} total=${b2gRow?.totalPaisa}`
    );

    // --- 12. Usage view, delete blocked / allowed, disable -------------------
    const { res: usageRes, json: usageJson } = await adminApi(`/api/admin/discounts/${pctDiscountId}/usage`, { headers: H });
    check(
      "usage view lists the orders that used the code",
      usageRes.status === 200 && Array.isArray(usageJson.usage) && usageJson.usage.length >= 1 && usageJson.usage[0].amountPaisa === 20000,
      `uses=${usageJson.usage?.length}`
    );
    const { res: delUsedRes, json: delUsedJson } = await adminApi(`/api/admin/discounts/${pctDiscountId}`, { method: "DELETE", headers: H });
    check(
      "delete is blocked for a discount used by orders (422)",
      delUsedRes.status === 422 && /cannot be deleted/.test(delUsedJson.error ?? ""),
      `HTTP ${delUsedRes.status}`
    );
    const { json: unusedJson } = await adminApi("/api/admin/discounts", {
      method: "POST",
      body: discountBody({ code: `UNUSED${k.slice(-4).toUpperCase()}` }),
      headers: H,
    });
    const unusedId = unusedJson.discount?.id;
    const { res: delUnusedRes } = await adminApi(`/api/admin/discounts/${unusedId}`, { method: "DELETE", headers: H });
    check("delete works for a never-used discount (200)", delUnusedRes.status === 200, `HTTP ${delUnusedRes.status}`);
    const { json: disableGet } = await adminApi(`/api/admin/discounts/${pctDiscountId}`, { headers: H });
    const { res: disableRes } = await adminApi(`/api/admin/discounts/${pctDiscountId}`, {
      method: "PATCH",
      body: { ...disableGet.discount, isActive: false },
      headers: H,
    });
    check("disable works via admin API (200)", disableRes.status === 200, `HTTP ${disableRes.status}`);
    const { res: disabledCheckoutRes, json: disabledCheckoutJson } = await postCheckout(
      checkoutBody(variantA, 1, { discountCode: pctCode })
    );
    check(
      "a disabled code is rejected with the exact message",
      disabledCheckoutRes.status === 400 && disabledCheckoutJson.error === INVALID,
      `HTTP ${disabledCheckoutRes.status}`
    );

    // --- 13. Invoice PDF contains the code -----------------------------------
    const invoiceRes = await fetch(`${BASE}/api/orders/${orderRow.id}/invoice`, { headers: H });
    const invoiceBuf = Buffer.from(await invoiceRes.arrayBuffer());
    const invoiceText = invoiceBuf.toString("latin1");
    // pdfkit writes text as hex strings (compress:false); decode them.
    let decoded = "";
    for (const m of invoiceText.matchAll(/<([0-9A-Fa-f]+)>/g)) {
      try {
        decoded += Buffer.from(m[1], "hex").toString("utf8");
      } catch { /* not a text run */ }
    }
    check(
      "invoice PDF for the discounted order contains the code",
      invoiceRes.status === 200 && invoiceBuf.subarray(0, 4).toString() === "%PDF" && decoded.includes(pctCode),
      `HTTP ${invoiceRes.status}`
    );

    // --- 14. Sale collection --------------------------------------------------
    const saleRes = await fetch(`${BASE}/collections/sale`);
    const saleHtml = await saleRes.text();
    check(
      "automated Sale collection lists a compare-at product with the sale badge",
      saleRes.status === 200 && saleHtml.includes("Classic Cotton Tee") && /Sale/i.test(saleHtml),
      `HTTP ${saleRes.status}`
    );

    // --- 15. Admin discounts page ---------------------------------------------
    const pageRes = await fetch(`${BASE}/admin/discounts`, { headers: H });
    const pageHtml = await pageRes.text();
    check(
      "admin discounts page renders for a signed-in admin",
      pageRes.status === 200 && pageHtml.includes("Discounts"),
      `HTTP ${pageRes.status}`
    );

    // Checkout + bag pages still render.
    const checkoutPage = await fetch(`${BASE}/checkout`);
    check("checkout page renders (200)", checkoutPage.status === 200, `HTTP ${checkoutPage.status}`);
    const bagPage = await fetch(`${BASE}/bag`);
    check("bag page renders (200)", bagPage.status === 200, `HTTP ${bagPage.status}`);
  } finally {
    // --- Cleanup: purge E2E orders/customers/products/discounts -------------
    // Each step is independent: a failure in one must not skip the rest.
    const clean = async (label, fn) => {
      try {
        await fn();
      } catch (e) {
        console.error(`cleanup step "${label}" failed:`, e.message);
      }
    };
    try {
      if (createdOrderIds.length > 0) {
        await clean("discount usages", () =>
          prisma.$executeRawUnsafe(
            `DELETE FROM "discount_usages" WHERE "orderId" IN (${createdOrderIds.map((id) => `'${id}'`).join(",")})`
          )
        );
        await clean("orders", () => prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } }));
      }
      if (testProductIds.length > 0) {
        // Order lines reference variants (Restrict), so remove any lines
        // for the test product's variants before deleting the product.
        await clean("order lines for test variants", () =>
          prisma.$executeRawUnsafe(
            `DELETE FROM "order_lines" WHERE "variantId" IN (SELECT "id" FROM "variants" WHERE "productId" IN (${testProductIds.map((id) => `'${id}'`).join(",")}))`
          )
        );
        await clean("products", () => prisma.product.deleteMany({ where: { id: { in: testProductIds } } }));
      }
      if (createdDiscountIds.length > 0) {
        await clean("discount usages by discount", () =>
          prisma.discountUsage.deleteMany({ where: { discountId: { in: createdDiscountIds } } })
        );
        await clean("discounts", () => prisma.discount.deleteMany({ where: { id: { in: createdDiscountIds } } }));
      }
      // Customers created by the E2E checkouts are keyed by their emails;
      // remove the ones this script created (all e2e-discount-* addresses).
      await clean("customers", () =>
        prisma.customer.deleteMany({ where: { email: { startsWith: "e2e-discount-" } } })
      );
      await clean("gateway settings", () => setPaymentGateway("cod", { enabled: gatewayBefore.cod ?? false }, ACTOR));
      await prisma.$disconnect();
    } catch (e) {
      console.error("cleanup failed:", e);
    }
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
    if (failed.length > 0) {
      console.log("Failed checks:");
      for (const f of failed) console.log(`  - ${f.name}${f.detail ? ` — ${f.detail}` : ""}`);
      process.exit(1);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
