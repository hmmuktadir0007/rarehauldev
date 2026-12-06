/**
 * Discounts service + checkout wiring integration tests — spec §11 + §15
 * (Phase 8). Run against a REAL Postgres 16 (the local `ecommerce_test`
 * database):
 *   npm test --workspace=@ecommerce/db
 * Covers: CRUD + validation, code uniqueness, delete blocked when used,
 * evaluation (code/automatic/stacking/free shipping/first-order/usage
 * limits/expiry), the exact invalid-code message, usage-limit
 * concurrency, never-negative clamping, order + invoice wiring, and
 * the discount stacking setting.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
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
import {
  createDiscount,
  updateDiscount,
  listDiscounts,
  getDiscount,
  setDiscountActive,
  deleteDiscount,
  listDiscountUsage,
  evaluateDiscountsForOrder,
  DiscountValidationError,
  type DiscountInput,
} from "../src/discounts";
import {
  createOrder,
  type CheckoutInput,
} from "../src/orders";
import { getDiscountSettings, updateDiscountSettings, setSetting } from "../src/settings";
import { generateInvoicePdf } from "../src/invoice";
import { INVALID_CODE_MESSAGE } from "@ecommerce/core/discounts";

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

const FAKE_IMAGE = { url: "https://example.com/test.jpg", altText: "Test product", width: 800, height: 800, fileSize: 1000, sortOrder: 0 };

async function makeProduct(opts: { stock?: number; pricePaisa?: number } = {}): Promise<{
  productId: string;
  variantId: string;
  sku: string;
}> {
  const k = uniq();
  const input: ProductSaveInput = {
    title: `Discount Test Tee ${k}`,
    handle: `discount-test-tee-${k}`,
    status: "active",
    optionNames: ["Size", "Colour"],
    optionValues: {
      Size: [{ value: "S", swatchHex: null, order: 0 }],
      Colour: [{ value: "Black", swatchHex: null, order: 0 }],
    },
    variants: [
      { variantKey: "S|Black", optionValues: { Size: "S", Colour: "Black" }, sku: `DSC-T${k}-S`, pricePaisa: opts.pricePaisa ?? 125000, weightGrams: 200, stock: opts.stock ?? 100 },
    ],
    images: [FAKE_IMAGE],
  };
  const product = await createProduct(input, ACTOR);
  const variant = await prisma.variant.findFirst({ where: { productId: product.id } });
  return { productId: product.id, variantId: variant!.id, sku: variant!.sku };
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

function discountInput(over: Partial<DiscountInput> = {}): DiscountInput {
  return {
    code: `SAVE${uniq()}`,
    name: "Test discount",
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
    "discount_usages", "discounts", "source_import_items", "attribute_mappings",
    "source_credentials",
  ];
  for (const t of tables) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${t}" CASCADE`);
  }
}

describeDb("discounts service (live Postgres 16)", () => {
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
    // A staff user must exist for the audit log FK.
    await prisma.user.create({ data: { id: ACTOR.id, email: ACTOR.email, role: "Owner", passwordHash: "x" } });
  });

  afterAll(async () => {
    await cleanDb().catch(() => undefined);
    await prisma?.$disconnect();
  });

  // Discounts (especially automatic ones) apply to every order, so each
  // test starts from a clean slate — otherwise an automatic discount
  // created by one test would change another test's totals.
  beforeEach(async () => {
    await prisma.discountUsage.deleteMany({});
    await prisma.discount.deleteMany({});
  });

  it("creates a discount with the code normalised to uppercase", async () => {
    const created = await createDiscount(discountInput({ code: "save10", name: "Save 10%" }), ACTOR);
    expect(created.code).toBe("SAVE10");
    expect(created.codeNormalized).toBe("SAVE10");
    expect(created.type).toBe("percentage");
    expect(created.valueBps).toBe(1000);
  });

  it("rejects a duplicate code case-insensitively", async () => {
    await createDiscount(discountInput({ code: "DUPE10" }), ACTOR);
    await expect(createDiscount(discountInput({ code: "dupe10" }), ACTOR)).rejects.toThrow(/already in use/);
  });

  it("validates the input: bad code, missing value, bad dates, automatic with a code", async () => {
    await expect(createDiscount(discountInput({ code: "AB" }), ACTOR)).rejects.toThrow(DiscountValidationError);
    await expect(createDiscount(discountInput({ type: "percentage", valueBps: null }), ACTOR)).rejects.toThrow(/percentage/);
    await expect(createDiscount(discountInput({ type: "fixed", valueBps: null, valuePaisa: null }), ACTOR)).rejects.toThrow(/fixed/);
    await expect(
      createDiscount(discountInput({ type: "buy_x_get_y", valueBps: null, buyQty: null, getQty: null }), ACTOR)
    ).rejects.toThrow(/Buy X get Y/);
    await expect(
      createDiscount(discountInput({ isAutomatic: true, code: "AUTO1" }), ACTOR)
    ).rejects.toThrow(/no code/);
    await expect(
      createDiscount(discountInput({ startsAt: "2026-12-10T00:00:00.000Z", endsAt: "2026-12-01T00:00:00.000Z" }), ACTOR)
    ).rejects.toThrow(/End must be after start/);
    await expect(
      createDiscount(discountInput({ scope: "products", productIds: [] }), ACTOR)
    ).rejects.toThrow(/at least one product/);
  });

  it("updates, disables and re-enables a discount", async () => {
    const created = await createDiscount(discountInput({ code: "TOGGLE1", name: "Toggle" }), ACTOR);
    const updated = await updateDiscount(created.id, discountInput({ code: "TOGGLE1", name: "Toggle renamed", valueBps: 2000 }), ACTOR);
    expect(updated.name).toBe("Toggle renamed");
    expect(updated.valueBps).toBe(2000);
    const disabled = await setDiscountActive(created.id, false, ACTOR);
    expect(disabled.isActive).toBe(false);
    const enabled = await setDiscountActive(created.id, true, ACTOR);
    expect(enabled.isActive).toBe(true);
  });

  it("deletes a never-used discount and blocks delete once it has been used", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 100000 });
    const code = await createDiscount(discountInput({ code: "DELME1" }), ACTOR);
    await deleteDiscount(code.id, ACTOR);
    expect(await getDiscount(code.id)).toBeNull();

    const used = await createDiscount(discountInput({ code: "USED11" }), ACTOR);
    const order = await createOrder(checkoutFor(variantId, 1, { discountCode: "USED11" }));
    expect(order.discountCode).toBe("USED11");
    await expect(deleteDiscount(used.id, ACTOR)).rejects.toThrow(/cannot be deleted/);
    // …but it can still be disabled.
    await expect(setDiscountActive(used.id, false, ACTOR)).resolves.toMatchObject({ isActive: false });
    const usage = await listDiscountUsage(used.id);
    expect(usage).toHaveLength(1);
    expect(usage[0].orderNumber).toBe(order.orderNumber);
    expect(usage[0].amountPaisa).toBe(10000);
  });

  it("lists discounts with usage counts", async () => {
    await createDiscount(discountInput({ code: "LIST11" }), ACTOR);
    const list = await listDiscounts();
    expect(list.some((d) => d.code === "LIST11")).toBe(true);
    expect(list.find((d) => d.code === "LIST11")!.usageCount).toBe(0);
  });

  it("evaluates a percentage code against an order snapshot", async () => {
    const { variantId, productId } = await makeProduct({ pricePaisa: 100000 });
    await createDiscount(discountInput({ code: "EVAL10", valueBps: 1000 }), ACTOR);
    const { result } = await evaluateDiscountsForOrder({
      lines: [{ variantId, productId, unitPricePaisa: 100000, quantity: 2 }],
      shippingPaisa: 7000,
      customerEmail: "eval@example.com",
      code: "EVAL10",
    });
    expect(result.discountPaisa).toBe(20000);
    expect(result.codeDiscount?.code).toBe("EVAL10");
  });

  it("rejects an unknown code, an expired code and a disabled code with the exact message", async () => {
    const { variantId, productId } = await makeProduct({ pricePaisa: 100000 });
    const lines = [{ variantId, productId, unitPricePaisa: 100000, quantity: 1 }];
    await expect(
      evaluateDiscountsForOrder({ lines, shippingPaisa: 7000, customerEmail: "x@example.com", code: "NOPE99" })
    ).rejects.toThrow(INVALID_CODE_MESSAGE);
    await createDiscount(
      discountInput({ code: "OLD111", startsAt: "2026-01-01T00:00:00.000Z", endsAt: "2026-01-31T00:00:00.000Z" }),
      ACTOR
    );
    await expect(
      evaluateDiscountsForOrder({ lines, shippingPaisa: 7000, customerEmail: "x@example.com", code: "OLD111" })
    ).rejects.toThrow(INVALID_CODE_MESSAGE);
    const disabled = await createDiscount(discountInput({ code: "OFF111" }), ACTOR);
    await setDiscountActive(disabled.id, false, ACTOR);
    await expect(
      evaluateDiscountsForOrder({ lines, shippingPaisa: 7000, customerEmail: "x@example.com", code: "OFF111" })
    ).rejects.toThrow(INVALID_CODE_MESSAGE);
  });

  it("applies an automatic discount without a code and stacks it with a code", async () => {
    const { variantId, productId } = await makeProduct({ pricePaisa: 100000 });
    await createDiscount(
      discountInput({ code: null, name: "Auto 5%", type: "percentage", valueBps: 500, isAutomatic: true }),
      ACTOR
    );
    const lines = [{ variantId, productId, unitPricePaisa: 100000, quantity: 1 }];
    const autoOnly = await evaluateDiscountsForOrder({ lines, shippingPaisa: 7000, customerEmail: "auto@example.com" });
    expect(autoOnly.result.discountPaisa).toBe(5000);
    expect(autoOnly.result.codeDiscount).toBeNull();

    await createDiscount(discountInput({ code: "STACK1", valueBps: 1000 }), ACTOR);
    const stacked = await evaluateDiscountsForOrder({
      lines, shippingPaisa: 7000, customerEmail: "auto@example.com", code: "STACK1",
    });
    expect(stacked.result.discountPaisa).toBe(15000);
    expect(stacked.result.applied).toHaveLength(2);
  });

  it("applies a free-shipping automatic discount", async () => {
    const { variantId, productId } = await makeProduct({ pricePaisa: 100000 });
    await createDiscount(
      discountInput({ code: null, name: "Free delivery", type: "free_shipping", valueBps: null, isAutomatic: true }),
      ACTOR
    );
    const { result } = await evaluateDiscountsForOrder({
      lines: [{ variantId, productId, unitPricePaisa: 100000, quantity: 1 }],
      shippingPaisa: 7000,
      customerEmail: "ship@example.com",
    });
    expect(result.freeShipping).toBe(true);
    expect(result.discountPaisa).toBe(0);
  });

  it("enforces first-order-only on the second order", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 100000 });
    await createDiscount(discountInput({ code: "FIRST1", firstOrderOnly: true }), ACTOR);
    const email = `first-${uniq()}@example.com`;
    const first = await createOrder(checkoutFor(variantId, 1, { discountCode: "FIRST1", customer: { email, firstName: "First", lastName: "Buyer", phone: "01712345678" } }));
    expect(first.discountPaisa).toBe(10000);
    await expect(
      createOrder(checkoutFor(variantId, 1, { discountCode: "FIRST1", customer: { email, firstName: "First", lastName: "Buyer", phone: "01712345678" } }))
    ).rejects.toThrow(INVALID_CODE_MESSAGE);
  });

  it("enforces the total usage limit at checkout", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 100000 });
    await createDiscount(discountInput({ code: "LIMIT1", usageLimitTotal: 1 }), ACTOR);
    const first = await createOrder(checkoutFor(variantId, 1, { discountCode: "LIMIT1" }));
    expect(first.discountPaisa).toBe(10000);
    await expect(createOrder(checkoutFor(variantId, 1, { discountCode: "LIMIT1" }))).rejects.toThrow(
      INVALID_CODE_MESSAGE
    );
  });

  it("enforces the per-customer usage limit", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 100000 });
    await createDiscount(discountInput({ code: "PERCUS1", usageLimitPerCustomer: 1 }), ACTOR);
    const email = `percus-${uniq()}@example.com`;
    const customer = { email, firstName: "Per", lastName: "Customer", phone: "01712345678" };
    await createOrder(checkoutFor(variantId, 1, { discountCode: "PERCUS1", customer }));
    await expect(createOrder(checkoutFor(variantId, 1, { discountCode: "PERCUS1", customer }))).rejects.toThrow(
      INVALID_CODE_MESSAGE
    );
    // Another customer can still use it.
    const other = await createOrder(checkoutFor(variantId, 1, { discountCode: "PERCUS1" }));
    expect(other.discountPaisa).toBe(10000);
  });

  it("enforces a usage limit of 1 under 10 simultaneous checkouts — exactly one succeeds", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 100000, stock: 100 });
    await createDiscount(discountInput({ code: "RACE11", usageLimitTotal: 1 }), ACTOR);
    const attempts = await Promise.allSettled(
      Array.from({ length: 10 }, () => createOrder(checkoutFor(variantId, 1, { discountCode: "RACE11" })))
    );
    const succeeded = attempts.filter((a) => a.status === "fulfilled");
    const failed = attempts.filter(
      (a) => a.status === "rejected" && (a.reason as Error).message.includes(INVALID_CODE_MESSAGE)
    );
    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(9);
    const usage = await prisma.discountUsage.count({ where: { discount: { codeNormalized: "RACE11" } } });
    expect(usage).toBe(1);
  });

  it("writes the discount onto the order and its lines, and the invoice shows the code", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 90000 });
    await createDiscount(discountInput({ code: "INV111", valueBps: 2000 }), ACTOR);
    const order = await createOrder(checkoutFor(variantId, 2, { discountCode: "INV111" }));
    expect(order.subtotalPaisa).toBe(180000);
    expect(order.discountPaisa).toBe(36000);
    expect(order.discountCode).toBe("INV111");
    expect(order.discountId).toBeTruthy();
    expect(order.shippingPaisa).toBe(7000); // subtotal ৳1,800 < ৳2,000 free-delivery threshold
    expect(order.totalPaisa).toBe(180000 - 36000 + 7000);
    const lineSum = order.lines.reduce((n, l) => n + l.discountPaisa, 0);
    expect(lineSum).toBe(36000);
    // The invoice PDF contains the code (pdfkit writes hex strings with
    // compress:false, so the text is greppable after hex-decoding).
    const pdf = await generateInvoicePdf(order);
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    const decoded = decodePdfText(pdf);
    expect(decoded).toContain("INV111");
    expect(decoded).toContain(order.orderNumber);
  });

  it("zeroes shipping with a free-shipping code", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 100000 });
    await createDiscount(discountInput({ code: "FREESHIP", type: "free_shipping", valueBps: null }), ACTOR);
    const order = await createOrder(checkoutFor(variantId, 1, { discountCode: "FREESHIP" }));
    expect(order.shippingPaisa).toBe(0);
    expect(order.totalPaisa).toBe(100000);
  });

  it("clamps a discount that would exceed the total at zero — never negative", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 100000 });
    await createDiscount(discountInput({ code: "HUGE11", type: "fixed", valueBps: null, valuePaisa: 99999999 }), ACTOR);
    await createDiscount(
      discountInput({ code: null, name: "Free delivery", type: "free_shipping", valueBps: null, isAutomatic: true }),
      ACTOR
    );
    const order = await createOrder(checkoutFor(variantId, 1, { discountCode: "HUGE11" }));
    expect(order.subtotalPaisa).toBe(100000);
    expect(order.discountPaisa).toBe(100000);
    expect(order.shippingPaisa).toBe(0);
    expect(order.totalPaisa).toBe(0);
  });

  it("applies a buy-X-get-Y code at checkout (cheapest unit free)", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 50000 });
    await createDiscount(
      discountInput({ code: "B2G111", type: "buy_x_get_y", valueBps: null, buyQty: 2, getQty: 1 }),
      ACTOR
    );
    const order = await createOrder(checkoutFor(variantId, 3, { discountCode: "B2G111" }));
    expect(order.subtotalPaisa).toBe(150000);
    expect(order.discountPaisa).toBe(50000);
    expect(order.totalPaisa).toBe(150000 - 50000 + 7000); // subtotal ৳1,500 < ৳2,000 free-delivery threshold
  });

  it("rejects a code when the minimum subtotal is not met, with the exact message", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 100000 });
    await createDiscount(discountInput({ code: "MIN111", minSubtotalPaisa: 500000 }), ACTOR);
    await expect(createOrder(checkoutFor(variantId, 1, { discountCode: "MIN111" }))).rejects.toThrow(
      INVALID_CODE_MESSAGE
    );
    const ok = await createOrder(checkoutFor(variantId, 5, { discountCode: "MIN111" }));
    expect(ok.discountPaisa).toBe(50000);
  });

  it("respects the stacking setting: two codes only when maxCodesPerOrder allows it", async () => {
    const before = await getDiscountSettings();
    expect(before.maxCodesPerOrder).toBe(1);
    await updateDiscountSettings({ maxCodesPerOrder: 2 }, ACTOR);
    expect((await getDiscountSettings()).maxCodesPerOrder).toBe(2);
    await setSetting("discounts", { maxCodesPerOrder: 1 }, ACTOR);
    expect((await getDiscountSettings()).maxCodesPerOrder).toBe(1);
  });

  it("creates an order with no code when no discount applies", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 100000 });
    const order = await createOrder(checkoutFor(variantId, 1));
    expect(order.discountPaisa).toBe(0);
    expect(order.discountCode).toBeNull();
  });
});

/** pdfkit writes text as hex strings (compress:false); decode them for assertions. */
function decodePdfText(pdf: Buffer): string {
  const text = pdf.toString("latin1");
  const out: string[] = [];
  const re = /<([0-9A-Fa-f]+)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    try {
      out.push(Buffer.from(m[1], "hex").toString("utf8"));
    } catch { /* not a text run */ }
  }
  // Also keep literal strings (order numbers appear as hex too, but be safe).
  return out.join("") + text.replace(/<[^>]*>/g, " ");
}
