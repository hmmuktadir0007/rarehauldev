/**
 * Item code (SKU) generator — service tests (Phase 5 addition).
 * Run against a REAL Postgres 16 (the local `ecommerce_test` database):
 *   npm test --workspace=@ecommerce/db
 * The suite is skipped with a clear message when TEST_DATABASE_URL is unset.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import {
  generateSku,
  generateSkus,
  getSkuCodeSettings,
  listSkuCounters,
  peekNextSkuNumber,
  resolveTypeCode,
  updateSkuCodeSettings,
  type Actor,
} from "../src/skucodes";
import { CatalogueValidationError } from "../src/catalogue";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(TEST_DIR, "..", "..", "..");
const SCHEMA_PATH = join(REPO_ROOT, "packages/db/prisma/schema.prisma");
const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const hasDb = Boolean(TEST_URL);
const describeDb = hasDb ? describe : describe.skip;

let prisma: PrismaClient;
const ACTOR: Actor = { id: "user-test-admin", email: "test-admin@store.local", role: "Owner" };

async function cleanDb() {
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE "audit_logs","inventory_levels","variants","images","products","sku_counters","store_settings" CASCADE`,
  );
}

describeDb("SKU generator service (live Postgres 16)", () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL) {
      throw new Error("DATABASE_URL must equal TEST_DATABASE_URL when running these tests.");
    }
    execSync(`npx prisma migrate deploy --schema ${SCHEMA_PATH}`, { stdio: "ignore" });
    prisma = new PrismaClient({ datasources: { db: { url: TEST_URL } } });
    await cleanDb();
    await prisma.user.upsert({ where: { id: ACTOR.id }, update: {}, create: { id: ACTOR.id, email: ACTOR.email, name: "T", role: "Owner" } });
  });

  afterAll(async () => {
    await cleanDb().catch(() => undefined);
    await prisma?.$disconnect();
  });

  it("returns the defaults: store RH, TSH/PNJ/KRT/FRK", async () => {
    const s = await getSkuCodeSettings();
    expect(s.storeShort).toBe("RH");
    expect(s.typeCodes).toEqual([
      { name: "T-Shirt", code: "TSH" },
      { name: "Panjabi", code: "PNJ" },
      { name: "Kurta", code: "KRT" },
      { name: "Frock", code: "FRK" },
    ]);
  });

  it("generates sequential zero-padded codes, one sequence per type", async () => {
    const a = await generateSku("T-Shirt");
    const b = await generateSku("T-Shirt");
    const c = await generateSku("Panjabi");
    expect(a.sku).toBe("RH-TSH-0001");
    expect(b.sku).toBe("RH-TSH-0002");
    expect(c.sku).toBe("RH-PNJ-0001");
    expect(a.typeCode).toBe("TSH");
    expect(b.number).toBe(2);
    expect(await peekNextSkuNumber("RH", "TSH")).toBe(3);
    expect(await peekNextSkuNumber("RH", "PNJ")).toBe(2);
  });

  it("skips a number whose code already exists as a SKU", async () => {
    // RH-TSH-0003 is next; plant it as a hand-typed SKU first.
    const product = await prisma.product.create({ data: { handle: "collision-tee", title: "Collision Tee", status: "draft" } });
    await prisma.variant.create({
      data: { productId: product.id, sku: "RH-TSH-0003", optionValues: { Size: "M" }, variantKey: "M", pricePaisa: 100000, weightGrams: 180 },
    });
    const g = await generateSku("T-Shirt");
    expect(g.sku).toBe("RH-TSH-0004");
  });

  it("parallel generations produce distinct codes with no gaps or duplicates", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => generateSku("Kurta")));
    const skus = results.map((r) => r.sku);
    expect(new Set(skus).size).toBe(10);
    const numbers = results.map((r) => r.number).sort((x, y) => x - y);
    // Kurta counter started at 1; the sequence test used 0001 for Panjabi
    // only, so Kurta numbers here are 1..10 with no gaps.
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(skus.every((s) => /^RH-KRT-\d{4}$/.test(s))).toBe(true);
  });

  it("auto-registers a suggested code for a new type, then reuses it", async () => {
    const first = await resolveTypeCode("Saree");
    expect(first.code).toBe("SR");
    expect(first.suggested).toBe(true);
    const second = await resolveTypeCode("saree");
    expect(second.code).toBe("SR");
    expect(second.suggested).toBe(false);
    const settings = await getSkuCodeSettings();
    expect(settings.typeCodes.some((t) => t.name === "Saree" && t.code === "SR")).toBe(true);
  });

  it("validates settings updates and persists good ones", async () => {
    await expect(
      updateSkuCodeSettings({ storeShort: "r", typeCodes: [{ name: "T-Shirt", code: "TSH" }] }, ACTOR),
    ).rejects.toThrow(CatalogueValidationError);
    await expect(
      updateSkuCodeSettings(
        { storeShort: "RH", typeCodes: [{ name: "T-Shirt", code: "TSH" }, { name: "Tee", code: "TSH" }] },
        ACTOR,
      ),
    ).rejects.toThrow(/already used/);
    await expect(
      updateSkuCodeSettings({ storeShort: "RH", typeCodes: [{ name: "T-Shirt", code: "T1" }] }, ACTOR),
    ).rejects.toThrow(/A–Z/);
    const saved = await updateSkuCodeSettings(
      { storeShort: "RH", typeCodes: [{ name: "T-Shirt", code: "TSH" }, { name: "Saree", code: "SRE" }] },
      ACTOR,
    );
    expect(saved.typeCodes).toEqual([
      { name: "T-Shirt", code: "TSH" },
      { name: "Saree", code: "SRE" },
    ]);
    // Existing issued codes never change: the TSH counter keeps its place.
    expect(await peekNextSkuNumber("RH", "TSH")).toBe(5);
    // Restore the defaults for the remaining tests in this file.
    await updateSkuCodeSettings(
      {
        storeShort: "RH",
        typeCodes: [
          { name: "T-Shirt", code: "TSH" },
          { name: "Panjabi", code: "PNJ" },
          { name: "Kurta", code: "KRT" },
          { name: "Frock", code: "FRK" },
          { name: "Saree", code: "SR" },
        ],
      },
      ACTOR,
    );
  });

  it("allocates several codes in order for one batch", async () => {
    const countersBefore = await listSkuCounters();
    const tshBefore = countersBefore.find((c) => c.prefix === "RH-TSH")?.nextNumber ?? 1;
    const out = await generateSkus([{ typeName: "T-Shirt" }, { typeName: "T-Shirt" }, { typeName: "T-Shirt" }]);
    expect(out.map((g) => g.number)).toEqual([tshBefore, tshBefore + 1, tshBefore + 2]);
    expect(out.map((g) => g.sku)).toEqual(
      [tshBefore, tshBefore + 1, tshBefore + 2].map((n) => `RH-TSH-${String(n).padStart(4, "0")}`),
    );
  });
});
