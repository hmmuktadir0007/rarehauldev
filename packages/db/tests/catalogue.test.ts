/**
 * Catalogue integration tests — spec §5, §5.2, §6.1, §6.3, §9.
 * Run against a REAL Postgres 16 (the local `ecommerce_test` database):
 *   TEST_DATABASE_URL=postgresql://ecommerce:ecommerce_dev@localhost:5432/ecommerce_test \
 *   npm test --workspace=@ecommerce/db
 * The suite is skipped with a clear message when TEST_DATABASE_URL is unset.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execSync } from "node:child_process";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { PrismaClient } from "@prisma/client";
import {
  createProduct,
  updateProduct,
  publishProduct,
  deleteProduct,
  restoreProduct,
  duplicateProduct,
  bulkProducts,
  previewBulkPriceChange,
  createCategory,
  deleteCategory,
  createCollection,
  collectionProducts,
  listInventory,
  adjustInventory,
  listAudit,
  CatalogueValidationError,
  VersionConflictError,
  type ProductSaveInput,
  type VariantRowInput,
  type Actor,
} from "../src/catalogue";
import { processImage } from "../src/image-processing";
import { LocalDiskStorage } from "../src/storage";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(TEST_DIR, "..", "..", ".."); // packages/db/tests -> repo root
const SCHEMA_PATH = join(REPO_ROOT, "packages/db/prisma/schema.prisma");
const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const hasDb = Boolean(TEST_URL);
const describeDb = hasDb ? describe : describe.skip;

let prisma: PrismaClient;
const ACTOR: Actor = { id: "user-test-admin", email: "test-admin@store.local", role: "Owner" };

function variantRows(
  axes: Array<{ name: string; values: string[] }>,
  pricePaisa = 125000,
  prefix = "TST"
): VariantRowInput[] {
  const rows: VariantRowInput[] = [];
  const walk = (idx: number, acc: Record<string, string>) => {
    if (idx === axes.length) {
      const key = axes.map((a) => acc[a.name]).join("|");
      const sku = [prefix, ...axes.map((a) => acc[a.name].toUpperCase().replace(/[^A-Z0-9]/g, ""))].join("-");
      rows.push({
        variantKey: key,
        optionValues: { ...acc },
        sku,
        pricePaisa,
        compareAtPaisa: null,
        barcode: null,
        weightGrams: 180,
        stock: 10,
        status: "active",
        position: rows.length,
      });
      return;
    }
    for (const v of axes[idx].values) {
      acc[axes[idx].name] = v;
      walk(idx + 1, acc);
    }
    delete acc[axes[idx].name];
  };
  walk(0, {});
  return rows;
}

/** Every productInput() call gets a unique handle + SKU prefix so tests
 *  never clash with each other; only the deliberate duplicate tests reuse
 *  a handle/SKU, and they do it explicitly. */
let productCounter = 0;
function productInput(overrides: Partial<ProductSaveInput> = {}): ProductSaveInput {
  productCounter++;
  const n = productCounter;
  const prefix = `T${n}`;
  const axes = [
    { name: "Size", values: ["XS", "S", "M", "L", "XL"] },
    { name: "Colour", values: ["Black", "White", "Red", "Blue"] },
    { name: "Material", values: ["Cotton", "Blend", "Linen"] },
  ];
  return {
    title: `Test 3-Axis Tee ${n}`,
    handle: `test-3-axis-tee-${n}`,
    description: "<p>A test tee</p>",
    status: "draft",
    brand: "Rarehaul",
    productType: "T-Shirt",
    tags: ["test", "sale"],
    gender: "men",
    optionNames: axes.map((a) => a.name),
    optionValues: Object.fromEntries(
      axes.map((a) => [a.name, a.values.map((v, i) => ({ value: v, swatchHex: null, order: i }))])
    ),
    variants: variantRows(axes, 125000, prefix),
    images: [],
    ...overrides,
  };
}

async function cleanDb() {
  const tables = ["audit_logs", "order_lines", "orders", "inventory_levels", "variants", "images", "products", "collections", "size_charts", "categories", "customers", "price_lists", "locations", "users"];
  for (const t of tables) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${t}" CASCADE`);
  }
}

