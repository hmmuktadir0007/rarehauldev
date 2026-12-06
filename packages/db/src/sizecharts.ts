/**
 * Size chart service — spec §7. The only place that writes size-chart data
 * to Postgres. Every function:
 *  - validates with core validators (never trusts the caller),
 *  - checks RBAC at the call site (server actions), not here,
 *  - runs in a transaction so a chart is fully saved or not at all,
 *  - writes audit entries (size_chart.create/update/duplicate/delete/
 *    assign/import/restore) with before/after values.
 *
 * Versioning (spec §7.3): editing a chart that is in use snapshots the
 * current content into SizeChartVersion and bumps the version, so past
 * orders keep the version they were placed with. OrderLine.sizeChartVersion
 * already exists; Phase 6 writes it at order time. Editing a chart with no
 * products edits in place (version unchanged).
 */
import { prisma } from "../prisma/client";
import type { Prisma } from "@prisma/client";
import * as XLSX from "xlsx";
import {
  validateSizeChart,
  gridToChartDraft,
  parsePastedGrid,
  parseSizeChartCsv,
  sizeColumnWarnings,
  checkAssignToProduct,
  type SizeChartInput,
  type NormalizedSizeChart,
  type SizeUnit,
  type AssignableProduct,
} from "@ecommerce/core/sizecharts";
import { sanitizeRichText } from "@ecommerce/core/sanitize";
import {
  CatalogueValidationError,
  VersionConflictError,
  collectionProducts,
  type Actor,
} from "./catalogue";

export type { Actor };

type Tx = Prisma.TransactionClient;

async function writeAudit(
  tx: Tx,
  actor: Actor,
  action: string,
  entity: string,
  entityId: string,
  before: unknown,
  after: unknown,
) {
  await tx.auditLog.create({
    data: {
      userId: actor.id,
      action,
      entity,
      entityId,
      before: (before ?? null) as Prisma.InputJsonValue,
      after: (after ?? null) as Prisma.InputJsonValue,
    },
  });
}

/** Plain snapshot of a chart's content, stored in SizeChartVersion. */
export function chartSnapshot(chart: {
  name: string;
  category: string | null;
  description: string | null;
  howToMeasure: string | null;
  howToMeasureImage: string | null;
  fitGuide: string | null;
  status: string;
  measurements: unknown;
  sizes: unknown;
  cells: unknown;
}): Record<string, unknown> {
  return {
    name: chart.name,
    category: chart.category,
    description: chart.description,
    howToMeasure: chart.howToMeasure,
    howToMeasureImage: chart.howToMeasureImage,
    fitGuide: chart.fitGuide,
    status: chart.status,
    measurements: chart.measurements,
    sizes: chart.sizes,
    cells: chart.cells,
  };
}

function chartData(normalized: NormalizedSizeChart): Prisma.SizeChartCreateInput {
  return {
    name: normalized.name,
    category: normalized.category,
    description: normalized.description,
    howToMeasure: normalized.howToMeasure ? sanitizeRichText(normalized.howToMeasure) : null,
    howToMeasureImage: normalized.howToMeasureImage,
    fitGuide: normalized.fitGuide ? sanitizeRichText(normalized.fitGuide) : null,
    status: normalized.status,
    measurements: normalized.measurements as unknown as Prisma.InputJsonValue,
    sizes: normalized.sizes as unknown as Prisma.InputJsonValue,
    cells: normalized.cells as unknown as Prisma.InputJsonValue,
  };
}

async function assertNameFree(tx: Tx, name: string, exceptId?: string) {
  const existing = await tx.sizeChart.findMany({ select: { id: true, name: true } });
  const clash = existing.find((c) => c.id !== exceptId && c.name.toLowerCase() === name.toLowerCase());
  if (clash) throw new CatalogueValidationError([`A size chart named "${clash.name}" already exists.`]);
}

function validateInput(input: SizeChartInput): NormalizedSizeChart {
  const result = validateSizeChart(input);
  if (result.errors.length > 0) throw new CatalogueValidationError(result.errors);
  return result.normalized as NormalizedSizeChart;
}

