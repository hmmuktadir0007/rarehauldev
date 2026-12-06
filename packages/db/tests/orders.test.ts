/**
 * Orders + inventory + settings integration tests — spec §9, §10, §12, §15 (Phase 6).
 * Run against a REAL Postgres 16 (the local `ecommerce_test` database):
 *   TEST_DATABASE_URL=<redacted>
 *   npm test --workspace=@ecommerce/db
 * The suite is skipped with a clear message when TEST_DATABASE_URL is unset.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import {
  createProduct,
  type ProductSaveInput,
  type Actor,
} from "../src/catalogue";
import { createSizeChart } from "../src/sizecharts";
import {
  createOrder,
  getOrder,
  getOrderByNumber,
  listOrders,
  exportOrdersCsv,
  confirmOrderPayment,
  failOrderPayment,
  releaseExpiredReservations,
  runPendingOrderJobs,
  setOrderStatus,
  cancelOrder,
  refundOrder,
  createShipment,
  markShipmentDelivered,
  requestReturn,
  receiveReturn,
  getOrderInvoiceData,
  nextOrderNumber,
  OrderValidationError,
  type CheckoutInput,
} from "../src/orders";
import {
  getAvailable,
  reserveStock,
  releaseReservation,
  convertReservationToSale,
  restock,
  checkLowStock,
} from "../src/inventory";
import {
  getCheckoutSettings,
  getShippingSettings,
  getTaxSettings,
  getPaymentSettings,
  setPaymentGateway,
  setSetting,
} from "../src/settings";
import { ensureInvoice, generateInvoicePdf } from "../src/invoice";
import { triggerNotification, ensureNotificationTemplates } from "../src/notifications";
import { ORDER_NUMBER_RE } from "@ecommerce/core/checkout";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(TEST_DIR, "..", "..", "..");
const SCHEMA_PATH = join(REPO_ROOT, "packages/db/prisma/schema.prisma");
const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const hasDb = Boolean(TEST_URL);
const describeDb = hasDb ? describe : describe.skip;

let prisma: PrismaClient;
const ACTOR: Actor = { id: "user-test-admin", email: "test-admin@store.local", role: "Owner" };

let n = 0;
const uniq = () => ++n;

function chartInput(name: string) {
  return {
    name,
    measurements: [{ name: "Chest", order: 0 }],
    sizes: [
      { label: "S", order: 0 },
      { label: "M", order: 1 },
    ],
    cells: [
      { measurement: "Chest", size: "S", min: 96, max: 100, unit: "cm" as const },
      { measurement: "Chest", size: "M", min: 101, max: 105, unit: "cm" as const },
    ],
  };
}

const FAKE_IMAGE = { url: "https://example.com/test.jpg", altText: "Test product", width: 800, height: 800, fileSize: 1000, sortOrder: 0 };

async function makeProduct(opts: { stock?: number; pricePaisa?: number; withChart?: boolean } = {}): Promise<{
  productId: string;
  variantS: string;
  variantM: string;
  skuS: string;
}> {
  const k = uniq();
  let sizeChartId: string | null = null;
  if (opts.withChart) {
    const chart = await createSizeChart(chartInput(`Order Chart ${k}`), ACTOR);
    sizeChartId = chart.id;
  }
  const input: ProductSaveInput = {
    title: `Order Test Tee ${k}`,
    handle: `order-test-tee-${k}`,
    status: "active",
    optionNames: ["Size", "Colour"],
    optionValues: {
      Size: [
        { value: "S", swatchHex: null, order: 0 },
        { value: "M", swatchHex: null, order: 1 },
      ],
      Colour: [{ value: "Black", swatchHex: null, order: 0 }],
    },
    variants: [
      { variantKey: "S|Black", optionValues: { Size: "S", Colour: "Black" }, sku: `ORD-T${k}-S`, pricePaisa: opts.pricePaisa ?? 125000, weightGrams: 200, stock: opts.stock ?? 10 },
      { variantKey: "M|Black", optionValues: { Size: "M", Colour: "Black" }, sku: `ORD-T${k}-M`, pricePaisa: opts.pricePaisa ?? 125000, weightGrams: 200, stock: opts.stock ?? 10 },
    ],
    images: [FAKE_IMAGE],
    ...(sizeChartId ? { sizeChartId } : {}),
  };
  const product = await createProduct(input, ACTOR);
  const variants = await prisma.variant.findMany({ where: { productId: product.id }, orderBy: { position: "asc" } });
  return { productId: product.id, variantS: variants[0].id, variantM: variants[1].id, skuS: variants[0].sku };
}

function checkoutFor(variantId: string, quantity: number, overrides: Partial<CheckoutInput> = {}): CheckoutInput {
  const k = uniq();
  return {
    lines: [{ variantId, quantity }],
    customer: { email: `buyer-${k}@example.com`, firstName: "Test", lastName: "Buyer", phone: "01712345678" },
    shippingAddress: {
      fullName: "Test Buyer",
      phone: "01712 345678",
      addressLine1: "House 1, Road 2, Dhanmondi",
      district: "Dhaka",
      division: "Dhaka",
      postalCode: "1205",
    },
    shippingMethod: "standard",
    paymentMethod: "cod",
    idempotencyKey: `idem-${k}-${randomUUID()}`,
    ...overrides,
  };
}

async function stockOf(variantId: string) {
  const level = await prisma.inventoryLevel.findFirst({ where: { variantId } });
  return { onHand: level!.onHand, reserved: level!.reserved };
}

async function cleanDb() {
  const tables = [
    "audit_logs", "notification_logs", "order_lines", "order_status_history",
    "payment_transactions", "shipments", "return_requests", "invoices",
    "orders", "order_number_counters", "inventory_levels", "variants", "images",
    "products", "size_chart_versions", "size_charts", "categories", "collections",
    "customers", "price_lists", "locations", "users", "store_settings",
    "shipping_rates", "shipping_zones", "import_jobs", "sku_counters",
    "themes", "theme_versions", "theme_preview_tokens", "theme_render_logs",
    "notification_templates", "newsletter_subscribers", "stock_notify_requests",
  ];
  for (const t of tables) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${t}" CASCADE`);
  }
}

describeDb("orders service (live Postgres 16)", () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL !== TEST_URL) {
      throw new Error("DATABASE_URL must equal TEST_DATABASE_URL when running these tests (run via `npm test` in packages/db).");
    }
    execSync(`npx prisma migrate deploy --schema ${SCHEMA_PATH}`, {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: TEST_URL },
      stdio: "pipe",
    });
    prisma = new PrismaClient({ datasources: { db: { url: TEST_URL } } });
    await cleanDb();
    await prisma.user.create({ data: { id: ACTOR.id, email: ACTOR.email, name: "Test Admin", role: "Owner" } });
    await prisma.location.create({ data: { id: "loc-main", name: "Main Warehouse", address: "Dhaka", isDefault: true } });
    // Online payment (bkash) is disabled by default — enable it for the
    // reservation-expiry tests. No credentials: simulation only.
    await setPaymentGateway("bkash", { enabled: true }, ACTOR);
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("hex");
  }, 120_000);

  afterAll(async () => {
    await cleanDb().catch(() => undefined);
    await prisma?.$disconnect();
  });

  it("issues sequential order numbers (ORD-10001 first)", async () => {
    const a = await nextOrderNumber();
    const b = await nextOrderNumber();
    expect(a).toMatch(ORDER_NUMBER_RE);
    expect(Number(b.split("-")[1])).toBe(Number(a.split("-")[1]) + 1);
  });

  it("creates an order, reserves stock, and writes history + audit", async () => {
    const { variantS } = await makeProduct({ stock: 10 });
    const order = await createOrder(checkoutFor(variantS, 1), ACTOR);
    expect(order.orderNumber).toMatch(ORDER_NUMBER_RE);
    expect(order.status).toBe("pending_payment");
    expect(order.paymentStatus).toBe("unpaid");
    expect(order.subtotalPaisa).toBe(125000);
    expect(order.shippingPaisa).toBe(7000); // standard flat, below the ৳2,000 free threshold
    expect(order.totalPaisa).toBe(132000);
    expect(order.lines).toHaveLength(1);
    expect(order.lines[0].size).toBe("S");
    expect(order.lines[0].colour).toBe("Black");
    expect(order.lines[0].unitPricePaisa).toBe(125000);
    expect(order.statusHistory).toHaveLength(1);
    expect(order.statusHistory[0].toStatus).toBe("pending_payment");
    expect(order.createdAtDhaka).toMatch(/2026/);
    const stock = await stockOf(variantS);
    expect(stock).toEqual({ onHand: 10, reserved: 1 });
    const audit = await prisma.auditLog.findFirst({ where: { action: "order.create", entityId: order.id } });
    expect(audit).not.toBeNull();
  });

  it("writes the size chart version on the order line at order time", async () => {
    const { variantS } = await makeProduct({ stock: 5, withChart: true });
    const order = await createOrder(checkoutFor(variantS, 1), ACTOR);
    expect(order.lines[0].sizeChartVersion).toBe(1);
    expect(order.lines[0].size).toBe("S");
  });

  it("gives free standard shipping at or above ৳2,000", async () => {
    const { variantS } = await makeProduct({ stock: 10, pricePaisa: 210000 });
    const order = await createOrder(checkoutFor(variantS, 1), ACTOR);
    expect(order.shippingPaisa).toBe(0);
    expect(order.totalPaisa).toBe(210000);
  });

  it("is idempotent on idempotencyKey — no second order, no second reservation", async () => {
    const { variantS } = await makeProduct({ stock: 10 });
    const input = checkoutFor(variantS, 1);
    const first = await createOrder(input, ACTOR);
    const second = await createOrder(input, ACTOR);
    expect(second.id).toBe(first.id);
    expect(second.orderNumber).toBe(first.orderNumber);
    expect(await prisma.order.count({ where: { idempotencyKey: input.idempotencyKey } })).toBe(1);
    expect((await stockOf(variantS)).reserved).toBe(1);
  });

  it("fails the whole order with 'Only N left' when stock is short", async () => {
    const { variantS } = await makeProduct({ stock: 3 });
    const before = await prisma.order.count({ where: { lines: { some: { variantId: variantS } } } });
    await expect(createOrder(checkoutFor(variantS, 4), ACTOR)).rejects.toThrowError(/Only 3 left/);
    expect(await prisma.order.count({ where: { lines: { some: { variantId: variantS } } } })).toBe(before);
    expect((await stockOf(variantS)).reserved).toBe(0);
  });

  it("rejects an unknown district, a bad phone, and a disabled payment method", async () => {
    const { variantS } = await makeProduct({ stock: 5 });
    const badDistrict = checkoutFor(variantS, 1);
    badDistrict.shippingAddress.district = "Gotham";
    await expect(createOrder(badDistrict, ACTOR)).rejects.toThrowError(OrderValidationError);
    const badPhone = checkoutFor(variantS, 1);
    badPhone.shippingAddress.phone = "12345";
    await expect(createOrder(badPhone, ACTOR)).rejects.toThrowError(OrderValidationError);
    await expect(createOrder(checkoutFor(variantS, 1, { paymentMethod: "nagad" }), ACTOR)).rejects.toThrowError(
      /not available/
    );
  });

  it("passes the 50-orders-for-10-units concurrency test: exactly 10 succeed", async () => {
    const { variantS } = await makeProduct({ stock: 10 });
    const attempts = await Promise.allSettled(
      Array.from({ length: 50 }, () => createOrder(checkoutFor(variantS, 1), ACTOR))
    );
    const succeeded = attempts.filter((r) => r.status === "fulfilled");
    const failed = attempts.filter((r) => r.status === "rejected");
    expect(succeeded).toHaveLength(10);
    expect(failed).toHaveLength(40);
    for (const f of failed) {
      expect((f as PromiseRejectedResult).reason.message).toMatch(/Only \d+ left/);
    }
    expect((await stockOf(variantS)).reserved).toBe(10);
    expect(await prisma.order.count({ where: { lines: { some: { variantId: variantS } } } })).toBe(10);
  }, 120_000);

  it("confirm converts the reservation to a sale and is idempotent", async () => {
    const { variantS } = await makeProduct({ stock: 5 });
    const order = await createOrder(checkoutFor(variantS, 2, { paymentMethod: "bkash" }), ACTOR);
    const key = `confirm-${uniq()}-${randomUUID()}`;
    const confirmed = await confirmOrderPayment(order.id, {
      gateway: "bkash",
      gatewayReference: "BKASH-TRX-1",
      amountPaisa: order.totalPaisa,
      idempotencyKey: key,
      actor: ACTOR,
    });
    expect(confirmed.paymentStatus).toBe("paid");
    expect(confirmed.status).toBe("paid");
    expect(await stockOf(variantS)).toEqual({ onHand: 3, reserved: 0 });
    // Duplicate confirm: same result, stock untouched.
    const again = await confirmOrderPayment(order.id, {
      gateway: "bkash",
      gatewayReference: "BKASH-TRX-1",
      amountPaisa: order.totalPaisa,
      idempotencyKey: key,
      actor: ACTOR,
    });
    expect(again.paymentStatus).toBe("paid");
    expect(await stockOf(variantS)).toEqual({ onHand: 3, reserved: 0 });
    expect(await prisma.paymentTransaction.count({ where: { orderId: order.id, status: "paid" } })).toBe(1);
  });

  it("confirm rejects an amount that does not match the order total", async () => {
    const { variantS } = await makeProduct({ stock: 5 });
    const order = await createOrder(checkoutFor(variantS, 1, { paymentMethod: "bkash" }), ACTOR);
    await expect(
      confirmOrderPayment(order.id, {
        gateway: "bkash",
        gatewayReference: "BKASH-TRX-2",
        amountPaisa: order.totalPaisa - 100,
        idempotencyKey: `confirm-${uniq()}`,
        actor: ACTOR,
      })
    ).rejects.toThrowError(/does not match the order total/);
    expect((await getOrder(order.id))!.paymentStatus).toBe("unpaid");
  });

  it("fail releases the reservation and keeps the order retryable", async () => {
    const { variantS } = await makeProduct({ stock: 5 });
    const order = await createOrder(checkoutFor(variantS, 2, { paymentMethod: "bkash" }), ACTOR);
    const failed = await failOrderPayment(order.id, { reason: "Card declined", idempotencyKey: `fail-${uniq()}` });
    expect(failed.paymentStatus).toBe("payment_failed");
    expect(failed.status).toBe("pending_payment"); // retryable
    expect(await stockOf(variantS)).toEqual({ onHand: 5, reserved: 0 });
  });

  it("COD orders have no reservation expiry; online orders expire and release", async () => {
    const { variantS } = await makeProduct({ stock: 5 });
    const cod = await createOrder(checkoutFor(variantS, 1, { paymentMethod: "cod" }), ACTOR);
    expect(cod.reservationExpiresAt).toBeNull();
    const online = await createOrder(checkoutFor(variantS, 1, { paymentMethod: "bkash" }), ACTOR);
    expect(online.reservationExpiresAt).not.toBeNull();
    await prisma.order.update({ where: { id: online.id }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    expect(await releaseExpiredReservations()).toBe(1);
    expect(await releaseExpiredReservations()).toBe(0); // second run finds nothing (idempotent)
    const expired = await getOrder(online.id);
    expect(expired!.status).toBe("cancelled");
    expect((await stockOf(variantS)).reserved).toBe(1); // only the COD reservation remains
    expect((await getOrder(cod.id))!.status).toBe("pending_payment");
  });

  it("validates status transitions and allows the COD preparing path", async () => {
    const { variantS } = await makeProduct({ stock: 5 });
    const order = await createOrder(checkoutFor(variantS, 1), ACTOR);
    await expect(setOrderStatus(order.id, "delivered", ACTOR)).rejects.toThrowError(/Cannot move order/);
    const preparing = await setOrderStatus(order.id, "preparing", ACTOR, "COD confirmed");
    expect(preparing.status).toBe("preparing");
    const shipped = await setOrderStatus(order.id, "shipped", ACTOR);
    expect(shipped.status).toBe("shipped");
    const history = await prisma.orderStatusHistory.findMany({ where: { orderId: order.id }, orderBy: { createdAt: "asc" } });
    expect(history.map((h) => h.toStatus)).toEqual(["pending_payment", "preparing", "shipped"]);
  });

  it("lists, searches, filters by date (Dhaka) and exports CSV", async () => {
    const { variantS } = await makeProduct({ stock: 10 });
    const a = await createOrder(checkoutFor(variantS, 1), ACTOR);
    const b = await createOrder(checkoutFor(variantS, 1, { paymentMethod: "bkash" }), ACTOR);
    await confirmOrderPayment(b.id, {
      gateway: "bkash",
      gatewayReference: "BKASH-TRX-3",
      amountPaisa: b.totalPaisa,
      idempotencyKey: `confirm-${uniq()}`,
      actor: ACTOR,
    });
    const paid = await listOrders({ status: "paid" });
    expect(paid.items.some((o) => o.id === b.id)).toBe(true);
    expect(paid.items.some((o) => o.id === a.id)).toBe(false);
    const found = await listOrders({ search: a.orderNumber });
    expect(found.items).toHaveLength(1);
    const todayDhaka = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Dhaka",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const ranged = await listOrders({ from: "2026-01-01", to: todayDhaka });
    expect(ranged.total).toBeGreaterThanOrEqual(2);
    const byNumber = await getOrderByNumber(a.orderNumber);
    expect(byNumber?.id).toBe(a.id);
    const csv = await exportOrdersCsv({});
    expect(csv.split("\n")[0]).toContain("order_number");
    expect(csv).toContain(a.orderNumber);
    expect(csv).toContain(b.orderNumber);
  });

  it("ships, delivers, refunds with restock, and returns", async () => {
    const { variantS } = await makeProduct({ stock: 4 });
    const order = await createOrder(checkoutFor(variantS, 2, { paymentMethod: "bkash" }), ACTOR);
    await confirmOrderPayment(order.id, {
      gateway: "bkash",
      gatewayReference: "BKASH-TRX-4",
      amountPaisa: order.totalPaisa,
      idempotencyKey: `confirm-${uniq()}`,
      actor: ACTOR,
    });
    expect(await stockOf(variantS)).toEqual({ onHand: 2, reserved: 0 });
    const { shipment, order: shipped } = await createShipment(order.id, { carrier: "Pathao", trackingNumber: "DT123" }, ACTOR);
    expect(shipped.status).toBe("shipped");
    expect(shipped.fulfilmentStatus).toBe("fulfilled");
    const delivered = await markShipmentDelivered(shipment.id, ACTOR);
    expect(delivered.status).toBe("delivered");
    // Partial refund of one line unit restocks one unit.
    const lineId = delivered.lines[0].id;
    const { order: refunded, refundedPaisa } = await refundOrder(order.id, ACTOR, {
      lines: [{ orderLineId: lineId, quantity: 1 }],
    });
    expect(refundedPaisa).toBe(125000);
    expect(refunded.paymentStatus).toBe("partially_refunded");
    expect(await stockOf(variantS)).toEqual({ onHand: 3, reserved: 0 });
    // Full refund of the rest.
    const { order: fullyRefunded } = await refundOrder(order.id, ACTOR, {});
    expect(fullyRefunded.paymentStatus).toBe("refunded");
    expect(fullyRefunded.status).toBe("refunded");
    expect(await stockOf(variantS)).toEqual({ onHand: 4, reserved: 0 });
    await expect(refundOrder(order.id, ACTOR, {})).rejects.toThrowError(/no payment to refund|already fully refunded/);
  });

  it("cancel releases a pending reservation; cancel after shipping is refused", async () => {
    const { variantS } = await makeProduct({ stock: 3 });
    const order = await createOrder(checkoutFor(variantS, 2), ACTOR);
    const cancelled = await cancelOrder(order.id, ACTOR, { restock: true });
    expect(cancelled.status).toBe("cancelled");
    expect(await stockOf(variantS)).toEqual({ onHand: 3, reserved: 0 });
    const paid = await createOrder(checkoutFor(variantS, 1, { paymentMethod: "bkash" }), ACTOR);
    await confirmOrderPayment(paid.id, {
      gateway: "bkash",
      gatewayReference: "BKASH-TRX-5",
      amountPaisa: paid.totalPaisa,
      idempotencyKey: `confirm-${uniq()}`,
      actor: ACTOR,
    });
    await createShipment(paid.id, { carrier: "Pathao", trackingNumber: "DT999" }, ACTOR);
    await expect(cancelOrder(paid.id, ACTOR, { restock: true })).rejects.toThrowError(/already shipped/);
  });

  it("handles a return: restock on receipt, refund to the original method", async () => {
    const { variantS } = await makeProduct({ stock: 2 });
    const order = await createOrder(checkoutFor(variantS, 1, { paymentMethod: "bkash" }), ACTOR);
    await confirmOrderPayment(order.id, {
      gateway: "bkash",
      gatewayReference: "BKASH-TRX-6",
      amountPaisa: order.totalPaisa,
      idempotencyKey: `confirm-${uniq()}`,
      actor: ACTOR,
    });
    const { shipment } = await createShipment(order.id, { carrier: "Pathao", trackingNumber: "DT555" }, ACTOR);
    await markShipmentDelivered(shipment.id, ACTOR);
    const delivered = await getOrder(order.id);
    const ret = await requestReturn(order.id, { lines: [{ orderLineId: delivered!.lines[0].id, quantity: 1 }], reason: "Wrong size" }, ACTOR);
    expect(ret.status).toBe("requested");
    const { returnRequest, order: returned } = await receiveReturn(ret.id, ACTOR, { restock: true, refundPaisa: 125000 });
    expect(returnRequest.status).toBe("refunded");
    expect(returnRequest.restocked).toBe(true);
    expect(returned.status).toBe("returned");
    expect(await stockOf(variantS)).toEqual({ onHand: 2, reserved: 0 });
  });

  it("runPendingOrderJobs expires reservations and is safe to run twice", async () => {
    const { variantS } = await makeProduct({ stock: 2 });
    const order = await createOrder(checkoutFor(variantS, 1, { paymentMethod: "bkash" }), ACTOR);
    await prisma.order.update({ where: { id: order.id }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    await runPendingOrderJobs();
    expect((await getOrder(order.id))!.status).toBe("cancelled");
    await runPendingOrderJobs();
    expect((await getOrder(order.id))!.status).toBe("cancelled");
  });

  it("invoice data is sequential and idempotent", async () => {
    const { variantS } = await makeProduct({ stock: 2 });
    const a = await createOrder(checkoutFor(variantS, 1), ACTOR);
    const b = await createOrder(checkoutFor(variantS, 1), ACTOR);
    const first = await getOrderInvoiceData(a.id);
    const second = await getOrderInvoiceData(b.id);
    expect(first.invoiceNumber).toMatch(/^INV-\d+$/);
    expect(Number(second.invoiceNumber.split("-")[1])).toBe(Number(first.invoiceNumber.split("-")[1]) + 1);
    const again = await getOrderInvoiceData(a.id);
    expect(again.invoiceNumber).toBe(first.invoiceNumber);
    expect(first.store.businessName).toBe("Rarehaul");
  });

  it("records order notifications as NOT SENT (sending is not connected)", async () => {
    await ensureNotificationTemplates();
    const { variantS } = await makeProduct({ stock: 2 });
    const order = await createOrder(checkoutFor(variantS, 1), ACTOR);
    const logs = await prisma.notificationLog.findMany({ where: { orderId: order.id } });
    expect(logs.length).toBeGreaterThanOrEqual(1);
    expect(logs.every((l) => l.status === "not_sent")).toBe(true);
    expect(logs[0].reason).toMatch(/not connected/);
    const rendered = await triggerNotification("order_placed_email", {
      orderNumber: order.orderNumber,
      customerFirstName: "Test",
      customerEmail: "buyer@example.com",
      totalPaisa: order.totalPaisa,
      orderId: order.id,
    });
    expect(rendered.sent).toBe(false);
    expect(rendered.body).toContain(order.orderNumber);
  });
});

describeDb("inventory service (live Postgres 16)", () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL !== TEST_URL) {
      throw new Error("DATABASE_URL must equal TEST_DATABASE_URL when running these tests (run via `npm test` in packages/db).");
    }
    prisma = new PrismaClient({ datasources: { db: { url: TEST_URL } } });
    await cleanDb();
    await prisma.user.create({ data: { id: ACTOR.id, email: ACTOR.email, name: "Test Admin", role: "Owner" } });
    await prisma.location.create({ data: { id: "loc-main", name: "Main Warehouse", address: "Dhaka", isDefault: true } });
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("hex");
  }, 120_000);

  afterAll(async () => {
    await cleanDb().catch(() => undefined);
    await prisma?.$disconnect();
  });

  it("reserve / release / convert use one conditional update each", async () => {
    const { variantS } = await makeProduct({ stock: 5 });
    expect(await getAvailable(variantS)).toMatchObject({ onHand: 5, reserved: 0, available: 5 });
    expect(await reserveStock(variantS, 3)).toEqual({ ok: true });
    expect(await reserveStock(variantS, 3)).toEqual({ ok: false, available: 2 });
    expect(await releaseReservation(variantS, 1)).toMatchObject({ ok: true, available: 3 });
    expect(await convertReservationToSale(variantS, 2)).toMatchObject({ ok: true });
    expect(await stockOf(variantS)).toEqual({ onHand: 3, reserved: 0 });
    // Converting more than reserved fails closed.
    expect(await convertReservationToSale(variantS, 1)).toMatchObject({ ok: false });
    // Restock adds on hand.
    await restock(variantS, 2, undefined, "received", ACTOR);
    expect(await stockOf(variantS)).toEqual({ onHand: 5, reserved: 0 });
  });

  it("checkLowStock flags at/below the threshold and records an alert", async () => {
    const { variantS } = await makeProduct({ stock: 2 });
    // Default threshold from catalogue seed is 2; available 2 is at the threshold.
    expect(await checkLowStock(variantS)).toBe(true);
    const alert = await prisma.notificationLog.findFirst({ where: { key: "low_stock_email" } });
    expect(alert).not.toBeNull();
    expect(alert!.status).toBe("not_sent");
    await restock(variantS, 10, undefined, "received", ACTOR);
    expect(await checkLowStock(variantS)).toBe(false);
  });
});

describeDb("settings service (live Postgres 16)", () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL !== TEST_URL) {
      throw new Error("DATABASE_URL must equal TEST_DATABASE_URL when running these tests (run via `npm test` in packages/db).");
    }
    prisma = new PrismaClient({ datasources: { db: { url: TEST_URL } } });
    await cleanDb();
    await prisma.user.create({ data: { id: ACTOR.id, email: ACTOR.email, name: "Test Admin", role: "Owner" } });
    await prisma.location.create({ data: { id: "loc-main", name: "Main Warehouse", address: "Dhaka", isDefault: true } });
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("hex");
  }, 120_000);

  afterAll(async () => {
    await cleanDb().catch(() => undefined);
    await prisma?.$disconnect();
  });

  it("returns defaults when unset, and round-trips a checkout setting", async () => {
    const defaults = await getCheckoutSettings();
    expect(defaults).toMatchObject({ guestCheckout: true, phoneRequired: true, minOrderPaisa: 0, maxQtyPerItem: 10, reservationMinutes: 15 });
    await setSetting("checkout", { ...defaults, maxQtyPerItem: 5 }, ACTOR);
    expect((await getCheckoutSettings()).maxQtyPerItem).toBe(5);
    await expect(setSetting("checkout", { maxQtyPerItem: 0 }, ACTOR)).rejects.toThrow(/Invalid value/);
    await expect(setSetting("no_such_key", {}, ACTOR)).rejects.toThrow(/Unknown setting key/);
    const tax = await getTaxSettings();
    expect(tax).toEqual({ vatRateBps: 0, priceIncludesTax: false });
  });

  it("seeds the Bangladesh shipping zone with the announced rates", async () => {
    const zones = await getShippingSettings();
    expect(zones).toHaveLength(1);
    expect(zones[0].name).toBe("Bangladesh (all districts)");
    expect(zones[0].districts).toHaveLength(64);
    const byMethod = Object.fromEntries(zones[0].rates.map((r) => [r.method, r]));
    expect(byMethod.standard).toMatchObject({ kind: "free_above", flatPaisa: 7000, freeAbovePaisa: 200000 });
    expect(byMethod.express).toMatchObject({ kind: "flat", flatPaisa: 15000 });
    expect(byMethod.pickup).toMatchObject({ kind: "flat", flatPaisa: 0 });
  });

  it("stores gateway credentials encrypted and returns only masked values", async () => {
    await setPaymentGateway("sslcommerz", { enabled: true, credentials: { store_id: "test-store", store_passwd: "s3cr3t-passwd" } }, ACTOR);
    const settings = await getPaymentSettings();
    expect(settings.sslcommerz.enabled).toBe(true);
    expect(settings.sslcommerz.hasCredentials).toBe(true);
    expect(settings.sslcommerz.maskedCredentials?.store_passwd).toBe("s3cr…sswd");
    expect(JSON.stringify(settings)).not.toContain("s3cr3t-passwd");
    // The raw stored value is ciphertext, never the plain secret.
    const raw = await prisma.storeSetting.findUnique({ where: { key: "payment_gateways" } });
    expect(JSON.stringify(raw!.value)).not.toContain("s3cr3t-passwd");
    expect(JSON.stringify(raw!.value)).toContain("v1:");
    // COD is enabled by default with no credentials.
    expect(settings.cod.enabled).toBe(true);
    expect(settings.cod.hasCredentials).toBe(false);
  });
});
