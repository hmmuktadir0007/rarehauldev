/**
 * Phase 6 checkout tests (spec §3.6/§9/§10/§12/§15).
 * Pure: simulation-token verification, checkout input validation
 * (the same Zod schema POST /api/checkout enforces), totals
 * rendering incl. COD fee and free-above shipping.
 * Integration (test DB, skipped when TEST_DATABASE_URL is unset):
 * the Prisma-backed WebhookIdempotencyStore — a duplicate webhook
 * returns the stored result, and a record survives a fresh store
 * instance (i.e. a server restart); guest order lookup matches on
 * order number + email only.
 */
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { calcTotals, checkoutInputSchema, shippingQuote } from "@ecommerce/core/checkout";
import { formatBDT } from "@ecommerce/core/money";
import { simulationToken, verifySimulationToken } from "@ecommerce/payments";

const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const hasDb = TEST_URL !== "";
if (hasDb) process.env.DATABASE_URL = TEST_URL;
process.env.ENCRYPTION_KEY =
  process.env.ENCRYPTION_KEY ?? Buffer.alloc(32, 7).toString("hex");

const BASE_INPUT = {
  lines: [{ variantId: "variant-1", quantity: 2 }],
  customer: { email: "customer@example.com", firstName: "Test", phone: "01712345678" },
  shippingAddress: {
    fullName: "Test Customer",
    phone: "01712345678",
    addressLine1: "House 1, Road 2",
    district: "Dhaka",
    division: "Dhaka",
  },
  shippingMethod: "standard",
  paymentMethod: "cod",
  idempotencyKey: "test-key-1",
} as const;

describe("simulation tokens", () => {
  it("verifies a token the adapter issued for the same gateway + order", () => {
    const token = simulationToken("sslcommerz", "ORD-10001");
    expect(verifySimulationToken("sslcommerz", "ORD-10001", token)).toBe(true);
  });
  it("rejects a forged token", () => {
    expect(verifySimulationToken("sslcommerz", "ORD-10001", "0".repeat(32))).toBe(false);
  });
  it("rejects a token issued for another order or gateway", () => {
    const token = simulationToken("sslcommerz", "ORD-10001");
    expect(verifySimulationToken("sslcommerz", "ORD-10002", token)).toBe(false);
    expect(verifySimulationToken("bkash", "ORD-10001", token)).toBe(false);
  });
});

