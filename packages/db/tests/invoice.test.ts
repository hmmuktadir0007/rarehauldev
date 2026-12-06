/**
 * Invoice PDF tests — spec §12 (Phase 6).
 * The PDF must open in a real reader: starts with %PDF, has a valid
 * xref table, and contains the order number, invoice number and totals.
 * Invoice numbers are sequential and idempotent per order.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { createProduct, type ProductSaveInput, type Actor } from "../src/catalogue";
import { createOrder, getOrder, type CheckoutInput } from "../src/orders";
import { ensureInvoice, generateInvoicePdf, generatePackingSlipPdf, generateShippingLabelPdf, getInvoicePdf } from "../src/invoice";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(TEST_DIR, "..", "..", "..");
const SCHEMA_PATH = join(REPO_ROOT, "packages/db/prisma/schema.prisma");
const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const hasDb = Boolean(TEST_URL);
const describeDb = hasDb ? describe : describe.skip;

let prisma: PrismaClient;
const ACTOR: Actor = { id: "user-test-admin", email: "test-admin@store.local", role: "Owner" };
let n = 0;

async function makeOrder() {
  const k = ++n;
  const product = await createProduct(
    {
      title: `Invoice Tee ${k}`,
      handle: `invoice-tee-${k}`,
      status: "active",
      optionNames: ["Size"],
      optionValues: { Size: [{ value: "M", swatchHex: null, order: 0 }] },
      variants: [
        { variantKey: "M", optionValues: { Size: "M" }, sku: `INV-T${k}-M`, pricePaisa: 150000, weightGrams: 200, stock: 5 },
      ],
      images: [{ url: "https://example.com/test.jpg", altText: "Tee", width: 800, height: 800, fileSize: 1000, sortOrder: 0 }],
    } as ProductSaveInput,
    ACTOR
  );
  const variant = await prisma.variant.findFirstOrThrow({ where: { productId: product.id } });
  const input: CheckoutInput = {
    lines: [{ variantId: variant.id, quantity: 1 }],
    customer: { email: `inv-${k}@example.com`, firstName: "Invoice", phone: "01712345678" },
    shippingAddress: {
      fullName: "Invoice Buyer",
      phone: "01712345678",
      addressLine1: "House 1, Road 2",
      district: "Dhaka",
      division: "Dhaka",
      postalCode: "1205",
    },
    shippingMethod: "standard",
    paymentMethod: "cod",
    idempotencyKey: `inv-${k}-${randomUUID()}`,
  };
  return createOrder(input, ACTOR);
}

async function cleanDb() {
  const tables = [
    "audit_logs", "notification_logs", "order_lines", "order_status_history",
    "payment_transactions", "shipments", "return_requests", "invoices",
    "orders", "order_number_counters", "inventory_levels", "variants", "images",
    "products", "size_chart_versions", "size_charts", "categories", "collections",
    "customers", "price_lists", "locations", "users", "store_settings",
    "shipping_rates", "shipping_zones", "notification_templates",
  ];
  for (const t of tables) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${t}" CASCADE`);
  }
}

/** Extract readable text from a pdfkit PDF: content streams hold text as
 *  hex strings split by kerning adjustments, so decode and re-join them. */
function pdfText(buf: Buffer): string {
  const raw = buf.toString("latin1");
  const parts: string[] = [];
  const re = /<([0-9a-fA-F\s]+)>|\((?:\\.|[^\\()])*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    if (m[1] !== undefined) {
      const hex = m[1].replace(/\s/g, "");
      if (hex.length % 2 === 0 && hex.length > 0) parts.push(Buffer.from(hex, "hex").toString("latin1"));
    } else {
      parts.push(m[0].slice(1, -1).replace(/\\([()\\])/g, "$1"));
    }
  }
  return parts.join("");
}
function assertValidPdf(buf: Buffer) {
  expect(buf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  const text = buf.toString("latin1");
  expect(text).toContain("%%EOF");
  const xrefAt = text.indexOf("xref");
  expect(xrefAt).toBeGreaterThan(-1);
  const trailerAt = text.indexOf("trailer", xrefAt);
  expect(trailerAt).toBeGreaterThan(xrefAt);
  // Every xref entry offset must point at an object header ("N 0 obj").
  const xrefSection = text.slice(xrefAt, trailerAt);
  const lines = xrefSection.split("\n").slice(1);
  const offsets = lines
    .map((l) => l.trim())
    .filter((l) => /^\d{10} \d{5} n/.test(l)) // in-use entries only; the free entry points at offset 0
    .map((l) => Number(l.slice(0, 10)));
  expect(offsets.length).toBeGreaterThan(3);
  for (const off of offsets) {
    expect(text.slice(off, off + 20)).toMatch(/^\d+ 0 obj/);
  }
}

describeDb("invoice PDFs (live Postgres 16)", () => {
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
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("hex");
  }, 120_000);

  afterAll(async () => {
    await cleanDb().catch(() => undefined);
    await prisma?.$disconnect();
  });

  it("generates a valid invoice PDF with sequential, idempotent numbers", async () => {
    const a = await makeOrder();
    const b = await makeOrder();
    const invA = await ensureInvoice(a.id);
    const invB = await ensureInvoice(b.id);
    expect(invA.invoiceNumber).toMatch(/^INV-\d+$/);
    expect(Number(invB.invoiceNumber.split("-")[1])).toBe(Number(invA.invoiceNumber.split("-")[1]) + 1);
    expect((await ensureInvoice(a.id)).invoiceNumber).toBe(invA.invoiceNumber);
    expect((await ensureInvoice(a.id)).id).toBe(invA.id);

    const view = await getOrder(a.id);
    const pdf = await generateInvoicePdf(view!);
    assertValidPdf(pdf);
    const text = pdfText(pdf);
    expect(text).toContain(a.orderNumber);
    expect(text).toContain(invA.invoiceNumber);
    expect(text).toContain("Rarehaul");
    // getInvoicePdf returns the same invoice number for the same order.
    const again = await getInvoicePdf(a.id);
    assertValidPdf(again);
    expect(pdfText(again)).toContain(invA.invoiceNumber);
  });

  it("generates valid packing-slip and shipping-label PDFs", async () => {
    const order = await makeOrder();
    const view = await getOrder(order.id);
    const slip = await generatePackingSlipPdf(view!);
    assertValidPdf(slip);
    expect(pdfText(slip)).toContain("Packing Slip");
    expect(pdfText(slip)).toContain(order.orderNumber);
    const label = await generateShippingLabelPdf(view!, { carrier: "Pathao", trackingNumber: "DT777" });
    assertValidPdf(label);
    expect(pdfText(label)).toContain("DT777");
    expect(pdfText(label)).toContain("SHIP TO");
  });

  it("refuses an invoice for an unknown order", async () => {
    await expect(ensureInvoice(randomUUID())).rejects.toThrow(/Order not found/);
    await expect(getInvoicePdf(randomUUID())).rejects.toThrow(/Order not found/);
  });
});