function productSizeValues(p: {
  optionNames: string[];
  optionValues: unknown;
}): string[] {
  const sizeAxis = p.optionNames.find((n) => n.toLowerCase() === "size");
  if (!sizeAxis) return [];
  const values = (p.optionValues as Record<string, Array<{ value: string }>>)?.[sizeAxis];
  return Array.isArray(values) ? values.map((v) => v.value) : [];
}

async function loadProductsForAssign(tx: Tx, productIds: string[]) {
  const products = await tx.product.findMany({
    where: { id: { in: productIds }, isDeleted: false },
    select: { id: true, title: true, optionNames: true, optionValues: true },
  });
  const found = new Set(products.map((p) => p.id));
  const missing = productIds.filter((id) => !found.has(id));
  if (missing.length > 0) throw new CatalogueValidationError([`${missing.length} selected product(s) no longer exist.`]);
  return products.map((p) => ({
    id: p.id,
    title: p.title,
    sizeValues: productSizeValues(p as { optionNames: string[]; optionValues: unknown }),
  }));
}

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

export async function listSizeCharts() {
  return prisma.sizeChart.findMany({
    include: { _count: { select: { products: true } } },
    orderBy: { name: "asc" },
  });
}

export async function getSizeChartById(id: string) {
  const chart = await prisma.sizeChart.findUnique({
    where: { id },
    include: {
      products: { where: { isDeleted: false }, select: { id: true, title: true, handle: true } },
      versions: { orderBy: { version: "desc" } },
    },
  });
  return chart;
}

export async function getSizeChartVersion(chartId: string, version: number) {
  return prisma.sizeChartVersion.findUnique({ where: { chartId_version: { chartId, version } } });
}

/* ------------------------------------------------------------------ */
/* Writes                                                              */
/* ------------------------------------------------------------------ */

export async function createSizeChart(input: SizeChartInput, actor: Actor) {
  const normalized = validateInput(input);
  return prisma.$transaction(async (tx) => {
    await assertNameFree(tx, normalized.name);
    const chart = await tx.sizeChart.create({ data: chartData(normalized) });
    await writeAudit(tx, actor, "size_chart.create", "SizeChart", chart.id, null, {
      name: chart.name,
      version: chart.version,
      measurements: normalized.measurements.length,
      sizes: normalized.sizes.length,
    });
    return chart;
  });
}

export async function updateSizeChart(
  id: string,
  input: SizeChartInput,
  actor: Actor,
  expectedVersion: number,
) {
  const normalized = validateInput(input);
  return prisma.$transaction(async (tx) => {
    const current = await tx.sizeChart.findUnique({
      where: { id },
      include: { _count: { select: { products: true } } },
    });
    if (!current) throw new CatalogueValidationError(["Size chart not found."]);
    if (current.version !== expectedVersion) {
      throw new VersionConflictError(current.version, current.updatedAt);
    }
    await assertNameFree(tx, normalized.name, id);
    const inUse = current._count.products > 0;
    const nextVersion = inUse ? current.version + 1 : current.version;
    if (inUse) {
      // Snapshot the old version before overwriting (spec §7.3).
      await tx.sizeChartVersion.create({
        data: {
          chartId: id,
          version: current.version,
          snapshot: chartSnapshot(current) as Prisma.InputJsonValue,
          createdBy: actor.id,
        },
      });
    }
    const chart = await tx.sizeChart.update({
      where: { id },
      data: { ...chartData(normalized), version: nextVersion },
    });
    await writeAudit(tx, actor, "size_chart.update", "SizeChart", id, { version: current.version }, { version: nextVersion, name: chart.name });
    return { chart, versionBumped: inUse };
  });
}

export async function duplicateSizeChart(id: string, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const source = await tx.sizeChart.findUnique({ where: { id } });
    if (!source) throw new CatalogueValidationError(["Size chart not found."]);
    const existing = await tx.sizeChart.findMany({ select: { name: true } });
    const names = new Set(existing.map((c) => c.name.toLowerCase()));
    let name = `Copy of ${source.name}`;
    let n = 2;
    while (names.has(name.toLowerCase())) name = `Copy of ${source.name} (${n++})`;
    const chart = await tx.sizeChart.create({
      data: {
        name,
        category: source.category,
        description: source.description,
        howToMeasure: source.howToMeasure,
        howToMeasureImage: source.howToMeasureImage,
        fitGuide: source.fitGuide,
        status: "draft",
        measurements: source.measurements as Prisma.InputJsonValue,
        sizes: source.sizes as Prisma.InputJsonValue,
        cells: source.cells as Prisma.InputJsonValue,
      },
    });
    await writeAudit(tx, actor, "size_chart.duplicate", "SizeChart", chart.id, { sourceId: id }, { name });
    return chart;
  });
}