describe("checkout input validation (POST /api/checkout)", () => {
  it("accepts a valid guest COD order", () => {
    expect(checkoutInputSchema.safeParse(BASE_INPUT).success).toBe(true);
  });
  it("normalises a BD phone number", () => {
    const parsed = checkoutInputSchema.safeParse({
      ...BASE_INPUT,
      shippingAddress: { ...BASE_INPUT.shippingAddress, phone: "01712 345678" },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.shippingAddress.phone).toBe("+8801712345678");
  });
  it("rejects an invalid phone number", () => {
    const parsed = checkoutInputSchema.safeParse({
      ...BASE_INPUT,
      shippingAddress: { ...BASE_INPUT.shippingAddress, phone: "12345" },
    });
    expect(parsed.success).toBe(false);
  });
  it("rejects a district that is not in Bangladesh", () => {
    const parsed = checkoutInputSchema.safeParse({
      ...BASE_INPUT,
      shippingAddress: { ...BASE_INPUT.shippingAddress, district: "Springfield" },
    });
    expect(parsed.success).toBe(false);
  });
  it("rejects a division that does not match the district", () => {
    const parsed = checkoutInputSchema.safeParse({
      ...BASE_INPUT,
      shippingAddress: { ...BASE_INPUT.shippingAddress, district: "Chattogram", division: "Dhaka" },
    });
    expect(parsed.success).toBe(false);
  });
  it("accepts an alias district spelling (Jessore → Jashore)", () => {
    const parsed = checkoutInputSchema.safeParse({
      ...BASE_INPUT,
      shippingAddress: { ...BASE_INPUT.shippingAddress, district: "Jessore", division: "Khulna" },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.shippingAddress.district).toBe("Jashore");
  });
  it("rejects more than 10 of one item and an empty bag", () => {
    expect(
      checkoutInputSchema.safeParse({ ...BASE_INPUT, lines: [{ variantId: "v", quantity: 11 }] }).success
    ).toBe(false);
    expect(checkoutInputSchema.safeParse({ ...BASE_INPUT, lines: [] }).success).toBe(false);
  });
  it("rejects a bad email and an unknown shipping method", () => {
    expect(
      checkoutInputSchema.safeParse({ ...BASE_INPUT, customer: { email: "not-an-email" } }).success
    ).toBe(false);
    expect(checkoutInputSchema.safeParse({ ...BASE_INPUT, shippingMethod: "pigeon" }).success).toBe(false);
  });
});

describe("totals rendering", () => {
  const standardFreeAbove = [
    { method: "standard", kind: "free_above" as const, flatPaisa: 7000, perKgPaisa: null, freeAbovePaisa: 200000, estimatedDaysMin: 2, estimatedDaysMax: 3, isActive: true },
    { method: "express", kind: "flat" as const, flatPaisa: 15000, perKgPaisa: null, freeAbovePaisa: null, estimatedDaysMin: 1, estimatedDaysMax: 1, isActive: true },
    { method: "pickup", kind: "flat" as const, flatPaisa: 0, perKgPaisa: null, freeAbovePaisa: null, estimatedDaysMin: 0, estimatedDaysMax: 0, isActive: true },
  ];
  it("charges ৳70 standard shipping below the free threshold and ৳0 above it", () => {
    const below = shippingQuote({ zone: standardFreeAbove, method: "standard", subtotalPaisa: 125000, weightGrams: 500 });
    const above = shippingQuote({ zone: standardFreeAbove, method: "standard", subtotalPaisa: 250000, weightGrams: 500 });
    expect(below?.ratePaisa).toBe(7000);
    expect(above?.ratePaisa).toBe(0);
    expect(formatBDT(7000)).toBe("৳70");
  });
  it("applies the COD fee to the total and formats it", () => {
    const totals = calcTotals({
      lines: [{ unitPricePaisa: 125000, quantity: 1 }],
      shippingPaisa: 7000,
      taxRateBps: 0,
      priceIncludesTax: false,
      codFeePaisa: 5000,
    });
    expect(totals.totalPaisa).toBe(137000);
    expect(formatBDT(totals.totalPaisa)).toBe("৳1,370");
    expect(formatBDT(totals.codFeePaisa)).toBe("৳50");
  });
  it("adds VAT on top when prices exclude tax", () => {
    const totals = calcTotals({
      lines: [{ unitPricePaisa: 100000, quantity: 1 }],
      shippingPaisa: 0,
      taxRateBps: 500,
      priceIncludesTax: false,
      codFeePaisa: 0,
    });
    expect(totals.taxPaisa).toBe(5000);
    expect(totals.totalPaisa).toBe(105000);
  });
});

describe.skipIf(!hasDb)("PrismaWebhookStore (webhook idempotency)", () => {
  let prisma: import("@prisma/client").PrismaClient;
  let store: InstanceType<typeof import("../webhook-store").PrismaWebhookStore>;
  let orderNumber = "";
  let orderId = "";
  let customerEmail = "";

  beforeAll(async () => {
    const { PrismaClient } = await import("@prisma/client");
    prisma = new PrismaClient({ datasources: { db: { url: TEST_URL } } });
    const { PrismaWebhookStore } = await import("../webhook-store");
    store = new PrismaWebhookStore();
    orderNumber = `ORD-T${Date.now()}`;
    const order = await prisma.order.create({
      data: {
        orderNumber,
        status: "pending_payment",
        paymentStatus: "unpaid",
        fulfilmentStatus: "unfulfilled",
        subtotalPaisa: 125000,
        totalPaisa: 132000,
        shippingPaisa: 7000,
        currency: "BDT",
        paymentMethod: "sslcommerz",
        idempotencyKey: `webhook-test-${Date.now()}`,
        customer: { create: { email: (customerEmail = `webhook-test-${Date.now()}@example.com`) } },
      },
    });
    orderId = order.id;
  });

  afterAll(async () => {
    await prisma.paymentTransaction.deleteMany({ where: { orderId } }).catch(() => undefined);
    await prisma.order.deleteMany({ where: { id: orderId } }).catch(() => undefined);
    if (customerEmail) await prisma.customer.deleteMany({ where: { email: customerEmail } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  it("returns null for an unknown key", async () => {
    expect(await store.findByIdempotencyKey(`nope-${Date.now()}`)).toBeNull();
  });

  it("persists a record so a fresh store instance (a restart) finds it", async () => {
    const { PrismaWebhookStore } = await import("../webhook-store");
    const key = `ssl-${orderNumber}`;
    await store.record(key, "sslcommerz", `VAL-${orderNumber}`, { orderId: orderNumber, status: "paid" });
    const fresh = new PrismaWebhookStore();
    const found = await fresh.findByIdempotencyKey(key);
    expect(found).toEqual({ orderId: orderNumber, status: "paid" });
    expect(await fresh.findByGatewayReference("sslcommerz", `VAL-${orderNumber}`)).toEqual({
      orderId: orderNumber,
      status: "paid",
    });
    const row = await prisma.paymentTransaction.findFirst({
      where: { idempotencyKey: `webhook-store:${key}` },
    });
    expect(row?.gateway).toBe("sslcommerz");
    // The persisted row is deliberately NOT a payment (status "received",
    // outcome in rawPayload) so it can never collide with
    // confirmOrderPayment's by-reference dedup or count as a paid
    // transaction; the store still round-trips the outcome.
    expect(row?.status).toBe("received");
    expect((row?.rawPayload as { webhookStatus?: string } | null)?.webhookStatus).toBe("paid");
  });

  it("a duplicate record does not create a second transaction row", async () => {
    const key = `dup-${orderNumber}`;
    await store.record(key, "bkash", `PAY-${orderNumber}`, { orderId: orderNumber, status: "failed" });
    await store.record(key, "bkash", `PAY-${orderNumber}`, { orderId: orderNumber, status: "failed" });
    const rows = await prisma.paymentTransaction.findMany({
      where: { idempotencyKey: `webhook-store:${key}` },
    });
    expect(rows).toHaveLength(1);
    expect(await store.findByIdempotencyKey(key)).toEqual({ orderId: orderNumber, status: "failed" });
  });

  it("guest lookup matches order number + email only", async () => {
    const { getGuestOrder } = await import("../checkout-server");
    const customer = await prisma.customer.findFirst({
      where: { orders: { some: { id: orderId } } },
      select: { email: true },
    });
    const email = customer?.email ?? "";
    expect((await getGuestOrder(orderNumber, email))?.orderNumber).toBe(orderNumber);
    expect(await getGuestOrder(orderNumber, "someone-else@example.com")).toBeNull();
    expect(await getGuestOrder("ORD-99999", email)).toBeNull();
  });
});