describeDb("catalogue service (live Postgres 16)", () => {
  beforeAll(async () => {
    // The catalogue module's Prisma client resolves DATABASE_URL at import
    // time, so the runner must export DATABASE_URL=TEST_DATABASE_URL in the
    // shell (see package.json "test" script) — setting it here is too late.
    if (process.env.DATABASE_URL !== TEST_URL) {
      throw new Error(
        "DATABASE_URL must equal TEST_DATABASE_URL when running these tests (run via `npm test` in packages/db)."
      );
    }
    // Apply migrations to the test database.
    execSync(`npx prisma migrate deploy --schema ${SCHEMA_PATH}`, {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: TEST_URL },
      stdio: "pipe",
    });
    prisma = new PrismaClient({ datasources: { db: { url: TEST_URL } } });
    await cleanDb();
    await prisma.user.create({ data: { id: ACTOR.id, email: ACTOR.email, name: "Test Admin", role: "Owner" } });
    await prisma.location.create({ data: { id: "loc-main", name: "Main Warehouse", address: "Dhaka", isDefault: true } });
  }, 120_000);

  afterAll(async () => {
    await cleanDb().catch(() => undefined);
    await prisma?.$disconnect();
  });

  it("creates a product with 3 axes and 60 variants, with inventory + audit", async () => {
    const product = await createProduct(productInput(), ACTOR);
    expect(product.version).toBe(1);
    const full = await prisma.product.findUnique({
      where: { id: product.id },
      include: { variants: { include: { inventory: true } } },
    });
    expect(full!.variants).toHaveLength(60);
    expect(full!.variants.every((v) => v.inventory.length === 1 && v.inventory[0].onHand === 10)).toBe(true);
    expect(new Set(full!.variants.map((v) => v.sku)).size).toBe(60);
    const audit = await listAudit({ entity: "Product", entityId: product.id });
    expect(audit.items.some((a) => a.action === "product.create")).toBe(true);
  });

  it("rejects duplicate SKU (case-insensitive) naming the existing product", async () => {
    const first = await createProduct(productInput({ title: "First", handle: "dup-sku-first" }), ACTOR);
    const firstVariant = await prisma.variant.findFirst({ where: { productId: first.id }, orderBy: { position: "asc" } });
    const clash = productInput({ title: "Second", handle: "dup-sku-second" });
    clash.variants[0].sku = firstVariant!.sku.toLowerCase(); // same SKU, different case
    await expect(createProduct(clash, ACTOR)).rejects.toThrowError(/already used by product "First"/);
  });

  it("rejects duplicate handle and duplicate barcode", async () => {
    await createProduct(productInput({ title: "Handle One", handle: "dup-handle" }), ACTOR);
    await expect(createProduct(productInput({ title: "Handle Two", handle: "dup-handle" }), ACTOR)).rejects.toThrowError(
      /already used by product "Handle One"/
    );
    const withBarcode = productInput({ title: "Barcode One", handle: "barcode-one" });
    withBarcode.variants[0].barcode = "8901030895463"; // valid EAN-13
    await createProduct(withBarcode, ACTOR);
    const clash = productInput({ title: "Barcode Two", handle: "barcode-two" });
    clash.variants[3].barcode = "8901030895463";
    await expect(createProduct(clash, ACTOR)).rejects.toThrowError(/Barcode .* already used/);
  });

  it("enforces §6.1 validation rules", async () => {
    // compare-at below price
    const badCompare = productInput({ title: "Bad Compare", handle: "bad-compare" });
    badCompare.variants[0].compareAtPaisa = 1000;
    await expect(createProduct(badCompare, ACTOR)).rejects.toThrowError(/compare-at price must be greater/);
    // negative stock case
    const badStock = productInput({ title: "Bad Stock", handle: "bad-stock" });
    badStock.variants[0].stock = -1;
    await expect(createProduct(badStock, ACTOR)).rejects.toThrowError(/stock/i);
    // short title
    await expect(createProduct(productInput({ title: "AB", handle: "bad-title" }), ACTOR)).rejects.toThrowError(/Title must be at least 3/);
    // zero price
    const zeroPrice = productInput({ title: "Zero Price", handle: "zero-price" });
    zeroPrice.variants = variantRows([{ name: "Size", values: ["S"] }], 0, "TZP");
    await expect(createProduct(zeroPrice, ACTOR)).rejects.toThrowError(/price/i);
  });

  it("rejects a grid over the 250-variant limit", async () => {
    const tooBig = productInput({ title: "Too Big", handle: "too-big" });
    const axes = [
      { name: "Size", values: Array.from({ length: 10 }, (_, i) => `S${i}`) },
      { name: "Colour", values: Array.from({ length: 10 }, (_, i) => `C${i}`) },
      { name: "Material", values: ["A", "B", "C"] },
    ];
    tooBig.optionNames = axes.map((a) => a.name);
    tooBig.optionValues = Object.fromEntries(
      axes.map((a) => [a.name, a.values.map((v, i) => ({ value: v, swatchHex: null, order: i }))])
    );
    tooBig.variants = variantRows(axes);
    await expect(createProduct(tooBig, ACTOR)).rejects.toThrowError(/At most 250 variants/);
  });

  it("refuses to publish without an image; publishes with one", async () => {
    const draft = await createProduct(productInput({ title: "No Image", handle: "no-image" }), ACTOR);
    await expect(publishProduct(draft.id, ACTOR)).rejects.toThrowError(/At least one image/);
    const withImage = productInput({ title: "With Image", handle: "with-image" });
    withImage.images = [{ url: "/uploads/test.jpg", altText: "Test tee", width: 1200, height: 1200, fileSize: 1000, sortOrder: 0 }];
    const p2 = await createProduct(withImage, ACTOR);
    const published = await publishProduct(p2.id, ACTOR);
    expect(published.status).toBe("active");
    expect(published.publishedAt).not.toBeNull();
  });

  it("optimistic locking: stale version fails, fresh version succeeds, no lost update", async () => {
    const created = await createProduct(productInput({ title: "Lock Test", handle: "lock-test" }), ACTOR);
    const stale = productInput({ title: "Stale Edit", handle: "lock-test" });
    await expect(updateProduct(created.id, stale, ACTOR, 99)).rejects.toBeInstanceOf(VersionConflictError);
    const afterStale = await prisma.product.findUnique({ where: { id: created.id } });
    expect(afterStale!.title).toBe("Lock Test"); // nothing was written
    const fresh = productInput({ title: "Fresh Edit", handle: "lock-test" });
    const updated = await updateProduct(created.id, fresh, ACTOR, 1);
    expect(updated.version).toBe(2);
    expect(updated.title).toBe("Fresh Edit");
  });

  it("adding a value generates only new combinations; existing SKUs untouched", async () => {
    const created = await createProduct(productInput({ title: "Grow Axes", handle: "grow-axes" }), ACTOR);
    const before = await prisma.variant.findMany({ where: { productId: created.id }, select: { sku: true, variantKey: true } });
    const edit = productInput({ title: "Grow Axes", handle: "grow-axes" });
    edit.optionNames = ["Size", "Colour", "Material"];
    edit.optionValues = {
      Size: ["XS", "S", "M", "L", "XL"].map((v, i) => ({ value: v, swatchHex: null, order: i })),
      Colour: ["Black", "White", "Red", "Blue", "Green"].map((v, i) => ({ value: v, swatchHex: null, order: i })),
      Material: ["Cotton", "Blend", "Linen"].map((v, i) => ({ value: v, swatchHex: null, order: i })),
    };
    edit.variants = variantRows([
      { name: "Size", values: ["XS", "S", "M", "L", "XL"] },
      { name: "Colour", values: ["Black", "White", "Red", "Blue", "Green"] },
      { name: "Material", values: ["Cotton", "Blend", "Linen"] },
    ]);
    // Keep the original SKUs for the original 60 rows.
    const skuByKey = new Map(before.map((b) => [b.variantKey, b.sku]));
    for (const row of edit.variants) {
      const old = skuByKey.get(row.variantKey);
      if (old) row.sku = old;
    }
    await updateProduct(created.id, edit, ACTOR, 1);
    const after = await prisma.variant.findMany({ where: { productId: created.id } });
    expect(after).toHaveLength(75); // 60 + 5 sizes x 1 new colour x 3 materials
    const kept = after.filter((v) => skuByKey.has(v.variantKey));
    expect(kept).toHaveLength(60);
    expect(kept.every((v) => skuByKey.get(v.variantKey) === v.sku)).toBe(true);
  });

  it("deleting a variant row removes it; archiving when orders reference it", async () => {
    const created = await createProduct(productInput({ title: "Row Delete", handle: "row-delete" }), ACTOR);
    const all = await prisma.variant.findMany({ where: { productId: created.id } });
    // Reference one variant from an order.
    const customer = await prisma.customer.create({ data: { email: "buyer@example.com" } });
    const order = await prisma.order.create({
      data: { orderNumber: "ORD-TEST-1", customerId: customer.id, subtotalPaisa: 125000, totalPaisa: 125000 },
    });
    await prisma.orderLine.create({
      data: { orderId: order.id, variantId: all[0].id, productTitle: "Row Delete", sku: all[0].sku, quantity: 1, unitPricePaisa: 125000 },
    });
    const edit = productInput({ title: "Row Delete", handle: "row-delete" });
    edit.variants = edit.variants.filter((v) => v.variantKey !== all[0].variantKey && v.variantKey !== all[1].variantKey);
    await updateProduct(created.id, edit, ACTOR, 1);
    const remaining = await prisma.variant.findMany({ where: { productId: created.id } });
    expect(remaining).toHaveLength(59); // 60 - 1 deleted; the ordered one stays, archived
    const ordered = remaining.find((v) => v.id === all[0].id);
    expect(ordered?.status).toBe("archived");
    expect(remaining.some((v) => v.id === all[1].id)).toBe(false);
  });

  it("soft-deletes and restores within 30 days; refuses after 30 days", async () => {
    const created = await createProduct(productInput({ title: "Soft Delete", handle: "soft-delete" }), ACTOR);
    await deleteProduct(created.id, ACTOR);
    const deleted = await prisma.product.findUnique({ where: { id: created.id } });
    expect(deleted!.isDeleted).toBe(true);
    const restored = await restoreProduct(created.id, ACTOR);
    expect(restored.isDeleted).toBe(false);
    expect(restored.status).toBe("draft");
    await deleteProduct(created.id, ACTOR);
    await prisma.product.update({
      where: { id: created.id },
      data: { deletedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) },
    });
    await expect(restoreProduct(created.id, ACTOR)).rejects.toThrowError(/more than 30 days/);
  });

  it("soft-deleted handle/SKU stay reserved until purged (no purge in the service)", async () => {
    const first = productInput({ title: "Reserved", handle: "reserved-identity" });
    const created = await createProduct(first, ACTOR);
    await deleteProduct(created.id, ACTOR);
    // Same handle AND same variant SKUs as the trashed product: rejected,
    // naming the trashed product (the DB unique indexes on
    // lower(handle)/lower(sku) have no isDeleted exception).
    const again = productInput({ title: "Reserved Again", handle: "reserved-identity" });
    again.variants = first.variants;
    let caught: unknown;
    try {
      await createProduct(again, ACTOR);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(CatalogueValidationError);
    const errors = (caught as CatalogueValidationError).errors;
    expect(errors).toContain('Handle "reserved-identity" is already used by product "Reserved"');
    expect(errors.some((m) => m.startsWith('SKU "') && m.endsWith('is already used by product "Reserved"'))).toBe(true);
  });

  it("duplicates a product with -COPY SKUs and draft status", async () => {
    const created = await createProduct(productInput({ title: "Original", handle: "original" }), ACTOR);
    const copy = await duplicateProduct(created.id, ACTOR);
    expect(copy.handle).toMatch(/^original-copy/);
    expect(copy.status).toBe("draft");
    const copyVariants = await prisma.variant.findMany({ where: { productId: copy.id } });
    expect(copyVariants).toHaveLength(60);
    expect(copyVariants.every((v) => v.sku.endsWith("-COPY"))).toBe(true);
    expect(copyVariants.every((v) => v.barcode === null)).toBe(true);
  });

  it("blocks category delete when products use it; enforces 4-level depth", async () => {
    const root = await createCategory({ name: "Cat Root" }, ACTOR);
    const l2 = await createCategory({ name: "Cat L2", parentId: root.id }, ACTOR);
    const l3 = await createCategory({ name: "Cat L3", parentId: l2.id }, ACTOR);
    const l4 = await createCategory({ name: "Cat L4", parentId: l3.id }, ACTOR);
    await expect(createCategory({ name: "Cat L5", parentId: l4.id }, ACTOR)).rejects.toThrowError(/at most 4 levels/);
    const inCat = productInput({ title: "In Category", handle: "in-category", categoryId: root.id });
    await createProduct(inCat, ACTOR);
    await expect(deleteCategory(root.id, ACTOR)).rejects.toThrowError(/move or delete its subcategories|product\(s\) use it/);
    await deleteCategory(l4.id, ACTOR);
    await deleteCategory(l3.id, ACTOR);
    await deleteCategory(l2.id, ACTOR);
    await expect(deleteCategory(root.id, ACTOR)).rejects.toThrowError(/product\(s\) use it/);
  });

  it("automated collections match by rules; manual collections by hand-picked IDs", async () => {
    const sale = await createProduct(
      productInput({ title: "Sale Item", handle: "sale-item", tags: ["sale"], status: "draft" }),
      ACTOR
    );
    await prisma.product.update({ where: { id: sale.id }, data: { status: "active" } });
    const pricey = await createProduct(
      productInput({ title: "Pricey Item", handle: "pricey-item", tags: ["sale"], status: "draft" }),
      ACTOR
    );
    await prisma.variant.updateMany({ where: { productId: pricey.id }, data: { pricePaisa: 250000 } });
    await prisma.product.update({ where: { id: pricey.id }, data: { status: "active" } });
    const auto = await createCollection({
      title: "Cheap Sale",
      kind: "automated",
      rules: {
        all: [
          { field: "tag", op: "equals", value: "sale" },
          { field: "price", op: "lt", value: 200000 },
        ],
      },
    }, ACTOR);
    const matched = await collectionProducts(auto.id);
    expect(matched.map((m) => m.handle)).toContain("sale-item");
    expect(matched.map((m) => m.handle)).not.toContain("pricey-item");
    const manual = await createCollection({ title: "Hand Picked", kind: "manual", productIds: [pricey.id] }, ACTOR);
    const picked = await collectionProducts(manual.id);
    expect(picked.map((m) => m.handle)).toEqual(["pricey-item"]);
  });

  it("adjusts inventory with a reason; refuses negative stock and missing reason", async () => {
    const created = await createProduct(productInput({ title: "Stock Adj", handle: "stock-adj" }), ACTOR);
    const { levels } = await listInventory();
    const level = levels.find((l) => l.variant.productId === created.id)!;
    const up = await adjustInventory({ variantId: level.variantId, locationId: level.locationId, delta: 5, reason: "received", actor: ACTOR });
    expect(up.onHand).toBe(15);
    await expect(
      adjustInventory({ variantId: level.variantId, locationId: level.locationId, delta: -100, reason: "damaged", actor: ACTOR })
    ).rejects.toThrowError(/only 15 on hand/);
    await expect(
      adjustInventory({ variantId: level.variantId, locationId: level.locationId, delta: 1, reason: "nope" as never, actor: ACTOR })
    ).rejects.toThrowError(/needs a reason/);
    const audit = await listAudit({ action: "stock.adjust" });
    expect(audit.items.length).toBeGreaterThan(0);
  });

  it("previews and applies a bulk price change", async () => {
    const created = await createProduct(productInput({ title: "Bulk Price", handle: "bulk-price" }), ACTOR);
    const preview = await previewBulkPriceChange([created.id], { type: "priceChange", mode: "percent", direction: "increase", value: 10 });
    expect(preview).toHaveLength(60);
    expect(preview[0].newPaisa).toBe(Math.round(125000 * 1.1));
    await bulkProducts([created.id], { type: "priceChange", mode: "percent", direction: "increase", value: 10 }, ACTOR);
    const after = await prisma.variant.findFirst({ where: { productId: created.id } });
    expect(after!.pricePaisa).toBe(137500);
  });
});

