/**
 * Source-import service (Phase 7, spec §8) — run against a REAL
 * Postgres 16 (the local `ecommerce_test` database):
 *   npm test --workspace=@ecommerce/db
 * The suite is skipped with a clear message when TEST_DATABASE_URL is unset.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { execSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import {
  confirmTranslation,
  createSourceImportJob,
  deleteAttributeMapping,
  deleteSourceCredential,
  getDecryptedSourceCredential,
  getSourceCredentialStatus,
  getSourceImportItem,
  getSourceImportJob,
  getSourceImportJobReport,
  listSourceImportItems,
  publishSourceImportItem,
  publishSourceImportItems,
  processSourceImportJob,
  resolveDuplicate,
  resumeSourceImportJob,
  retryFailedSourceImportItems,
  runPendingSourceImportJobs,
  saveSourceCredential,
  translateSourceText,
  updateSourceImportDraft,
  upsertAttributeMapping,
  listAttributeMappings,
  type Actor,
} from "../src/source-imports";
import { getImportSettings, updateImportSettings } from "../src/settings";
import { getProductByHandle } from "../src/catalogue";
import { storageFromEnv } from "../src/storage";
import { ManualPasteAdapter } from "@ecommerce/importers";
import { ImportError, type RawProduct, type SourceAdapter } from "@ecommerce/importers";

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
    "sku_counters", "store_settings", "source_import_items", "attribute_mappings",
    "source_credentials",
  ];
  for (const t of tables) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${t}" CASCADE`);
  }
}

/** Truncate just the per-test working tables (keeps the actor + location). */
async function cleanBetweenTests() {
  const tables = [
    "audit_logs", "inventory_levels", "variants", "images", "products",
    "import_jobs", "source_import_items", "attribute_mappings", "source_credentials",
  ];
  for (const t of tables) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${t}" CASCADE`);
  }
  await resetImportSettings();
}

async function resetImportSettings() {
  await updateImportSettings({
    markupPct: 0,
    fixedFeePaisa: 0,
    rounding: "nearest10-end9",
    exchangeRates: {},
    rateSource: "manual",
    crawlerContact: "",
    defaultAdapter: "manual-paste",
  });
}

async function makePng(width = 900, height = 900, color = { r: 30, g: 120, b: 200 }): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

/** A stub adapter for tests: behaviour by ref, optional per-fetch delay. */
class StubAdapter implements SourceAdapter {
  readonly id = "manual-paste";
  readonly capabilities = { variants: true, images: true, stock: true, price: true };
  constructor(
    private readonly behavior: (ref: string) => RawProduct | Error | Promise<RawProduct | Error>,
    private readonly delayMs: number | ((ref: string) => number) = 0,
  ) {}
  canHandle(): boolean {
    return true;
  }
  async fetchProduct(ref: string): Promise<RawProduct> {
    const delay = typeof this.delayMs === "function" ? this.delayMs(ref) : this.delayMs;
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    const out = await this.behavior(ref);
    if (out instanceof Error) throw out;
    return out;
  }
}

function pasteRef(data: Record<string, unknown>): string {
  return `manual:${JSON.stringify(data)}`;
}

function rawProduct(overrides: Partial<RawProduct> = {}): RawProduct {
  return {
    sourceSku: "TEST-001",
    title: "Test Import Tee",
    description: "A test tee.",
    images: [],
    variants: [
      { sku: "TEST-001-M", optionValues: { Size: "M" }, pricePaisa: 125000, sourcePrice: 125000, sourceCurrency: "BDT", stock: 10 },
      { sku: "TEST-001-L", optionValues: { Size: "L" }, pricePaisa: 125000, sourcePrice: 125000, sourceCurrency: "BDT", stock: 8 },
    ],
    rightsConfirmed: false,
    ...overrides,
  };
}