export async function deleteSizeChart(id: string, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const chart = await tx.sizeChart.findUnique({
      where: { id },
      include: { products: { where: { isDeleted: false }, select: { id: true, title: true } } },
    });
    if (!chart) throw new CatalogueValidationError(["Size chart not found."]);
    if (chart.products.length > 0) {
      const names = chart.products.map((p) => p.title).join(", ");
      throw new CatalogueValidationError([
        `Cannot delete "${chart.name}" — it is used by ${chart.products.length} product(s): ${names}. Reassign those products first.`,
      ]);
    }
    await tx.sizeChart.delete({ where: { id } });
    await writeAudit(tx, actor, "size_chart.delete", "SizeChart", id, { name: chart.name }, null);
    return { deleted: true };
  });
}

/** Restore a past version as the new current version (creates a new version). */
export async function restoreSizeChartVersion(chartId: string, version: number, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const current = await tx.sizeChart.findUnique({
      where: { id: chartId },
      include: { _count: { select: { products: true } } },
    });
    if (!current) throw new CatalogueValidationError(["Size chart not found."]);
    const saved = await tx.sizeChartVersion.findUnique({ where: { chartId_version: { chartId, version } } });
    if (!saved) throw new CatalogueValidationError([`Version ${version} of this chart was not found.`]);
    const snap = saved.snapshot as unknown as NormalizedSizeChart & { name: string };
    if (current._count.products > 0) {
      await tx.sizeChartVersion.create({
        data: {
          chartId,
          version: current.version,
          snapshot: chartSnapshot(current) as Prisma.InputJsonValue,
          createdBy: actor.id,
        },
      });
    }
    const nextVersion = current.version + 1;
    const chart = await tx.sizeChart.update({
      where: { id: chartId },
      data: {
        name: snap.name,
        category: snap.category,
        description: snap.description,
        howToMeasure: snap.howToMeasure,
        howToMeasureImage: snap.howToMeasureImage,
        fitGuide: snap.fitGuide,
        status: snap.status === "draft" ? "draft" : "active",
        measurements: snap.measurements as unknown as Prisma.InputJsonValue,
        sizes: snap.sizes as unknown as Prisma.InputJsonValue,
        cells: snap.cells as unknown as Prisma.InputJsonValue,
        version: nextVersion,
      },
    });
    await writeAudit(tx, actor, "size_chart.restore", "SizeChart", chartId, { version: current.version }, { version: nextVersion, restoredFrom: version });
    return chart;
  });
}

/* ------------------------------------------------------------------ */
/* Assignment                                                          */
/* ------------------------------------------------------------------ */

export async function assignSizeChart(
  chartId: string,
  productIds: string[],
  actor: Actor,
  opts: { confirmNoSizeAxis?: boolean } = {},
) {
  return prisma.$transaction(async (tx) => {
    const chart = await tx.sizeChart.findUnique({ where: { id: chartId } });
    if (!chart) throw new CatalogueValidationError(["Size chart not found."]);
    const products = await loadProductsForAssign(tx, productIds);
    const chartShape = { sizes: (chart.sizes as Array<{ label: string }>) ?? [] };
    const errors: string[] = [];
    for (const p of products) {
      const check = checkAssignToProduct(chartShape, p as AssignableProduct, opts);
      if (check.error) errors.push(check.error);
    }
    if (errors.length > 0) throw new CatalogueValidationError(errors);
    const warnings = sizeColumnWarnings(chartShape, products as AssignableProduct[]);
    await tx.product.updateMany({
      where: { id: { in: productIds } },
      data: { sizeChartId: chartId, version: { increment: 1 } },
    });
    await writeAudit(tx, actor, "size_chart.assign", "SizeChart", chartId, null, {
      products: products.map((p) => p.title),
      warnings,
    });
    return { assigned: productIds.length, warnings };
  });
}

