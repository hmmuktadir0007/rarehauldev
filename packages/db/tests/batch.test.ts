/**
 * Batch product upload + batch image upload — spec §6.2.
 * Run against a REAL Postgres 16 (the local `ecommerce_test` database):
 *   npm test --workspace=@ecommerce/db
 * The suite is skipped with a clear message when TEST_DATABASE_URL is unset.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import * as XLSX from "xlsx";
import {
  buildBatchTemplateXlsx,
  createImageBatchJob,
  createImportJob,
  getImportJob,
  requestCommit,
  requestImageBatchCommit,
  rollbackImportJob,
  runParseJob,
  xlsxBufferToRows,
  xlsxWarnings,
  type Actor,
} from "../src/batch";
import { getProductByHandle } from "../src/catalogue";
import { processImage } from "../src/image-processing";
import { storageFromEnv } from "../src/storage";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(TEST_DIR, "..", "..", "..");
const SCHEMA_PATH = join(REPO_ROOT, "packages/db/prisma/schema.prisma");
const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const hasDb = Boolean(TEST_URL);
const describeDb = hasDb ? describe : describe.skip;

let prisma: PrismaClient;
const ACTOR: Actor = { id: "user-test-admin", email: "test-admin@store.local", role: "Owner" };

async function cleanDb() {
  const tables = [
    "audit_logs", "order_lines", "orders", "inventory_levels", "variants", "images",
    "products", "collections", "size_chart_versions", "size_charts", "categories",
    "customers", "price_lists", "locations", "users", "import_jobs",
    "sku_counters", "store_settings",
  ];
  for (const t of tables) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${t}" CASCADE`);
  }
}

const HEADER = "product_handle,title,description,status,brand,category_path,tags,option1_name,option2_name,option3_name,option1_value,option2_value,option3_value,sku,price,compare_at_price,stock,location,barcode,weight_grams,image_urls,image_alt,size_chart_name,seo_title,seo_description";

function csvRow(values: Record<string, string>): string {
  const cols = HEADER.split(",");
  return cols.map((c) => {
    const v = values[c] ?? "";
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }).join(",");
}

function validCsv(imageUrls = ""): string {
  return [
    HEADER,
    csvRow({ product_handle: "batch-tee", title: "Batch Tee", status: "draft", brand: "Rarehaul", category_path: "Men > Tops", option1_name: "Size", option1_value: "M", sku: "BATCH-TEE-M", price: "1250.00", stock: "10", weight_grams: "180", image_urls: imageUrls }),
    csvRow({ product_handle: "batch-tee", option1_name: "Size", option1_value: "L", sku: "BATCH-TEE-L", price: "1250.00", stock: "8", weight_grams: "180" }),
    csvRow({ product_handle: "batch-kurta", title: "Batch Kurta", status: "draft", category_path: "Men > Ethnic", option1_name: "Size", option1_value: "M", sku: "BATCH-KURTA-M", price: "2450.00", stock: "5", weight_grams: "320" }),
  ].join("\n");
}

async function uploadCsv(csv: string, opts: { onExisting?: "update" | "skip" | "fail"; createCategories?: boolean } = {}) {
  const job = await createImportJob({
    buffer: Buffer.from(csv, "utf-8"),
    fileName: "batch.csv",
    mimeType: "text/csv",
    onExisting: opts.onExisting ?? "update",
    createCategories: opts.createCategories ?? true,
    actor: ACTOR,
  });
  return job;
}

async function waitForJob(id: string, statuses: string[], timeoutMs = 30_000): Promise<NonNullable<Awaited<ReturnType<typeof getImportJob>>>> {
  const started = Date.now();
  for (;;) {
    const view = await getImportJob(id);
    if (view && statuses.includes(view.status)) return view;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Job ${id} did not reach ${statuses.join("/")} within ${timeoutMs}ms (last: ${view?.status})`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function waitForChildren(parentId: string, timeoutMs = 30_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    const children = await prisma.importJob.findMany({ where: { parentId }, select: { status: true } });
    if (children.length > 0 && children.every((c) => c.status === "completed" || c.status === "failed")) return;
    if (Date.now() - started > timeoutMs) throw new Error("Image jobs did not finish within 30s");
    await new Promise((r) => setTimeout(r, 200));
  }
}
async function makePng(width = 900, height = 900, color = { r: 30, g: 120, b: 200 }): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

describeDb("batch upload service (live Postgres 16)", () => {
  let imageServer: Server;
  let imageBase = "";

  beforeAll(async () => {
    if (process.env.DATABASE_URL !== TEST_URL) {
      throw new Error("DATABASE_URL must equal TEST_DATABASE_URL when running these tests.");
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
    // Local image server for the image-download tests (no internet needed).
    const png = await makePng();
    imageServer = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length });
      res.end(png);
    });
    await new Promise<void>((resolve) => imageServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = imageServer.address();
    imageBase = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  }, 120_000);

  afterAll(async () => {
    imageServer?.close();
    await cleanDb().catch(() => undefined);
    await prisma?.$disconnect();
    // Test uploads land under <cwd>/public (LocalDiskStorage default).
    const { rm } = await import("node:fs/promises");
    await rm(join(process.cwd(), "public", "uploads", "imports"), { recursive: true, force: true }).catch(() => undefined);
    await rm(join(process.cwd(), "public", "uploads", "test"), { recursive: true, force: true }).catch(() => undefined);
  });

  it("parses a valid CSV and previews counts", async () => {
    const job = await uploadCsv(validCsv());
    await runParseJob(job.id);
    const view = await getImportJob(job.id);
    expect(view?.status).toBe("awaiting_review");
    const preview = view?.preview as unknown as { counts: Record<string, number> };
    expect(preview.counts.totalProducts).toBe(2);
    expect(preview.counts.productsToCreate).toBe(2);
    expect(preview.counts.variantsToCreate).toBe(3);
    expect(view?.errors).toEqual([]);
  });

  it("fails the job outright when a required column is missing", async () => {
    const csv = "product_handle,title\nbatch-tee,Batch Tee\n";
    const job = await uploadCsv(csv);
    await runParseJob(job.id);
    const view = await getImportJob(job.id);
    expect(view?.status).toBe("failed");
    expect(view?.errors[0].rule).toContain("Missing required column");
    expect(view?.errors[0].rule).toContain("sku");
  });

  it("rejects a file with 5,001 data rows before processing (§15)", async () => {
    const rows = [HEADER];
    for (let i = 0; i < 5001; i++) {
      rows.push(csvRow({ product_handle: `row-tee-${i}`, title: `Row Tee ${i}`, option1_name: "Size", option1_value: "M", sku: `ROW-TEE-${i}`, price: "100.00", stock: "1" }));
    }
    const job = await uploadCsv(rows.join("\n"));
    await runParseJob(job.id);
    const view = await getImportJob(job.id);
    expect(view?.status).toBe("failed");
    expect(view?.errors[0]?.rule).toMatch(/5,?001 data rows.*limit is 5000 rows/);
    expect(await getProductByHandle("row-tee-0")).toBeNull();
  });

  it("collects all row errors and blocks the commit by default", async () => {
    const bad = [
      HEADER,
      csvRow({ product_handle: "bad-tee", title: "Bad Tee", option1_name: "Size", option1_value: "M", sku: "BAD SKU!", price: "abc", weight_grams: "" }),
      csvRow({ product_handle: "bad-tee", option1_name: "Size", option1_value: "L", sku: "BAD-TEE-L", price: "-5", weight_grams: "10" }),
    ].join("\n");
    const job = await uploadCsv(bad);
    await runParseJob(job.id);
    const view = await getImportJob(job.id);
    expect(view?.status).toBe("awaiting_review");
    expect((view?.errors ?? []).length).toBeGreaterThanOrEqual(4);
    expect(view?.errors.some((e) => e.column === "sku")).toBe(true);
    expect(view?.errors.some((e) => e.column === "price")).toBe(true);
    await expect(requestCommit(job.id, ACTOR, false)).rejects.toThrow(/must be fixed|Import valid rows only/);
    // "Import valid rows only" commits nothing here (every product errors).
    await requestCommit(job.id, ACTOR, true);
    const done = await waitForJob(job.id, ["completed", "failed"]);
    expect(done?.status).toBe("completed");
    const report = done?.report as unknown as { created: unknown[]; failed: unknown[] };
    expect(report.created).toEqual([]);
    expect(report.failed.length).toBe(1);
    expect(await getProductByHandle("bad-tee")).toBeNull();
  });

  it("commits valid rows and the products render from the DB", async () => {
    const job = await uploadCsv(validCsv());
    await runParseJob(job.id);
    await requestCommit(job.id, ACTOR, false);
    const view = await waitForJob(job.id, ["completed", "failed"]);
    expect(view?.status).toBe("completed");
    const report = view?.report as unknown as { created: Array<{ handle: string }>; durationMs: number };
    expect(report.created.map((c) => c.handle).sort()).toEqual(["batch-kurta", "batch-tee"]);
    expect(report.durationMs).toBeGreaterThanOrEqual(0);
    const tee = await getProductByHandle("batch-tee");
    expect(tee?.title).toBe("Batch Tee");
    expect(tee?.variants.length).toBe(2);
    expect(tee?.variants.find((v) => v.sku === "BATCH-TEE-M")?.pricePaisa).toBe(125000);
    // Categories were created from the paths.
    const cats = await prisma.category.findMany({ select: { name: true, parentId: true } });
    expect(cats.some((c) => c.name === "Tops")).toBe(true);
    expect(cats.some((c) => c.name === "Ethnic")).toBe(true);
  });

  it("re-uploading the same file creates no duplicates (idempotent update)", async () => {
    const job = await uploadCsv(validCsv());
    await runParseJob(job.id);
    await requestCommit(job.id, ACTOR, false);
    await waitForJob(job.id, ["completed", "failed"]);
    const countBefore = await prisma.product.count();
    const variantCountBefore = await prisma.variant.count();
    const job2 = await uploadCsv(validCsv());
    await runParseJob(job2.id);
    const preview = (await getImportJob(job2.id))?.preview as unknown as { counts: Record<string, number> };
    expect(preview.counts.productsToUpdate).toBe(2);
    expect(preview.counts.productsToCreate).toBe(0);
    await requestCommit(job2.id, ACTOR, false);
    await waitForJob(job2.id, ["completed", "failed"]);
    expect(await prisma.product.count()).toBe(countBefore);
    expect(await prisma.variant.count()).toBe(variantCountBefore);
    const report = (await getImportJob(job2.id))?.report as unknown as { updated: Array<{ handle: string }> };
    expect(report.updated.map((u) => u.handle).sort()).toEqual(["batch-kurta", "batch-tee"]);
  });

  it("parses an XLSX file the same as CSV", async () => {
    const rows = [HEADER.split(","), ...validCsv().split("\n").slice(1).map((l) => l.split(","))];
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet, "Products");
    const buffer = Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
    const job = await createImportJob({ buffer, fileName: "batch.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", onExisting: "update", createCategories: true, actor: ACTOR });
    await runParseJob(job.id);
    const view = await getImportJob(job.id);
    expect(view?.status).toBe("awaiting_review");
    const preview = view?.preview as unknown as { counts: Record<string, number> };
    expect(preview.counts.totalProducts).toBe(2);
  });

  it("downloads images from URLs and flags a failed URL without failing the product", async () => {
    const good = `${imageBase}/tee.png`;
    const bad = "http://127.0.0.1:9/missing.jpg";
    const csv = [
      HEADER,
      csvRow({ product_handle: "img-tee", title: "Image Tee", status: "active", option1_name: "Size", option1_value: "M", sku: "IMG-TEE-M", price: "999.00", stock: "3", weight_grams: "150", image_urls: good }),
      csvRow({ product_handle: "img-bad", title: "Bad Image Tee", status: "active", option1_name: "Size", option1_value: "M", sku: "IMG-BAD-M", price: "999.00", stock: "3", weight_grams: "150", image_urls: bad }),
    ].join("\n");
    const job = await uploadCsv(csv);
    await runParseJob(job.id);
    await requestCommit(job.id, ACTOR, false);
    await waitForJob(job.id, ["completed", "failed"]);
    // The image jobs run through the worker.
    await waitForChildren(job.id);
    const goodProduct = await prisma.product.findFirst({ where: { handle: "img-tee" }, include: { images: true } });
    expect(goodProduct?.images.length).toBe(1);
    expect(goodProduct?.images[0].url).toMatch(/\.webp$/);
    expect(goodProduct?.imageMissing).toBe(false);
    const badProduct = await prisma.product.findFirst({ where: { handle: "img-bad" }, include: { images: true } });
    expect(badProduct?.images.length).toBe(0);
    expect(badProduct?.imageMissing).toBe(true);
    // Active with no images → flipped back to draft by the image job.
    expect(badProduct?.status).toBe("draft");
    const parent = await getImportJob(job.id);
    const report = parent?.report as unknown as { images: Array<{ ok: boolean }> };
    expect(report.images.some((i) => i.ok)).toBe(true);
    expect(report.images.some((i) => !i.ok)).toBe(true);
  });

  it("generates SKUs for blank-SKU rows and shows them in preview and report", async () => {
    const csv = [
      HEADER,
      csvRow({ product_handle: "gen-tee", title: "Generated Tee", status: "draft", category_path: "Men > T-Shirt", option1_name: "Size", option1_value: "M", sku: "", price: "1250.00", stock: "10", weight_grams: "180" }),
      csvRow({ product_handle: "gen-tee", option1_name: "Size", option1_value: "L", sku: "", price: "1250.00", stock: "8", weight_grams: "180" }),
    ].join("\n");
    const job = await uploadCsv(csv);
    await runParseJob(job.id);
    const view = await getImportJob(job.id);
    expect(view?.status).toBe("awaiting_review");
    expect(view?.errors).toEqual([]);
    const preview = view?.preview as unknown as { generatedSkus: Array<{ handle: string; variantKey: string; sku: string }> };
    expect(preview.generatedSkus).toHaveLength(2);
    // Leaf category "T-Shirt" is in the default mapping (TSH); codes are sequential.
    expect(preview.generatedSkus.map((g) => g.sku)).toEqual([
      expect.stringMatching(/^RH-TSH-\d{4}$/),
      expect.stringMatching(/^RH-TSH-\d{4}$/),
    ]);
    const [first, second] = preview.generatedSkus.map((g) => Number(g.sku.slice(-4)));
    expect(second).toBe(first + 1);
    await requestCommit(job.id, ACTOR, false);
    const done = await waitForJob(job.id, ["completed", "failed"]);
    expect(done?.status).toBe("completed");
    const report = done?.report as unknown as { created: Array<{ handle: string; generatedSkus: string[] }> };
    expect(report.created[0].generatedSkus).toEqual(preview.generatedSkus.map((g) => g.sku));
    const product = await prisma.product.findFirst({ where: { handle: "gen-tee" }, include: { variants: true } });
    expect(product?.variants.map((v) => v.sku).sort()).toEqual(preview.generatedSkus.map((g) => g.sku).sort());
  });

  it("re-uploading a blank-SKU row reuses the issued code instead of allocating a new one", async () => {
    const csv = [
      HEADER,
      csvRow({ product_handle: "reuse-tee", title: "Reuse Tee", status: "draft", category_path: "Men > T-Shirt", option1_name: "Size", option1_value: "M", sku: "", price: "1250.00", stock: "10", weight_grams: "180" }),
    ].join("\n");
    const job = await uploadCsv(csv);
    await runParseJob(job.id);
    const firstPreview = (await getImportJob(job.id))?.preview as unknown as { generatedSkus: Array<{ sku: string }> };
    expect(firstPreview.generatedSkus).toHaveLength(1);
    const issued = firstPreview.generatedSkus[0].sku;
    await requestCommit(job.id, ACTOR, false);
    await waitForJob(job.id, ["completed", "failed"]);
    expect((await prisma.variant.findFirst({ where: { sku: issued } }))?.sku).toBe(issued);

    // Re-upload the same file: no new code is allocated, the variant keeps it.
    const job2 = await uploadCsv(csv);
    await runParseJob(job2.id);
    const secondPreview = (await getImportJob(job2.id))?.preview as unknown as { generatedSkus: Array<{ sku: string }> };
    expect(secondPreview.generatedSkus).toEqual([]);
    await requestCommit(job2.id, ACTOR, false);
    await waitForJob(job2.id, ["completed", "failed"]);
    const variant = await prisma.variant.findFirst({ where: { productId: (await getProductByHandle("reuse-tee"))?.id } });
    expect(variant?.sku).toBe(issued);
  });

  it("rolls a batch back within 24 hours and refuses after an order", async () => {
    // Own handles: earlier tests in this file already created batch-tee /
    // batch-kurta, so a re-upload of validCsv() would UPDATE (and a rollback
    // would restore the snapshot instead of deleting). These rows are
    // created fresh, so rollback deletes them.
    const rollbackCsv = [
      HEADER,
      csvRow({ product_handle: "rollback-tee", title: "Rollback Tee", status: "draft", category_path: "Men > Tops", option1_name: "Size", option1_value: "M", sku: "ROLLBACK-TEE-M", price: "1250.00", stock: "10", weight_grams: "180" }),
      csvRow({ product_handle: "rollback-kurta", title: "Rollback Kurta", status: "draft", category_path: "Men > Ethnic", option1_name: "Size", option1_value: "M", sku: "ROLLBACK-KURTA-M", price: "2450.00", stock: "5", weight_grams: "320" }),
    ].join("\n");
    const job = await uploadCsv(rollbackCsv);
    await runParseJob(job.id);
    await requestCommit(job.id, ACTOR, false);
    await waitForJob(job.id, ["completed", "failed"]);
    const result = await rollbackImportJob(job.id, ACTOR);
    expect(result.rolledBack).toBe(2);
    expect(await getProductByHandle("rollback-tee")).toBeNull();
    expect(await getProductByHandle("rollback-kurta")).toBeNull();
    expect((await getImportJob(job.id))?.status).toBe("rolled_back");

    // Second batch: place an order for one variant, then rollback is blocked.
    const job2 = await uploadCsv(rollbackCsv);
    await runParseJob(job2.id);
    await requestCommit(job2.id, ACTOR, false);
    await waitForJob(job2.id, ["completed", "failed"]);
    const variant = await prisma.variant.findFirst({ where: { sku: "ROLLBACK-TEE-M" }, select: { id: true } });
    const order = await prisma.order.create({
      data: {
        orderNumber: "ORD-TEST-1",
        subtotalPaisa: 125000,
        totalPaisa: 125000,
        lines: { create: [{ variantId: variant?.id as string, productTitle: "Rollback Tee", sku: "ROLLBACK-TEE-M", quantity: 1, unitPricePaisa: 125000 }] },
      },
    });
    await expect(rollbackImportJob(job2.id, ACTOR)).rejects.toThrow(/order has been placed/);
    await prisma.order.delete({ where: { id: order.id } });
  });

  it("builds an XLSX template with Products and Guide sheets", async () => {
    const buffer = buildBatchTemplateXlsx();
    const wb = XLSX.read(buffer, { type: "buffer" });
    expect(wb.SheetNames).toEqual(["Products", "Guide"]);
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets.Products, { header: 1, defval: "" }) as string[][];
    expect(rows[0]).toEqual(HEADER.split(","));
    expect(rows.length).toBe(4);
  });

  it("converts an uploaded PNG to WebP as the canonical file", async () => {
    const png = await makePng(900, 900);
    const store = storageFromEnv({ uploadsRoot: process.cwd() + "/public" });
    const processed = await processImage(
      { buffer: png, filename: "test.png", existingCount: 0, prefix: "test/batch", canonicalWebp: true },
      store,
    );
    expect(processed.mime).toBe("image/webp");
    expect(processed.url).toMatch(/\.webp$/);
    expect(processed.width).toBe(900);
    // Clean up the stored files.
    await store.delete(processed.key).catch(() => undefined);
    for (const d of processed.derived) await store.delete(d.key).catch(() => undefined);
  });

  it("matches image files to SKUs and handles, and attaches them as WebP", async () => {
    const tee = await getProductByHandle("batch-tee");
    expect(tee).not.toBeNull();
    const png = await makePng(900, 900, { r: 200, g: 40, b: 40 });
    const job = await createImageBatchJob({
      files: [
        { buffer: png, fileName: "BATCH-TEE-M.png", mimeType: "image/png" },
        { buffer: png, fileName: "batch-kurta.jpg", mimeType: "image/jpeg" },
        { buffer: png, fileName: "no-such-sku.png", mimeType: "image/png" },
        { buffer: Buffer.from("not an image at all"), fileName: "notes.txt", mimeType: "text/plain" },
      ],
      actor: ACTOR,
    });
    await waitForJob(job.id, ["awaiting_review", "failed"]);
    const preview = (await getImportJob(job.id))?.preview as unknown as {
      counts: Record<string, number>;
      files: Array<{ fileName: string; match: { type: string } | null; reason: string | null }>;
    };
    expect(preview.counts.matchedVariant).toBe(1);
    expect(preview.counts.matchedProduct).toBe(1);
    expect(preview.counts.unmatched).toBe(1);
    expect(preview.counts.rejected).toBe(1);
    await requestImageBatchCommit(job.id, ACTOR);
    const done = await waitForJob(job.id, ["completed", "failed"]);
    expect(done?.status).toBe("completed");
    const report = done?.report as unknown as { attached: number; failed: number; results: Array<{ name: string; ok: boolean; imageUrl?: string; error?: string }> };
    expect(report.attached).toBe(2);
    expect(report.failed).toBe(2);
    const variantImage = await prisma.image.findFirst({ where: { url: report.results.find((r) => r.name === "BATCH-TEE-M.png")?.imageUrl } });
    expect(variantImage?.url).toMatch(/\.webp$/);
    expect(variantImage?.variantIds.length).toBe(1);
    const variant = await prisma.variant.findFirst({ where: { sku: "BATCH-TEE-M" }, select: { id: true } });
    expect(variantImage?.variantIds[0]).toBe(variant?.id);
    const unmatched = report.results.find((r) => r.name === "no-such-sku.png");
    expect(unmatched?.ok).toBe(false);
    expect(unmatched?.error).toContain("No variant SKU");
  });
});

/**
 * Spreadsheet reading (spec §15) — pure functions, no DB needed.
 * Leading zeros in SKU/barcode cells must survive as text, and formula
 * cells / merged ranges must be flagged as warnings, never silently read.
 */