async function waitForJob(id: string, statuses: string[], timeoutMs = 30_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    const job = await getSourceImportJob(id);
    if (job && statuses.includes(job.status)) return;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Job ${id} did not reach ${statuses.join("/")} within ${timeoutMs}ms (last: ${job?.status})`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

describeDb("source import service (live Postgres 16)", () => {
  let imageServer: Server;
  let imageBase = "";

  beforeAll(async () => {
    if (process.env.DATABASE_URL !== TEST_URL) {
      throw new Error("DATABASE_URL must equal TEST_DATABASE_URL when running these tests.");
    }
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("hex");
    execSync(`npx prisma migrate deploy --schema ${SCHEMA_PATH}`, {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: TEST_URL },
      stdio: "pipe",
    });
    prisma = new PrismaClient({ datasources: { db: { url: TEST_URL } } });
    await cleanDb();
    await prisma.user.create({ data: { id: ACTOR.id, email: ACTOR.email, name: "Test Admin", role: "Owner" } });
    await prisma.location.create({ data: { id: "loc-main", name: "Main Warehouse", address: "Dhaka", isDefault: true } });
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
  });

  beforeEach(async () => {
    await cleanBetweenTests();
  });

  it("validates job creation: unknown adapter, empty refs, over 100 refs", async () => {
    await expect(createSourceImportJob(ACTOR, { adapterId: "nope", refs: ["x"] })).rejects.toThrow(/Unknown import adapter/);
    await expect(createSourceImportJob(ACTOR, { adapterId: "manual-paste", refs: [] })).rejects.toThrow(/at least one/);
    await expect(
      createSourceImportJob(ACTOR, { adapterId: "manual-paste", refs: ["  ", "x"] }),
    ).rejects.toThrow(/empty/);
    await expect(
      createSourceImportJob(ACTOR, { adapterId: "manual-paste", refs: Array.from({ length: 101 }, (_, i) => `ref-${i}`) }),
    ).rejects.toThrow(/at most 100/);
  });

  it("creates a job with one pending item per ref", async () => {
    const job = await createSourceImportJob(ACTOR, {
      adapterId: "manual-paste",
      refs: ["manual:a", "manual:b"],
      onDuplicate: "prices",
    });
    expect(job.adapterId).toBe("manual-paste");
    expect(job.onDuplicate).toBe("prices");
    expect(job.status).toBe("uploaded");
    expect(job.totalRows).toBe(2);
    const items = await listSourceImportItems(job.id);
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.status === "pending")).toBe(true);
  });

  it("imports a pasted product end to end: draft, source fields, 9-ending price", async () => {
    const job = await createSourceImportJob(ACTOR, {
      adapterId: "manual-paste",
      refs: [
        pasteRef({
          title: "Pasted Tee",
          description: "<p>Soft cotton.</p><script>alert(1)</script>",
          sourceSku: "PASTE-001",
          images: [{ url: `${imageBase}/tee.png`, altText: "Pasted Tee" }],
          variants: [
            { sku: "PASTE-001-M", optionValues: { Size: "M" }, price: 1250, sourceCurrency: "BDT", stock: 10 },
          ],
        }),
      ],
    });
    await processSourceImportJob(job.id);
    const items = await listSourceImportItems(job.id);
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe("imported");
    expect(items[0].draft?.title).toBe("Pasted Tee");
    // The description was sanitised (script stripped).
    expect(items[0].draft?.description).not.toContain("<script>");
    // BDT 1250.00 → 125000 paisa → nearest-10-end-9 → ৳1,259.
    expect(items[0].draft?.variants[0].finalPaisa).toBe(125900);
    expect(items[0].draft?.variants[0].shippingWarning).toBe(true);
    expect(items[0].draft?.variants[0].weightDefaulted).toBe(true);
    const productId = items[0].product?.id;
    expect(productId).toBeTruthy();
    const product = await getProductByHandle("pasted-tee");
    expect(product?.status).toBe("draft");
    expect(product?.sourceSku).toBe("PASTE-001");
    expect(product?.rightsConfirmed).toBe(false);
    expect(product?.importAdapterId).toBe("manual-paste");
    expect(product?.images).toHaveLength(1);
    expect(product?.variants[0].sourcePriceMinor).toBe(125000);
    expect(product?.variants[0].sourceCurrency).toBe("BDT");
    expect(product?.variants[0].sourceSku).toBe("PASTE-001-M");
    const done = await getSourceImportJob(job.id);
    expect(done?.status).toBe("completed");
  });

  it("flags a failed image download without failing the item", async () => {
    const job = await createSourceImportJob(ACTOR, { adapterId: "manual-paste", refs: ["bad-image-ref"] });
    // The local server answers 200 for every path, so use an unreachable host instead.
    await processSourceImportJob(job.id, {
      adapter: new StubAdapter(() =>
        rawProduct({
          sourceSku: "BADIMG-001",
          title: "Bad Image Tee",
          images: [{ url: "http://127.0.0.1:1/nope.png", altText: "Missing" }],
          variants: [
            { sku: "BADIMG-001-M", optionValues: { Size: "M" }, pricePaisa: 100000, sourcePrice: 100000, sourceCurrency: "BDT", stock: 0 },
          ],
        }),
      ),
    });
    const items = await listSourceImportItems(job.id);
    expect(items[0].status).toBe("imported");
    expect(items[0].reason).toMatch(/image\(s\) failed to download/);
    const product = await getProductByHandle("bad-image-tee");
    expect(product?.imageMissing).toBe(true);
    expect(product?.images).toHaveLength(0);
  });

  it("publishing requires the rights tick, then activates the product", async () => {
    const job = await createSourceImportJob(ACTOR, {
      adapterId: "manual-paste",
      refs: [
        pasteRef({
          title: "Publish Tee",
          sourceSku: "PUB-001",
          images: [{ url: `${imageBase}/tee.png`, altText: "Publish Tee" }],
          variants: [{ sku: "PUB-001-M", optionValues: { Size: "M" }, price: 1250, sourceCurrency: "BDT", stock: 5 }],
        }),
      ],
    });
    await processSourceImportJob(job.id);
    const [item] = await listSourceImportItems(job.id);
    await expect(publishSourceImportItem(item.id, { rightsConfirmed: false }, ACTOR)).rejects.toThrow(
      /I have the rights to publish/,
    );
    const { productId } = await publishSourceImportItem(item.id, { rightsConfirmed: true }, ACTOR);
    const product = await getProductByHandle("publish-tee");
    expect(product?.id).toBe(productId);
    expect(product?.status).toBe("active");
    expect(product?.rightsConfirmed).toBe(true);
    const after = await getSourceImportItem(item.id);
    expect(after?.status).toBe("published");
    expect(after?.rightsConfirmed).toBe(true);
    // Bulk publish is independent per item: a second publish fails, the first stays published.
    const results = await publishSourceImportItems([item.id], { rightsConfirmed: true }, ACTOR);
    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(false);
    expect(results[0].error).toMatch(/already published/);
  });

  it("detects duplicates and resolves them: prices, everything, skip", async () => {
    const refFor = (title: string, price: number) =>
      pasteRef({
        title,
        sourceSku: "DUP-001",
        variants: [{ sku: "DUP-001-M", optionValues: { Size: "M" }, price, sourceCurrency: "BDT", stock: 10 }],
      });
    const importOnce = async (ref: string) => {
      const job = await createSourceImportJob(ACTOR, { adapterId: "manual-paste", refs: [ref] });
      await processSourceImportJob(job.id);
      return (await listSourceImportItems(job.id))[0];
    };
    const first = await importOnce(refFor("Dup Tee", 1250));
    expect(first.status).toBe("imported");

    // Re-import with a new price → needs_review with a field-level diff.
    const second = await importOnce(refFor("Dup Tee", 1500));
    expect(second.status).toBe("needs_review");
    expect(second.reason).toMatch(/Duplicate of "Dup Tee"/);
    expect(second.diff).toContainEqual({ field: "variant:DUP-001-M:price", old: 125900, new: 150900 });
    expect(second.product?.handle).toBe("dup-tee");

    // "prices": only the price changes; the title stays.
    const resolved = await resolveDuplicate(second.id, "prices", ACTOR);
    expect(resolved.status).toBe("imported");
    expect(resolved.priceAlert).toBe(true);
    const live = await getProductByHandle("dup-tee");
    expect(live?.title).toBe("Dup Tee");
    expect(live?.variants[0].pricePaisa).toBe(150900);

    // "everything": the new title is applied too.
    const third = await importOnce(refFor("Dup Tee V2", 1500));
    expect(third.status).toBe("needs_review");
    await resolveDuplicate(third.id, "everything", ACTOR);
    expect((await getProductByHandle("dup-tee"))?.title).toBe("Dup Tee V2");

    // "skip": the item is skipped and the live product is untouched.
    const fourth = await importOnce(refFor("Dup Tee V3", 2000));
    expect(fourth.status).toBe("needs_review");
    const skipped = await resolveDuplicate(fourth.id, "skip", ACTOR);
    expect(skipped.status).toBe("skipped");
    expect((await getProductByHandle("dup-tee"))?.title).toBe("Dup Tee V2");
  });

  it("auto-syncs prices on re-import when the product has autoSyncPrices", async () => {
    const refFor = (price: number) =>
      pasteRef({
        title: "Auto Tee",
        sourceSku: "AUTO-001",
        variants: [{ sku: "AUTO-001-M", optionValues: { Size: "M" }, price, sourceCurrency: "BDT", stock: 3 }],
      });
    const job1 = await createSourceImportJob(ACTOR, { adapterId: "manual-paste", refs: [refFor(1000)] });
    await processSourceImportJob(job1.id);
    const product = await getProductByHandle("auto-tee");
    await prisma.product.update({ where: { id: product!.id }, data: { autoSyncPrices: true } });
    const job2 = await createSourceImportJob(ACTOR, { adapterId: "manual-paste", refs: [refFor(1200)] });
    await processSourceImportJob(job2.id);
    const [item] = await listSourceImportItems(job2.id);
    expect(item.status).toBe("imported"); // applied automatically, not needs_review
    expect(item.priceAlert).toBe(true);
    expect(item.reason).toMatch(/auto-synced/);
    expect((await getProductByHandle("auto-tee"))?.variants[0].pricePaisa).toBe(120900);
  });

  it("retries only failed items, up to 3 times, then reports the limit", async () => {
    const job = await createSourceImportJob(ACTOR, { adapterId: "manual-paste", refs: ["manual:boom"] });
    const failing = new StubAdapter(() => new ImportError("NetworkError", "connection reset"));
    await processSourceImportJob(job.id, { adapter: failing });
    let [item] = await listSourceImportItems(job.id);
    expect(item.status).toBe("failed");
    expect(item.retryCount).toBe(0);

    for (const expectedCount of [1, 2, 3]) {
      const result = await retryFailedSourceImportItems(job.id, ACTOR);
      expect(result).toEqual({ requeued: 1, atLimit: 0 });
      [item] = await listSourceImportItems(job.id);
      expect(item.status).toBe("pending");
      expect(item.retryCount).toBe(expectedCount);
      expect(item.nextRetryAt).not.toBeNull();
      // The worker skips items whose retry time is in the future.
      await processSourceImportJob(job.id, { adapter: failing });
      [item] = await listSourceImportItems(job.id);
      expect(item.status).toBe("pending"); // skipped: nextRetryAt still future
      // Fast-forward past the retry delay and let it fail again.
      await prisma.sourceImportItem.update({
        where: { id: item.id },
        data: { nextRetryAt: new Date(Date.now() - 1000) },
      });
      await processSourceImportJob(job.id, { adapter: failing });
      [item] = await listSourceImportItems(job.id);
      expect(item.status).toBe("failed");
      expect(item.retryCount).toBe(expectedCount);
    }
    const last = await retryFailedSourceImportItems(job.id, ACTOR);
    expect(last).toEqual({ requeued: 0, atLimit: 1 });
    [item] = await listSourceImportItems(job.id);
    expect(item.status).toBe("failed");
    expect(item.reason).toBe("retry limit reached");
  });

  it("pauses a job past the run cap and resumes it to completion", async () => {
    const real = new ManualPasteAdapter();
    // A slow stub that delegates to the real paste adapter after a delay,
    // so the resumed worker (real adapter) can finish the job too.
    // Item 1 takes ~150ms; the 100ms cap then bites before item 2.
    const slow = new StubAdapter(
      (ref) => real.fetchProduct(ref),
      (ref) => (ref.includes("SLOW-001") ? 150 : 0),
    );
    const refFor = (title: string, sku: string) =>
      pasteRef({
        title,
        sourceSku: sku,
        variants: [{ sku: `${sku}-M`, optionValues: { Size: "M" }, price: 1000, sourceCurrency: "BDT" }],
      });
    const job = await createSourceImportJob(ACTOR, {
      adapterId: "manual-paste",
      refs: [refFor("Slow One", "SLOW-001"), refFor("Slow Two", "SLOW-002")],
    });
    await processSourceImportJob(job.id, { adapter: slow, maxRunMs: 100 });
    const paused = await getSourceImportJob(job.id);
    expect(paused?.status).toBe("paused");
    const items = await listSourceImportItems(job.id);
    expect(items.filter((i) => i.status === "imported")).toHaveLength(1);
    expect(items.filter((i) => i.status === "pending")).toHaveLength(1);

    // Resume re-queues the job and kicks the worker; the worker finishes
    // the remaining item with the real manual-paste adapter.
    const resumed = await resumeSourceImportJob(job.id, ACTOR);
    expect(resumed.status).toBe("uploaded");
    await waitForJob(job.id, ["completed"], 30_000);
    const done = await listSourceImportItems(job.id);
    expect(done.every((i) => i.status === "imported")).toBe(true);
    expect((await getProductByHandle("slow-one"))?.status).toBe("draft");
    expect((await getProductByHandle("slow-two"))?.status).toBe("draft");
  });

  it("marks a blocked source without stopping the batch", async () => {
    const job = await createSourceImportJob(ACTOR, { adapterId: "manual-paste", refs: ["blocked-1", "ok-1"] });
    const adapter = new StubAdapter((ref) =>
      ref === "blocked-1"
        ? new ImportError("Blocked", "Blocked by source — bot protection (CAPTCHA) detected.")
        : rawProduct({ sourceSku: "OK-001", title: "Ok Tee" }),
    );
    await processSourceImportJob(job.id, { adapter });
    const items = await listSourceImportItems(job.id);
    expect(items[0].status).toBe("blocked");
    expect(items[0].reason).toMatch(/CAPTCHA/);
    expect(items[1].status).toBe("imported");
    const report = await getSourceImportJobReport(job.id);
    expect(report.totals).toMatchObject({ total: 2, blocked: 1, imported: 1 });
    expect(report.errorReportKey).not.toBeNull();
    const csv = await storageFromEnv({ uploadsRoot: process.cwd() + "/public" }).get(report.errorReportKey!);
    expect(csv.toString("utf-8")).toContain("blocked-1");
  });

  it("needs review when no exchange rate is set, then converts once the rate exists", async () => {
    const ref = pasteRef({
      title: "USD Tee",
      sourceSku: "USD-001",
      variants: [{ sku: "USD-001-M", optionValues: { Size: "M" }, price: 10, sourceCurrency: "USD", stock: 5 }],
    });
    const job1 = await createSourceImportJob(ACTOR, { adapterId: "manual-paste", refs: [ref] });
    await processSourceImportJob(job1.id);
    const [first] = await listSourceImportItems(job1.id);
    expect(first.status).toBe("needs_review");
    expect(first.reason).toBe("No exchange rate set for USD");
    expect(first.product).toBeNull();

    await updateImportSettings({ exchangeRates: { USD: { rate: 120, date: "2026-12-06" } } });
    const job2 = await createSourceImportJob(ACTOR, { adapterId: "manual-paste", refs: [ref] });
    await processSourceImportJob(job2.id);
    const [second] = await listSourceImportItems(job2.id);
    expect(second.status).toBe("imported");
    // USD 10.00 → 1000 minor × 120 = 120000 paisa → end-9 → ৳1,209.
    expect(second.draft?.variants[0].convertedPaisa).toBe(120000);
    expect(second.draft?.variants[0].rate).toBe(120);
    expect(second.draft?.variants[0].rateDate).toBe("2026-12-06");
    expect(second.draft?.variants[0].finalPaisa).toBe(120900);
  });

  it("applies markup and the fixed fee through the pricing rule", async () => {
    await updateImportSettings({ markupPct: 10, fixedFeePaisa: 5000 });
    const job = await createSourceImportJob(ACTOR, {
      adapterId: "manual-paste",
      refs: [
        pasteRef({
          title: "Markup Tee",
          sourceSku: "MARK-001",
          variants: [{ sku: "MARK-001-M", optionValues: { Size: "M" }, price: 1000, sourceCurrency: "BDT" }],
        }),
      ],
    });
    await processSourceImportJob(job.id);
    const [item] = await listSourceImportItems(job.id);
    // 100000 + 10% (10000) + 5000 = 115000 → end-9 → ৳1,159.
    expect(item.draft?.variants[0].finalPaisa).toBe(115900);
    expect(item.draft?.variants[0].markupPct).toBe(10);
    expect(item.draft?.variants[0].fixedFeePaisa).toBe(5000);
  });

  it("flags unmapped option values (never guesses) using the mapping dictionary", async () => {
    await upsertAttributeMapping(
      { adapterId: "global", sourceAttribute: "Colour", sourceValue: "Navy Blue", storeValue: "Navy" },
      ACTOR,
    );
    const job = await createSourceImportJob(ACTOR, {
      adapterId: "manual-paste",
      refs: [
        pasteRef({
          title: "Mapped Tee",
          sourceSku: "MAP-001",
          variants: [
            { sku: "MAP-001-NB", optionValues: { Colour: "Navy Blue" }, price: 1000, sourceCurrency: "BDT" },
            { sku: "MAP-001-HP", optionValues: { Colour: "Hot Pink" }, price: 1000, sourceCurrency: "BDT" },
          ],
        }),
      ],
    });
    await processSourceImportJob(job.id);
    const [item] = await listSourceImportItems(job.id);
    expect(item.status).toBe("imported");
    expect(item.draft?.variants[0].optionValues).toEqual({ Colour: "Navy" });
    expect(item.draft?.variants[1].optionValues).toEqual({ Colour: "Hot Pink" });
    expect(item.draft?.unmapped).toEqual([{ attribute: "Colour", value: "Hot Pink" }]);
  });

  it("manages attribute mappings: list, upsert, delete", async () => {
    const created = await upsertAttributeMapping(
      { adapterId: "1688-open", sourceAttribute: "Size", sourceValue: "M", storeValue: "M" },
      ACTOR,
    );
    expect(created.storeValue).toBe("M");
    const updated = await upsertAttributeMapping(
      { adapterId: "1688-open", sourceAttribute: "Size", sourceValue: "M", storeValue: "Medium" },
      ACTOR,
    );
    expect(updated.id).toBe(created.id);
    expect(updated.storeValue).toBe("Medium");
    expect((await listAttributeMappings("1688-open"))).toHaveLength(1);
    expect((await listAttributeMappings())).toHaveLength(1);
    await deleteAttributeMapping(created.id, ACTOR);
    expect((await listAttributeMappings())).toHaveLength(0);
    await expect(deleteAttributeMapping(created.id, ACTOR)).rejects.toThrow(/not found/);
    await expect(
      upsertAttributeMapping({ adapterId: "nope", sourceAttribute: "Size", sourceValue: "M", storeValue: "M" }, ACTOR),
    ).rejects.toThrow(/Unknown import adapter/);
  });

  it("stores source credentials encrypted, masked, never in plain text", async () => {
    const plain = JSON.stringify({ refreshToken: "rt-secret-value", clientId: "cid-1234" });
    await expect(saveSourceCredential("nope", plain, ACTOR)).rejects.toThrow(/Unknown import adapter/);
    await expect(saveSourceCredential("amazon-spapi", "not json", ACTOR)).rejects.toThrow(/valid JSON/);
    const saved = await saveSourceCredential("amazon-spapi", plain, ACTOR);
    expect(saved.configured).toBe(true);
    expect(saved.masked).toBeTruthy();
    expect(saved.masked).not.toContain("rt-secret-value");
    const row = await prisma.sourceCredential.findUnique({ where: { adapterId: "amazon-spapi" } });
    expect(row?.encryptedBlob).not.toContain("rt-secret-value");
    expect(row?.encryptedBlob.startsWith("v1:")).toBe(true);
    const decrypted = await getDecryptedSourceCredential("amazon-spapi");
    expect(decrypted).toEqual({ refreshToken: "rt-secret-value", clientId: "cid-1234" });
    const status = await getSourceCredentialStatus("amazon-spapi");
    expect(status.configured).toBe(true);
    expect(status.masked).toBe("rt-s…alue");
    expect((await getSourceCredentialStatus("1688-open")).configured).toBe(false);
    await deleteSourceCredential("amazon-spapi", ACTOR);
    expect((await getSourceCredentialStatus("amazon-spapi")).configured).toBe(false);
    await expect(deleteSourceCredential("amazon-spapi", ACTOR)).rejects.toThrow(/No credential is stored/);
  });

  it("reads and validates import settings", async () => {
    const defaults = await getImportSettings();
    expect(defaults).toEqual({
      markupPct: 0,
      fixedFeePaisa: 0,
      rounding: "nearest10-end9",
      exchangeRates: {},
      rateSource: "manual",
      crawlerContact: "",
      defaultAdapter: "manual-paste",
    });
    const updated = await updateImportSettings({ markupPct: 5, crawlerContact: "hello@rarehaul.store" });
    expect(updated.markupPct).toBe(5);
    expect(updated.crawlerContact).toBe("hello@rarehaul.store");
    await expect(updateImportSettings({ markupPct: -1 })).rejects.toThrow();
    await expect(updateImportSettings({ crawlerContact: "not-an-email" })).rejects.toThrow();
    await expect(updateImportSettings({ rounding: "weird" as never })).rejects.toThrow();
  });

  it("edits a review-queue draft and validates the edit", async () => {
    const job = await createSourceImportJob(ACTOR, {
      adapterId: "manual-paste",
      refs: [
        pasteRef({
          title: "Draft Tee",
          sourceSku: "DRAFT-001",
          variants: [{ sku: "DRAFT-001-M", optionValues: { Size: "M" }, price: 1000, sourceCurrency: "BDT", stock: 4 }],
        }),
      ],
    });
    await processSourceImportJob(job.id);
    const [item] = await listSourceImportItems(job.id);
    const edited = await updateSourceImportDraft(
      item.id,
      { title: "Draft Tee Edited", prices: { "DRAFT-001-M": 200000 } },
      ACTOR,
    );
    expect(edited.draft?.title).toBe("Draft Tee Edited");
    expect(edited.draft?.variants[0].finalPaisa).toBe(200000);
    const product = await getProductByHandle("draft-tee");
    expect(product?.title).toBe("Draft Tee Edited");
    expect(product?.variants[0].pricePaisa).toBe(200000);
    await expect(
      updateSourceImportDraft(item.id, { prices: { "DRAFT-001-M": -5 } }, ACTOR),
    ).rejects.toThrow(/whole number of paisa/);
    await expect(
      updateSourceImportDraft(item.id, { sizeChartId: "missing-chart" }, ACTOR),
    ).rejects.toThrow(/Size chart not found/);
  });

  it("never fabricates a translation; human confirmation clears the flag", async () => {
    const translated = await translateSourceText("Hello world", "bn");
    expect(translated).toEqual({ text: "Hello world", machineTranslated: false, provider: null });
    const job = await createSourceImportJob(ACTOR, {
      adapterId: "manual-paste",
      refs: [
        pasteRef({
          title: "Translate Tee",
          sourceSku: "TR-001",
          variants: [{ sku: "TR-001-M", optionValues: { Size: "M" }, price: 1000, sourceCurrency: "BDT" }],
        }),
      ],
    });
    await processSourceImportJob(job.id);
    const [item] = await listSourceImportItems(job.id);
    const flagged = await updateSourceImportDraft(item.id, { machineTranslated: true }, ACTOR);
    expect(flagged.draft?.machineTranslated).toBe(true);
    const confirmed = await confirmTranslation(item.id, ACTOR);
    expect(confirmed.draft?.machineTranslated).toBe(false);
  });

  it("reports job totals, counts and per-item statuses", async () => {
    const job = await createSourceImportJob(ACTOR, { adapterId: "manual-paste", refs: ["blocked-1", "ok-1"] });
    const adapter = new StubAdapter((ref) =>
      ref === "blocked-1"
        ? new ImportError("Blocked", "Blocked by source.")
        : rawProduct({ sourceSku: "REP-001", title: "Report Tee" }),
    );
    await processSourceImportJob(job.id, { adapter });
    const report = await getSourceImportJobReport(job.id);
    expect(report.status).toBe("completed");
    expect(report.totals).toMatchObject({ total: 2, blocked: 1, imported: 1 });
    expect(report.countsByStatus).toEqual({ blocked: 1, imported: 1 });
    expect(report.durationMs).not.toBeNull();
    expect(report.items).toHaveLength(2);
    expect(report.items[0]).toMatchObject({ ref: "blocked-1", status: "blocked" });
    // The worker is safe to call repeatedly and picks up nothing new.
    await runPendingSourceImportJobs();
    const again = await getSourceImportJob(job.id);
    expect(again?.status).toBe("completed");
  });

  it("rejects publishing an item that still needs review", async () => {
    const job = await createSourceImportJob(ACTOR, {
      adapterId: "manual-paste",
      refs: [
        pasteRef({
          title: "Needs Review Tee",
          sourceSku: "NR-001",
          variants: [{ sku: "NR-001-M", optionValues: { Size: "M" }, price: 10, sourceCurrency: "USD" }],
        }),
      ],
    });
    await processSourceImportJob(job.id);
    const [item] = await listSourceImportItems(job.id);
    expect(item.status).toBe("needs_review");
    await expect(publishSourceImportItem(item.id, { rightsConfirmed: true }, ACTOR)).rejects.toThrow(
      /Resolve the duplicate or review issue/,
    );
  });

  it("lets the review screen price a priceless item, then publish it", async () => {
    // Title-only paste: the source gave no price, so the item lands in
    // needs_review with a draft but no product — the admin enters the
    // price on the review screen (Phase 7 UI fix, 2026-12-06).
    const job = await createSourceImportJob(ACTOR, {
      adapterId: "manual-paste",
      refs: [
        pasteRef({
          title: "Priceless Tee",
          sourceSku: "PRICELESS-001",
          images: [{ url: `${imageBase}/tee.png`, altText: "Priceless Tee" }],
        }),
      ],
    });
    await processSourceImportJob(job.id);
    const [item] = await listSourceImportItems(job.id);
    expect(item.status).toBe("needs_review");
    expect(item.product).toBeNull();
    expect(item.draft?.variants).toHaveLength(1);

    // Entering a price of ৳0 keeps the item waiting: the catalogue
    // requires a price above ৳0 and there is still nothing to publish.
    // (The title-only paste defaults the variant SKU to the sourceSku.)
    const stillWaiting = await updateSourceImportDraft(
      item.id,
      { prices: { "PRICELESS-001": 0 } },
      ACTOR,
    );
    expect(stillWaiting.status).toBe("needs_review");
    expect(stillWaiting.product).toBeNull();

    // A real price creates the draft product and moves the item to
    // imported, so it can be published with the rights tick.
    const priced = await updateSourceImportDraft(item.id, { prices: { "PRICELESS-001": 125900 } }, ACTOR);
    expect(priced.status).toBe("imported");
    expect(priced.product).not.toBeNull();
    const product = await getProductByHandle(priced.product!.handle);
    expect(product?.status).toBe("draft");
    expect(product?.variants[0].pricePaisa).toBe(125900);
    const { productId } = await publishSourceImportItem(item.id, { rightsConfirmed: true }, ACTOR);
    expect(productId).toBe(priced.product!.id);
    expect((await getProductByHandle(priced.product!.handle))?.status).toBe("active");
  });
});