export async function assignSizeChartByRule(
  chartId: string,
  rule: { categoryId?: string; collectionId?: string },
  actor: Actor,
  opts: { confirmNoSizeAxis?: boolean } = {},
) {
  let productIds: string[] = [];
  if (rule.collectionId) {
    const matched = await collectionProducts(rule.collectionId);
    productIds = matched.map((p) => p.id);
  } else if (rule.categoryId) {
    const categoryIds = [rule.categoryId];
    const children = await prisma.category.findMany({ where: { parentId: rule.categoryId }, select: { id: true } });
    categoryIds.push(...children.map((c) => c.id));
    const products = await prisma.product.findMany({
      where: { categoryId: { in: categoryIds }, isDeleted: false },
      select: { id: true },
    });
    productIds = products.map((p) => p.id);
  } else {
    throw new CatalogueValidationError(["Choose a category or a collection to assign by rule."]);
  }
  if (productIds.length === 0) {
    return { assigned: 0, warnings: ["No products matched that rule."] };
  }
  return assignSizeChart(chartId, productIds, actor, opts);
}

export async function unassignSizeChart(productIds: string[], actor: Actor) {
  return prisma.$transaction(async (tx) => {
    await loadProductsForAssign(tx, productIds);
    await tx.product.updateMany({
      where: { id: { in: productIds } },
      data: { sizeChartId: null, version: { increment: 1 } },
    });
    await writeAudit(tx, actor, "size_chart.unassign", "SizeChart", productIds.join(","), null, { products: productIds.length });
    return { unassigned: productIds.length };
  });
}

/* ------------------------------------------------------------------ */
/* Import (CSV / XLSX / paste) — preview first, commit second          */
/* ------------------------------------------------------------------ */

export interface SizeChartImportPreview {
  name: string;
  measurements: SizeChartInput["measurements"];
  sizes: SizeChartInput["sizes"];
  cells: SizeChartInput["cells"];
  errors: Array<{ row: number; message: string }>;
  warnings: string[];
}

function previewFromDraft(
  draft: { measurements: SizeChartInput["measurements"]; sizes: SizeChartInput["sizes"]; cells: SizeChartInput["cells"]; errors: Array<{ row: number; message: string }> },
  name: string,
): SizeChartImportPreview {
  const input: SizeChartInput = { name, measurements: draft.measurements, sizes: draft.sizes, cells: draft.cells };
  const result = validateSizeChart(input);
  const errors = [...draft.errors, ...result.errors.map((message) => ({ row: 0, message }))];
  return { name, measurements: draft.measurements, sizes: draft.sizes, cells: draft.cells, errors, warnings: [] };
}

export function previewSizeChartCsv(csvText: string, name: string, unit: SizeUnit): SizeChartImportPreview {
  const parsed = parseSizeChartCsv(csvText, unit);
  return previewFromDraft(parsed, name);
}

export function previewSizeChartPaste(text: string, name: string, unit: SizeUnit): SizeChartImportPreview {
  const grid = parsePastedGrid(text);
  const draft = gridToChartDraft(grid, unit);
  return previewFromDraft({ ...draft, errors: draft.errors.map((message) => ({ row: 0, message })) }, name);
}

export function previewSizeChartXlsx(buffer: Buffer, name: string, unit: SizeUnit): SizeChartImportPreview {
  let rows: string[][];
  try {
    const workbook = XLSX.read(buffer, { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    if (!sheet) return { name, measurements: [], sizes: [], cells: [], errors: [{ row: 0, message: "The spreadsheet has no sheets." }], warnings: [] };
    rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: "" }) as string[][];
  } catch {
    return { name, measurements: [], sizes: [], cells: [], errors: [{ row: 0, message: "This file is not a valid spreadsheet." }], warnings: [] };
  }
  const text = rows.map((r) => r.join("\t")).join("\n");
  return previewSizeChartPaste(text, name, unit);
}

export async function commitSizeChartImport(preview: SizeChartImportPreview, actor: Actor) {
  if (preview.errors.length > 0) {
    throw new CatalogueValidationError(preview.errors.map((e) => (e.row > 0 ? `Row ${e.row}: ${e.message}` : e.message)));
  }
  const chart = await createSizeChart(
    { name: preview.name, measurements: preview.measurements, sizes: preview.sizes, cells: preview.cells },
    actor,
  );
  return chart;
}