describe("xlsx reading (§15: leading zeros, formulas, merged cells)", () => {
  it("keeps leading zeros in text-formatted SKU cells", () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ["product_handle", "sku", "price"],
      ["zero-tee", "0123", "1250"],
    ]);
    // Mark the SKU cell as text so the stored value keeps its leading zero.
    sheet["B2"] = { t: "s", v: "0123" };
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Products");
    const buffer = Buffer.from(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
    const rows = xlsxBufferToRows(buffer);
    expect(rows[1][1]).toBe("0123");
    expect(rows[1][2]).toBe("1250");
  });

  it("flags formula cells and merged ranges as warnings", () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ["product_handle", "sku", "price"],
      ["formula-tee", "FRM-001", "1250"],
    ]);
    // A formula cell with its cached value, and a merged range.
    sheet["C2"] = { t: "n", v: 1250, f: "A2*10" };
    sheet["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Products");
    const buffer = Buffer.from(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
    const warnings = xlsxWarnings(buffer);
    expect(warnings.some((w) => w.includes("Formula cells"))).toBe(true);
    expect(warnings.some((w) => w.includes("merged cell"))).toBe(true);
    // The formula cell still reads as its cached value.
    expect(xlsxBufferToRows(buffer)[1][2]).toBe("1250");
  });

  it("reports no warnings for a plain spreadsheet", () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ["product_handle", "sku", "price"],
      ["plain-tee", "PLN-001", "1250"],
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Products");
    const buffer = Buffer.from(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
    expect(xlsxWarnings(buffer)).toEqual([]);
  });
});
