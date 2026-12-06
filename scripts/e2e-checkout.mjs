#!/usr/bin/env node
/**
 * Scripted end-to-end check for Phase 6 (checkout, orders, payments,
 * inventory). Playwright-free, same shape as scripts/e2e-batch.mjs.
 *
 * Against a FRESHLY STARTED production server (default http://localhost:3000)
 * — start it fresh before running, because cold-start behaviour only
 * shows on a fresh server:
 *   npm run build && npm start
 * then, in another shell:
 *   ADMIN_PASSWORD=$ADMIN_SEED_PASSWORD admin password> npx tsx --env-file=.env scripts/e2e-checkout.mjs [http://localhost:3000]
 *
 * What it checks:
 *   1. Unauthenticated admin order routes reject (401 / 307).
 *   2. Guest COD checkout via POST /api/checkout: order created,
 *      reservation held, confirm converts it to a sale (on-hand down).
 *   3. Signed-in checkout attaches the order to the customer account.
 *   4. Simulation failed payment releases the reservation (stock back).
 *   5. Simulation-mode payment success for SSLCommerz, bKash and Nagad.
 *   6. The 15-minute expiry: an expired reservation is released by
 *      GET /api/jobs/tick and the order is cancelled.
 *   7. An order for the Slim Fit Panjabi records the size-chart
 *      version on the order line.
 *   8. Admin order list + CSV export; invoice PDF (200 + %PDF).
 *   9. Concurrency: 50 simultaneous checkouts for a 10-unit variant
 *      → exactly 10 succeed, 40 fail with "Only N left".
 *  10. COD fee is applied when set.
 *  11. Webhook idempotency: the same simulation webhook twice → the
 *      order is paid once. The verify endpoint reports paid.
 *  12. Checkout / success / payment-simulate / guest-lookup pages 200.
 *
 * What this does NOT cover: clicking through the checkout form, the
 * bag drawer and the admin order forms in a browser (manual
 * acceptance flow). The pages call the same routes and server actions
 * verified here.
 *
 * All E2E orders/products/customers created here are purged at the
 * end and the gateway settings are restored to their prior values.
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

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    customer: { email: `e2e-checkout-${k}@example.com`, firstName: "E2E", lastName: "Buyer", phone: "01712345678" },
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
  const JOB_TICK_KEY = await envValue("JOB_TICK_KEY");
  if (!DATABASE_URL) throw new Error("DATABASE_URL not found in apps/storefront/.env");
  if (!JOB_TICK_KEY) throw new Error("JOB_TICK_KEY not found in apps/storefront/.env — set it (see .env.example)");
  process.env.DATABASE_URL = DATABASE_URL;
  process.env.ENCRYPTION_KEY = (await envValue("ENCRYPTION_KEY")) || Buffer.alloc(32, 7).toString("hex");

  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const { createProduct } = await import("@ecommerce/db/catalogue");
  const { setPaymentGateway, getPaymentSettings } = await import("@ecommerce/db/settings");
  const { confirmOrderPayment } = await import("@ecommerce/db/orders");

  const admin = await prisma.user.findUnique({ where: { email: EMAIL }, select: { id: true } });
  if (!admin) throw new Error(`Seed admin user ${EMAIL} not found — run db:seed first.`);
  const ACTOR = { id: admin.id, email: EMAIL, role: "Owner" };

  const createdOrderIds = [];
  const createdCustomerEmails = [];
  let testProductId = null;
  let variantA = null; // 10 units — concurrency test
  let variantB = null; // 50 units — normal flows
  const gatewayBefore = {};
  let codFeeBefore = 0;

  async function stockOf(variantId) {
    const level = await prisma.inventoryLevel.findFirst({ where: { variantId } });
    return { onHand: level?.onHand ?? 0, reserved: level?.reserved ?? 0, available: Math.max(0, (level?.onHand ?? 0) - (level?.reserved ?? 0)) };
  }
  async function trackOrder(orderNumber) {
    if (!orderNumber) return null;
    const order = await prisma.order.findUnique({ where: { orderNumber }, select: { id: true } });
    if (order) createdOrderIds.push(order.id);
    return order;
  }

  try {
    // --- 0. Setup: enable the three online gateways (simulation — no
    // credentials), record prior settings to restore at the end. ------
    const before = await getPaymentSettings();
    // The dev DB's stored settings may have any gateway disabled —
    // enable all four for the run (simulation: no credentials) and
    // restore the prior values in the finally block.
    for (const id of ["sslcommerz", "bkash", "nagad", "cod"]) {
      gatewayBefore[id] = before[id]?.enabled ?? false;
      await setPaymentGateway(id, { enabled: true, testMode: true }, ACTOR);
    }
    codFeeBefore = before.cod?.codFeePaisa ?? 0;

    const k = Date.now().toString(36);
    const product = await createProduct(
      {
        title: "E2E Checkout Tee",
        handle: `e2e-checkout-tee-${k}`,
        status: "active",
        optionNames: ["Size", "Colour"],
        optionValues: {
          Size: [{ value: "S", swatchHex: null, order: 0 }],
          Colour: [{ value: "Black", swatchHex: null, order: 0 }],
        },
        variants: [
          { variantKey: "S|Black|A", optionValues: { Size: "S", Colour: "Black" }, sku: `E2E-CHK-${k}-A`, pricePaisa: 125000, weightGrams: 200, stock: 10 },
        ],
        images: [{ url: "https://example.com/test.jpg", altText: "Test product", width: 800, height: 800, fileSize: 1000, sortOrder: 0 }],
      },
      ACTOR
    );
    testProductId = product.id;
    const variants = await prisma.variant.findMany({ where: { productId: product.id } });
    variantA = variants[0].id;
    // A second variant with plenty of stock for the normal flows.
    const productB = await createProduct(
      {
        title: "E2E Checkout Tee B",
        handle: `e2e-checkout-tee-b-${k}`,
        status: "active",
        optionNames: ["Size", "Colour"],
        optionValues: {
          Size: [{ value: "M", swatchHex: null, order: 0 }],
          Colour: [{ value: "Black", swatchHex: null, order: 0 }],
        },
        variants: [
          { variantKey: "M|Black", optionValues: { Size: "M", Colour: "Black" }, sku: `E2E-CHK-${k}-B`, pricePaisa: 125000, weightGrams: 200, stock: 50 },
        ],
        images: [{ url: "https://example.com/test.jpg", altText: "Test product", width: 800, height: 800, fileSize: 1000, sortOrder: 0 }],
      },
      ACTOR
    );
    variantB = (await prisma.variant.findFirst({ where: { productId: productB.id } })).id;
    testProductId = [product.id, productB.id];

    // --- 1. Unauthenticated -------------------------------------------
    const unauthExport = await fetch(`${BASE}/api/admin/orders/export`);
    check("orders CSV export rejects unauthenticated requests (401)", unauthExport.status === 401, `HTTP ${unauthExport.status}`);
    const unauthPage = await fetch(`${BASE}/admin/orders`, { redirect: "manual" });
    check("admin orders page redirects signed-out visitors to login (307)", unauthPage.status === 307, `HTTP ${unauthPage.status}`);
    const unauthTick = await fetch(`${BASE}/api/jobs/tick`);
    check("jobs tick rejects a missing job key (401)", unauthTick.status === 401, `HTTP ${unauthTick.status}`);
    const badTick = await fetch(`${BASE}/api/jobs/tick`, { headers: { "x-rarehaul-job-key": "wrong-key" } });
    check("jobs tick rejects a wrong job key (401)", badTick.status === 401, `HTTP ${badTick.status}`);

    // --- 2. Admin login -------------------------------------------------
    const H = await login(EMAIL, PASSWORD);
    check("admin credentials login returns a session cookie", H.Cookie.length > 0);
    if (!H.Cookie) throw new Error("admin login failed");

    // --- 3. Guest COD checkout end-to-end -------------------------------
    const stockBefore = await stockOf(variantB);
    const cod = await postCheckout(checkoutBody(variantB, 2));
    check("guest COD checkout creates an order (200 + order number)", cod.res.status === 200 && typeof cod.json.orderNumber === "string", `HTTP ${cod.res.status} ${cod.json.error ?? ""}`);
    const codNumber = cod.json.orderNumber;
    await trackOrder(codNumber);
    const codOrder = await prisma.order.findUnique({ where: { orderNumber: codNumber }, include: { lines: true } });
    check("COD order is pending_payment with a 15-minute-free reservation (no expiry)", codOrder?.status === "pending_payment" && codOrder?.reservationExpiresAt === null, String(codOrder?.status));
    const held = await stockOf(variantB);
    check("reservation holds stock (reserved +2, on-hand unchanged)", held.reserved === stockBefore.reserved + 2 && held.onHand === stockBefore.onHand, JSON.stringify(held));
    const confirmed = await confirmOrderPayment(codOrder.id, {
      gateway: "cod",
      gatewayReference: `COD-${codNumber}`,
      amountPaisa: codOrder.totalPaisa,
      idempotencyKey: `e2e-confirm-${codNumber}`,
    });
    check("COD confirm marks the order paid", confirmed.paymentStatus === "paid" && confirmed.status === "paid", confirmed.paymentStatus);
    const sold = await stockOf(variantB);
    check("confirm converts the reservation to a sale (on-hand -2, reserved 0)", sold.onHand === stockBefore.onHand - 2 && sold.reserved === stockBefore.reserved, JSON.stringify(sold));

    // --- 4. COD fee applied when set ------------------------------------
    await setPaymentGateway("cod", { codFeePaisa: 5000 }, ACTOR);
    const feeOrder = await postCheckout(checkoutBody(variantB, 1));
    const feeNumber = feeOrder.json.orderNumber;
    await trackOrder(feeNumber);
    const feeRow = await prisma.order.findUnique({ where: { orderNumber: feeNumber } });
    check("COD fee of ৳50 is applied when set (codFeePaisa 5000)", feeRow?.codFeePaisa === 5000 && feeRow?.totalPaisa === 125000 + 7000 + 5000, `codFee=${feeRow?.codFeePaisa} total=${feeRow?.totalPaisa}`);
    await setPaymentGateway("cod", { codFeePaisa: codFeeBefore }, ACTOR);

    // --- 5. Signed-in checkout ------------------------------------------
    const argon2 = (await import("argon2")).default;
    const customerEmail = `e2e-checkout-customer-${k}@example.com`;
    const customerPassword = "Customer123";
    const customer = await prisma.customer.create({
      data: {
        email: customerEmail,
        passwordHash: await argon2.hash(customerPassword, { type: argon2.argon2id }),
        firstName: "E2E",
        lastName: "Customer",
        phone: "+8801712345678",
      },
    });
    createdCustomerEmails.push(customerEmail);
    const CH = await login(customerEmail, customerPassword);
    check("customer credentials login returns a session cookie", CH.Cookie.length > 0);
    const signed = await postCheckout(checkoutBody(variantB, 1), CH);
    const signedNumber = signed.json.orderNumber;
    await trackOrder(signedNumber);
    const signedRow = await prisma.order.findUnique({ where: { orderNumber: signedNumber } });
    check("signed-in checkout attaches the order to the customer account", signedRow?.customerId === customer.id, `customerId=${signedRow?.customerId}`);
    const accountPage = await fetch(`${BASE}/account/orders`, { headers: CH });
    check("signed-in customer order history page renders 200 with the order", accountPage.status === 200 && (await accountPage.text()).includes(signedNumber), `HTTP ${accountPage.status}`);
    const detailPage = await fetch(`${BASE}/account/orders/${signedRow.id}`, { headers: CH });
    check("signed-in customer order detail renders 200 with payment status", detailPage.status === 200 && (await detailPage.text()).includes("Payment status"), `HTTP ${detailPage.status}`);
    const guestLookup = await fetch(`${BASE}/account/orders/guest?number=${signedNumber}&email=${encodeURIComponent(customerEmail)}`);
    check("guest lookup (order number + email) renders the order read-only", guestLookup.status === 200 && (await guestLookup.text()).includes(signedNumber), `HTTP ${guestLookup.status}`);
    const guestLookupBad = await fetch(`${BASE}/account/orders/guest?number=${signedNumber}&email=wrong@example.com`);
    check("guest lookup with the wrong email shows no order", guestLookupBad.status === 200 && !(await guestLookupBad.text()).includes("Total"), `HTTP ${guestLookupBad.status}`);

    // --- 6. Simulation failed payment releases the reservation ----------
    const failStockBefore = await stockOf(variantB);
    const failOrder = await postCheckout(checkoutBody(variantB, 2, { paymentMethod: "sslcommerz" }));
    const failNumber = failOrder.json.orderNumber;
    await trackOrder(failNumber);
    check("sslcommerz checkout returns a simulation redirect", failOrder.res.status === 200 && typeof failOrder.json.payment?.redirectUrl === "string" && failOrder.json.payment.redirectUrl.includes("/checkout/payment-simulate"), failOrder.json.payment?.redirectUrl ?? "");
    const failHeld = await stockOf(variantB);
    check("online order holds its reservation before payment", failHeld.reserved === failStockBefore.reserved + 2, JSON.stringify(failHeld));
    const failUrl = new URL(failOrder.json.payment.redirectUrl, BASE);
    const failSim = await fetch(`${BASE}/api/checkout/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gateway: "sslcommerz", order: failNumber, token: failUrl.searchParams.get("token"), outcome: "failed" }),
    });
    const failJson = await failSim.json().catch(() => ({}));
    check("simulation failed payment returns 200 + failed", failSim.status === 200 && failJson.status === "failed", `HTTP ${failSim.status} ${JSON.stringify(failJson)}`);
    const failReleased = await stockOf(variantB);
    check("failed payment releases the reservation (stock back to original)", failReleased.reserved === failStockBefore.reserved && failReleased.onHand === failStockBefore.onHand, JSON.stringify(failReleased));
    const failRow = await prisma.order.findUnique({ where: { orderNumber: failNumber } });
    check("failed order stays pending_payment with payment_failed", failRow?.status === "pending_payment" && failRow?.paymentStatus === "payment_failed", `${failRow?.status}/${failRow?.paymentStatus}`);

    // --- 7. Simulation success for SSLCommerz, bKash, Nagad ------------
    for (const gateway of ["sslcommerz", "bkash", "nagad"]) {
      const before7 = await stockOf(variantB);
      const ord = await postCheckout(checkoutBody(variantB, 1, { paymentMethod: gateway }));
      const num = ord.json.orderNumber;
      await trackOrder(num);
      const url = new URL(ord.json.payment?.redirectUrl ?? "", BASE);
      const simPage = await fetch(`${BASE}${ord.json.payment?.redirectUrl ?? ""}`);
      const simHtml = await simPage.text();
      check(`${gateway}: simulation page renders 200 with the sandbox notice`, simPage.status === 200 && simHtml.includes("Sandbox simulation"), `HTTP ${simPage.status}`);
      const sim = await fetch(`${BASE}/api/checkout/simulate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gateway, order: num, token: url.searchParams.get("token"), outcome: "paid" }),
      });
      const simJson = await sim.json().catch(() => ({}));
      check(`${gateway}: simulation success confirms the order paid`, sim.status === 200 && simJson.status === "paid", `HTTP ${sim.status} ${JSON.stringify(simJson)}`);
      const row = await prisma.order.findUnique({ where: { orderNumber: num } });
      check(`${gateway}: order is paid and the sale converted stock`, row?.paymentStatus === "paid" && (await stockOf(variantB)).onHand === before7.onHand - 1, `${row?.paymentStatus}`);
      const verify = await fetch(`${BASE}/api/payments/verify?order=${num}&gateway=${gateway}`);
      const verifyJson = await verify.json().catch(() => ({}));
      check(`${gateway}: verify endpoint reports paid`, verify.status === 200 && verifyJson.status === "paid", `HTTP ${verify.status}`);
      const forged = await fetch(`${BASE}/api/checkout/simulate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gateway, order: num, token: "0".repeat(32), outcome: "paid" }),
      });
      check(`${gateway}: forged simulation token is rejected (403)`, forged.status === 403, `HTTP ${forged.status}`);
    }

    // --- 8. Webhook idempotency (duplicate simulation webhook) ----------
    const whOrder = await postCheckout(checkoutBody(variantB, 1, { paymentMethod: "sslcommerz" }));
    const whNumber = whOrder.json.orderNumber;
    await trackOrder(whNumber);
    const whUrl = new URL(whOrder.json.payment.redirectUrl, BASE);
    const whPayload = { simulated: true, outcome: "paid", orderNumber: whNumber, token: whUrl.searchParams.get("token") };
    const wh1 = await fetch(`${BASE}/api/payments/webhook/sslcommerz`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(whPayload) });
    const wh1Json = await wh1.json().catch(() => ({}));
    const wh2 = await fetch(`${BASE}/api/payments/webhook/sslcommerz`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(whPayload) });
    const wh2Json = await wh2.json().catch(() => ({}));
    check("duplicate simulation webhook: both calls return 200 paid", wh1.status === 200 && wh1Json.status === "paid" && wh2.status === 200 && wh2Json.status === "paid", `HTTP ${wh1.status}/${wh2.status}`);
    const whRow = await prisma.order.findUnique({ where: { orderNumber: whNumber }, include: { transactions: true } });
    const paidTx = whRow.transactions.filter((t) => t.status === "paid");
    check("duplicate webhook pays the order exactly once (one paid transaction)", whRow?.paymentStatus === "paid" && paidTx.length === 1, `paidTx=${paidTx.length}`);

    // --- 9. Size-chart version on the order line -------------------------
    const panjabiVariant = await prisma.variant.findFirst({
      where: { product: { handle: "slim-fit-panjabi" }, sku: "PANJABI-M-WHITE" },
      select: { id: true },
    });
    if (!panjabiVariant) throw new Error("Seed Slim Fit Panjabi variant PANJABI-M-WHITE not found — run db:seed first.");
    const chartOrder = await postCheckout(checkoutBody(panjabiVariant.id, 1));
    const chartNumber = chartOrder.json.orderNumber;
    await trackOrder(chartNumber);
    const chartLine = await prisma.orderLine.findFirst({ where: { order: { orderNumber: chartNumber } } });
    check("panjabi order line records the size-chart version at order time", chartLine?.sizeChartVersion != null && chartLine?.size === "M", `sizeChartVersion=${chartLine?.sizeChartVersion} size=${chartLine?.size}`);

    // --- 10. 15-minute expiry via /api/jobs/tick -------------------------
    const expStockBefore = await stockOf(variantB);
    const expOrder = await postCheckout(checkoutBody(variantB, 1, { paymentMethod: "bkash" }));
    const expNumber = expOrder.json.orderNumber;
    await trackOrder(expNumber);
    await prisma.order.update({ where: { orderNumber: expNumber }, data: { reservationExpiresAt: new Date(Date.now() - 60_000) } });
    const tick = await fetch(`${BASE}/api/jobs/tick`, { headers: { "x-rarehaul-job-key": JOB_TICK_KEY } });
    const tickJson = await tick.json().catch(() => ({}));
    check("jobs tick with the key returns 200 with released >= 1", tick.status === 200 && typeof tickJson.released === "number" && tickJson.released >= 1, `HTTP ${tick.status} ${JSON.stringify(tickJson)}`);
    const expRow = await prisma.order.findUnique({ where: { orderNumber: expNumber } });
    check("expired order is cancelled by the tick", expRow?.status === "cancelled", String(expRow?.status));
    const expStockAfter = await stockOf(variantB);
    check("expired reservation is released (stock back)", expStockAfter.reserved === expStockBefore.reserved && expStockAfter.onHand === expStockBefore.onHand, JSON.stringify(expStockAfter));

    // --- 11. Admin order list + CSV export + invoice PDF -----------------
    const listPage = await fetch(`${BASE}/admin/orders`, { headers: H });
    const listHtml = await listPage.text();
    check("admin order list renders 200 with the orders", listPage.status === 200 && listHtml.includes(codNumber) && listHtml.includes(signedNumber), `HTTP ${listPage.status}`);
    const listFiltered = await fetch(`${BASE}/admin/orders?status=paid`, { headers: H });
    check("admin order list filters by status", listFiltered.status === 200 && (await listFiltered.text()).includes(codNumber), `HTTP ${listFiltered.status}`);
    const csv = await fetch(`${BASE}/api/admin/orders/export`, { headers: H });
    const csvText = await csv.text();
    check("admin CSV export downloads with the header + orders", csv.status === 200 && csvText.split("\n")[0].includes("order_number") && csvText.includes(codNumber), `HTTP ${csv.status}`);
    const detailPageAdmin = await fetch(`${BASE}/admin/orders/${codOrder.id}`, { headers: H });
    const detailHtml = await detailPageAdmin.text();
    check("admin order detail renders 200 with lines + history", detailPageAdmin.status === 200 && detailHtml.includes("Status history"), `HTTP ${detailPageAdmin.status}`);
    const invoice = await fetch(`${BASE}/api/orders/${codOrder.id}/invoice`, { headers: H });
    const invoiceBuf = Buffer.from(await invoice.arrayBuffer());
    check("invoice PDF downloads (200, application/pdf, %PDF header)", invoice.status === 200 && (invoice.headers.get("content-type") ?? "").includes("application/pdf") && invoiceBuf.subarray(0, 4).toString() === "%PDF", `HTTP ${invoice.status} ${invoice.headers.get("content-type")}`);
    const packing = await fetch(`${BASE}/api/orders/${codOrder.id}/packing-slip`, { headers: H });
    const packingBuf = Buffer.from(await packing.arrayBuffer());
    check("packing slip PDF downloads (%PDF header)", packing.status === 200 && packingBuf.subarray(0, 4).toString() === "%PDF", `HTTP ${packing.status}`);
    const invoiceUnauth = await fetch(`${BASE}/api/orders/${codOrder.id}/invoice`);
    check("invoice PDF rejects unauthenticated requests (404)", invoiceUnauth.status === 404, `HTTP ${invoiceUnauth.status}`);

    // --- 12. Checkout / success pages ------------------------------------
    const checkoutPage = await fetch(`${BASE}/checkout`);
    check("checkout page renders 200", checkoutPage.status === 200, `HTTP ${checkoutPage.status}`);
    const successPage = await fetch(`${BASE}/checkout/success?order=${encodeURIComponent(codNumber)}`);
    check("order success page renders 200", successPage.status === 200, `HTTP ${successPage.status}`);

    // --- 13. Concurrency: 50 checkouts for 10 units ----------------------
    const concStockBefore = await stockOf(variantA);
    check("concurrency variant starts with 10 available", concStockBefore.available === 10, JSON.stringify(concStockBefore));
    const attempts = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        postCheckout(checkoutBody(variantA, 1, { customer: { email: `e2e-conc-${i}-${k}@example.com`, firstName: "Conc", phone: "01712345678" } }))
          .then(({ res, json }) => ({ ok: res.status === 200, json, status: res.status }))
          .catch((e) => ({ ok: false, json: { error: String(e) }, status: 0 }))
      )
    );
    const succeeded = attempts.filter((a) => a.ok);
    const failed = attempts.filter((a) => !a.ok);
    for (const s of succeeded) await trackOrder(s.json.orderNumber);
    check("concurrency: exactly 10 of 50 checkouts succeed", succeeded.length === 10, `succeeded=${succeeded.length}`);
    check("concurrency: exactly 40 fail", failed.length === 40, `failed=${failed.length}`);
    check("concurrency: every failure says Only N left", failed.every((f) => /Only \d+ left/.test(f.json.error ?? "")), failed.slice(0, 2).map((f) => f.json.error).join(" | "));
    const concStockAfter = await stockOf(variantA);
    check("concurrency: all 10 units are reserved, none oversold", concStockAfter.reserved === 10 && concStockAfter.available === 0, JSON.stringify(concStockAfter));
  } finally {
    // --- Cleanup -----------------------------------------------------------
    for (const [id, enabled] of Object.entries(gatewayBefore)) {
      await setPaymentGateway(id, { enabled }, ACTOR).catch(() => undefined);
    }
    await setPaymentGateway("cod", { codFeePaisa: codFeeBefore }, ACTOR).catch(() => undefined);
    if (createdOrderIds.length > 0) {
      await prisma.paymentTransaction.deleteMany({ where: { orderId: { in: createdOrderIds } } }).catch(() => undefined);
      await prisma.orderLine.deleteMany({ where: { orderId: { in: createdOrderIds } } }).catch(() => undefined);
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdOrderIds } } }).catch(() => undefined);
      await prisma.shipment.deleteMany({ where: { orderId: { in: createdOrderIds } } }).catch(() => undefined);
      await prisma.returnRequest.deleteMany({ where: { orderId: { in: createdOrderIds } } }).catch(() => undefined);
      await prisma.invoice.deleteMany({ where: { orderId: { in: createdOrderIds } } }).catch(() => undefined);
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } }).catch(() => undefined);
    }
    if (testProductId) {
      const ids = Array.isArray(testProductId) ? testProductId : [testProductId];
      await prisma.inventoryLevel.deleteMany({ where: { variant: { productId: { in: ids } } } }).catch(() => undefined);
      await prisma.variant.deleteMany({ where: { productId: { in: ids } } }).catch(() => undefined);
      await prisma.image.deleteMany({ where: { productId: { in: ids } } }).catch(() => undefined);
      await prisma.product.deleteMany({ where: { id: { in: ids } } }).catch(() => undefined);
    }
    if (createdCustomerEmails.length > 0) {
      await prisma.customer.deleteMany({ where: { email: { in: createdCustomerEmails } } }).catch(() => undefined);
    }
    // Guest customers created by the checkouts (order emails).
    await prisma.customer.deleteMany({ where: { email: { startsWith: "e2e-checkout-" } } }).catch(() => undefined);
    await prisma.customer.deleteMany({ where: { email: { startsWith: "e2e-conc-" } } }).catch(() => undefined);
    await prisma.$disconnect();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) process.exit(1);
}

main().catch((e) => {
  console.error("E2E FAILED:", e);
  process.exit(1);
});