describeDb("image processing (sharp + local storage)", () => {
  it("generates 400/800 WebP+AVIF (no upscale) and validates corrupt files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rarehaul-img-"));
    try {
      // The root is the public directory; files land under root/uploads.
      const storage = new LocalDiskStorage(dir);
      const buf = await sharp({ create: { width: 1200, height: 1200, channels: 3, background: { r: 200, g: 100, b: 50 } } })
        .png()
        .toBuffer();
      const out = await processImage({ buffer: buf, filename: "tee.png", existingCount: 0, prefix: "products/test" }, storage);
      expect(out.mime).toBe("image/png");
      expect(out.width).toBe(1200);
      expect(out.derived).toHaveLength(4); // 400+800 x webp+avif; 1200/2000 would upscale
      for (const d of out.derived) {
        expect(existsSync(join(dir, "uploads", d.key))).toBe(true);
      }
      expect(out.url.startsWith("/uploads/products/test/")).toBe(true);
      await expect(
        processImage({ buffer: Buffer.from("not-an-image-at-all"), filename: "x.png", existingCount: 0, prefix: "products/test" }, storage)
      ).rejects.toThrowError("This file is not a valid image.");
      const small = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();
      await expect(
        processImage({ buffer: small, filename: "small.png", existingCount: 0, prefix: "products/test" }, storage)
      ).rejects.toThrowError("at least 800 x 800");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
