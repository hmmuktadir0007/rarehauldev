/**
 * Size chart service integration tests — spec §7.
 * Run against a REAL Postgres 16 (the local `ecommerce_test` database):
 *   npm test --workspace=@ecommerce/db
 * The suite is skipped with a clear message when TEST_DATABASE_URL is unset.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import {
  createSizeChart,
  updateSizeChart,
  duplicateSizeChart,
  deleteSizeChart,
  restoreSizeChartVersion,
  assignSizeChart,
  assignSizeChartByRule,
  previewSizeChartCsv,
  previewSizeChartXlsx,
  commitSizeChartImport,
  getSizeChartById,
  listSizeCharts,
  type Actor,
} from "../src/sizecharts";
import { createProduct, type ProductSaveInput } from "../src/catalogue";
import * as XLSX from "xlsx";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(TEST_DIR, "..", "..", "..");
const SCHEMA_PATH = join(REPO_ROOT, "packages/db/prisma/schema.prisma");
const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const hasDb = Boolean(TEST_URL);
const describeDb = hasDb ? describe : describe.skip;

let prisma: PrismaClient;
const ACTOR: Actor = { id: "user-test-admin", email: "test-admin@store.local", role: "Owner" };

function chartInput(name = "Test Tops", overrides: Record<string, unknown> = {}) {
  return {
    name,
    measurements: [
      { name: "Chest", order: 0 },
      { name: "Length", order: 1 },
    ],
    sizes: [
      { label: "S", order: 0 },
      { label: "M", order: 1 },
    ],
    cells: [
      { measurement: "Chest", size: "S", min: 96, max: 100, unit: "cm" as const },
      { measurement: "Chest", size: "M", min: 101, max: 105, unit: "cm" as const },
      { measurement: "Length", size: "S", min: 68, max: 69, unit: "cm" as const },
      { measurement: "Length", size: "M", min: 70, max: 71, unit: "cm" as const },
    ],
    ...overrides,
  };
}

function sizeProductInput(handle: string, sizeValues: string[] = ["S", "M"]): ProductSaveInput {
  return {
    title: `Product ${handle}`,
    handle,
    status: "draft",
    optionNames: ["Size"],
    optionValues: { Size: sizeValues.map((v, i) => ({ value: v, swatchHex: null, order: i })) },
    variants: sizeValues.map((v, i) => ({
      variantKey: `v${i}`,
      optionValues: { Size: v },
      sku: `SKU-${handle}-${v}`.toUpperCase(),
      pricePaisa: 125000,
      weightGrams: 200,
      stock: 5,
    })),
    images: [],
  };
}

function noSizeProductInput(handle: string): ProductSaveInput {
  return {
    title: `Product ${handle}`,
    handle,
    status: "draft",
    optionNames: ["Colour"],
    optionValues: { Colour: [{ value: "Black", swatchHex: null, order: 0 }] },
    variants: [
      {
        variantKey: "v0",
        optionValues: { Colour: "Black" },
        sku: `SKU-${handle}-BLACK`.toUpperCase(),
        pricePaisa: 125000,
        weightGrams: 200,
        stock: 5,
      },
    ],
    images: [],
  };
}

async function cleanDb() {
  const tables = [
    "audit_logs", "order_lines", "orders", "inventory_levels", "variants", "images",
    "products", "collections", "size_chart_versions", "size_charts", "categories",
    "customers", "price_lists", "locations", "users",
  ];
  for (const t of tables) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${t}" CASCADE`);
  }
}

describeDb("size chart service (live Postgres 16)", () => {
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
  }, 120_000);

  afterAll(async () => {
    await cleanDb().catch(() => undefined);
    await prisma?.$disconnect();
  });

  it("creates a chart in canonical cm and writes an audit entry", async () => {
    const chart = await createSizeChart(chartInput(), ACTOR);
    expect(chart.version).toBe(1);
    const stored = await prisma.sizeChart.findUnique({ where: { id: chart.id } });
    const cells = stored!.cells as Array<{ measurement: string; size: string; minCm: number; maxCm: number }>;
    expect(cells.find((c) => c.measurement === "Chest" && c.size === "S")).toEqual({
      measurement: "Chest",
      size: "S",
      minCm: 96,
      maxCm: 100,
    });
    const audit = await prisma.auditLog.findFirst({ where: { action: "size_chart.create", entityId: chart.id } });
    expect(audit).not.toBeNull();
  });

  it("converts inches to cm on create", async () => {
    const chart = await createSizeChart(
      chartInput("Inch Chart", {
        cells: [{ measurement: "Chest", size: "S", min: 39.4, max: 40, unit: "in" as const }],
      }),
      ACTOR,
    );
    const stored = await prisma.sizeChart.findUnique({ where: { id: chart.id } });
    const cells = stored!.cells as Array<{ minCm: number; maxCm: number | null }>;
    expect(cells[0].minCm).toBe(100.1);
    expect(cells[0].maxCm).toBe(101.6);
  });

  it("rejects a duplicate chart name case-insensitively", async () => {
    await createSizeChart(chartInput("Dup Chart"), ACTOR);
    await expect(createSizeChart(chartInput("dup chart"), ACTOR)).rejects.toThrowError(/already exists/);
  });

  it("rejects invalid charts (no sizes, cell out of range)", async () => {
    await expect(createSizeChart(chartInput("Bad Chart", { sizes: [] }), ACTOR)).rejects.toThrowError(
      /at least one size/,
    );
    await expect(
      createSizeChart(
        chartInput("Bad Chart 2", {
          cells: [{ measurement: "Chest", size: "S", min: 301, max: null, unit: "cm" as const }],
        }),
        ACTOR,
      ),
    ).rejects.toThrowError(/outside 0–300 cm/);
  });

  it("edits in place when unused, snapshots + bumps version when in use", async () => {
    const chart = await createSizeChart(chartInput("Versioned Chart"), ACTOR);
    const edited = await updateSizeChart(
      chart.id,
      chartInput("Versioned Chart", { description: "edited while unused" }),
      ACTOR,
      1,
    );
    expect(edited.chart.version).toBe(1);
    expect(edited.versionBumped).toBe(false);

    const product = await createProduct(sizeProductInput("versioned-tee"), ACTOR);
    await assignSizeChart(chart.id, [product.id], ACTOR);
    const edited2 = await updateSizeChart(
      chart.id,
      chartInput("Versioned Chart", { description: "edited while in use" }),
      ACTOR,
      1,
    );
    expect(edited2.chart.version).toBe(2);
    expect(edited2.versionBumped).toBe(true);
    const versions = await prisma.sizeChartVersion.findMany({ where: { chartId: chart.id } });
    expect(versions).toHaveLength(1);
    expect(versions[0].version).toBe(1);
    const snap = versions[0].snapshot as { description: string | null };
    expect(snap.description).toBe("edited while unused");
  });

  it("restores a past version as a new version", async () => {
    const chart = await createSizeChart(chartInput("Restore Chart"), ACTOR);
    const product = await createProduct(sizeProductInput("restore-tee"), ACTOR);
    await assignSizeChart(chart.id, [product.id], ACTOR);
    await updateSizeChart(chart.id, chartInput("Restore Chart", { description: "v2 text" }), ACTOR, 1);
    const restored = await restoreSizeChartVersion(chart.id, 1, ACTOR);
    expect(restored.version).toBe(3);
    expect(restored.description).toBeNull();
    const versions = await prisma.sizeChartVersion.findMany({ where: { chartId: chart.id }, orderBy: { version: "asc" } });
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
  });

  it("duplicates a chart as a draft with a unique name", async () => {
    const chart = await createSizeChart(chartInput("Original Chart"), ACTOR);
    const copy = await duplicateSizeChart(chart.id, ACTOR);
    expect(copy.name).toBe("Copy of Original Chart");
    expect(copy.status).toBe("draft");
    expect(copy.version).toBe(1);
    const copy2 = await duplicateSizeChart(chart.id, ACTOR);
    expect(copy2.name).toBe("Copy of Original Chart (2)");
  });

  it("blocks delete while products use the chart, and lists them", async () => {
    const chart = await createSizeChart(chartInput("Used Chart"), ACTOR);
    const product = await createProduct(sizeProductInput("used-tee"), ACTOR);
    await assignSizeChart(chart.id, [product.id], ACTOR);
    await expect(deleteSizeChart(chart.id, ACTOR)).rejects.toThrowError(/used by 1 product/);
    await expect(deleteSizeChart(chart.id, ACTOR)).rejects.toThrowError(/Product used-tee/);
    await prisma.product.update({ where: { id: product.id }, data: { sizeChartId: null } });
    await expect(deleteSizeChart(chart.id, ACTOR)).resolves.toMatchObject({ deleted: true });
  });

  it("assigns to products, warns on unmatched sizes, errors without a size axis", async () => {
    const chart = await createSizeChart(chartInput("Assign Chart"), ACTOR);
    const tee = await createProduct(sizeProductInput("assign-tee", ["S", "XL"]), ACTOR);
    const result = await assignSizeChart(chart.id, [tee.id], ACTOR);
    expect(result.assigned).toBe(1);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/"XL"/);
    const withChart = await prisma.product.findUnique({ where: { id: tee.id } });
    expect(withChart!.sizeChartId).toBe(chart.id);

    const cap = await createProduct(noSizeProductInput("assign-cap"), ACTOR);
    await expect(assignSizeChart(chart.id, [cap.id], ACTOR)).rejects.toThrowError(/has no size option/);
    const confirmed = await assignSizeChart(chart.id, [cap.id], ACTOR, { confirmNoSizeAxis: true });
    expect(confirmed.assigned).toBe(1);
  });

  it("assigns by category rule", async () => {
    const chart = await createSizeChart(chartInput("Rule Chart"), ACTOR);
    const category = await prisma.category.create({ data: { name: "Rule Cat", slug: "rule-cat" } });
    const tee = await createProduct(sizeProductInput("rule-tee"), ACTOR);
    await prisma.product.update({ where: { id: tee.id }, data: { categoryId: category.id } });
    const other = await createProduct(sizeProductInput("rule-other"), ACTOR);
    const result = await assignSizeChartByRule(chart.id, { categoryId: category.id }, ACTOR);
    expect(result.assigned).toBe(1);
    expect((await prisma.product.findUnique({ where: { id: tee.id } }))!.sizeChartId).toBe(chart.id);
    expect((await prisma.product.findUnique({ where: { id: other.id } }))!.sizeChartId).toBeNull();
  });

  it("imports from CSV: preview lists row errors, commit is blocked until clean", async () => {
    const bad = previewSizeChartCsv("Measurement,S,M\nChest,96-100,101-105\nLength,68,big\n", "CSV Chart", "cm");
    expect(bad.errors).toHaveLength(1);
    expect(bad.errors[0].row).toBe(3);
    await expect(commitSizeChartImport(bad, ACTOR)).rejects.toThrowError(/Row 3/);
    const good = previewSizeChartCsv("Measurement,S,M\nChest,96-100,101-105\nLength,68-69,70-71\n", "CSV Chart", "cm");
    expect(good.errors).toEqual([]);
    const chart = await commitSizeChartImport(good, ACTOR);
    expect(chart.name).toBe("CSV Chart");
    const stored = await prisma.sizeChart.findUnique({ where: { id: chart.id } });
    expect((stored!.cells as Array<unknown>)).toHaveLength(4);
  });

  it("imports from XLSX", async () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ["Measurement", "S", "M"],
      ["Chest", "96-100", "101-105"],
      ["Length", "68-69", "70-71"],
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Chart");
    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const preview = previewSizeChartXlsx(buffer, "XLSX Chart", "cm");
    expect(preview.errors).toEqual([]);
    const chart = await commitSizeChartImport(preview, ACTOR);
    expect(chart.name).toBe("XLSX Chart");
  });

  it("lists charts with product counts", async () => {
    await createSizeChart(chartInput("Listed Chart"), ACTOR);
    const charts = await listSizeCharts();
    const found = charts.find((c) => c.name === "Listed Chart");
    expect(found).toBeDefined();
    expect(found!._count.products).toBe(0);
    const full = await getSizeChartById(found!.id);
    expect(full!.versions).toEqual([]);
  });
});
