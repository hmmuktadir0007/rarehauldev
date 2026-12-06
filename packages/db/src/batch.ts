/**
 * Batch product upload service — spec §6.2. The only place that writes
 * import-job data to Postgres. Every function:
 *  - validates with core validators (never trusts the caller),
 *  - checks RBAC at the call site (server actions / route handlers),
 *    not here,
 *  - commits per product in its own transaction (a product is either
 *    fully imported or not at all),
 *  - writes audit entries (import.run / import.commit / import.images /
 *    import.rollback).
 *
 * Background processing (spec §2 names BullMQ on Redis): no Redis is
 * available on this VM, so jobs are Postgres rows (`import_jobs`) and a
 * small in-process worker (`runPendingImportJobs`) processes them. The
 * worker is kicked with Next.js `after()` from the upload/commit
 * actions, so the request returns immediately and the job runs in the
 * background with progress stored on the row. The job model (statuses,
 * progress, report, rollback data) is the same one a BullMQ adapter
 * would use — swapping the runner later does not change the data.
 */
import crypto from "node:crypto";
import { prisma } from "../prisma/client";
import { Prisma } from "@prisma/client";
import * as XLSX from "xlsx";
import {
  BATCH_COLUMNS,
  BATCH_HEADER,
  BATCH_MAX_BYTES,
  BATCH_MAX_ROWS,
  buildBatchErrorCsv,
  buildBatchTemplateCsv,
  imageFileStem,
  matchBatchImageFiles,
  parseBatchText,
  rowsToRecords,
  validateBatchRecords,
  type BatchProductDraft,
  type BatchRecord,
  type BatchRowError,
  type BatchValidationContext,
  type ImageMatch,
} from "@ecommerce/core/batch";
import { inspectImageFile } from "@ecommerce/core/images";
import { sanitizeRichText } from "@ecommerce/core/sanitize";
import { generateVariantGrid } from "@ecommerce/core/variants";
import { FALLBACK_TYPE_NAME } from "@ecommerce/core/skucodes";
import { generateSku, generateSkus } from "./skucodes";
import { storageFromEnv, type ImageStorage } from "./storage";
import { processImage } from "./image-processing";
import {
  attachImageToProduct,
  createCategory,
  createProduct,
  getDefaultLocation,
  getProductForEdit,
  setProductImageMissing,
  updateProduct,
  CatalogueValidationError,
  type Actor,
  type ImageRowInput,
  type ProductSaveInput,
  type VariantRowInput,
} from "./catalogue";

export type { Actor };

type Tx = Prisma.TransactionClient;

export type ImportJobStatus =
  | "uploaded"
  | "parsing"
  | "awaiting_review"
  | "committing"
  | "completed"
  | "failed"
  | "rolled_back";

export type OnExisting = "update" | "skip" | "fail";

export interface ImportJobView {
  id: string;
  kind: string;
  parentId: string | null;
  fileName: string;
  fileSizeBytes: number;
  fileHash: string;
  status: ImportJobStatus;
  onExisting: OnExisting;
  createCategories: boolean;
  totalRows: number;
  processedRows: number;
  progressPct: number;
  currentRow: number;
  preview: Record<string, unknown> | null;
  errors: BatchRowError[];
  report: Record<string, unknown> | null;
  productId: string | null;
  productHandle: string | null;
  createdById: string;
  startedAt: string | null;
  completedAt: string | null;
  expiresAt: string;
  rolledBackAt: string | null;
  createdAt: string;
  /** True when this exact file (same SHA-256) was already imported. */
  duplicateOfFile: string | null;
}

export interface ImportJobReport {
  startedAt: string;
  completedAt: string;
  durationMs: number;
  totalRows: number;
  totalProducts: number;
  created: Array<{ handle: string; title: string; productId: string; generatedSkus?: string[] }>;
  updated: Array<{ handle: string; title: string; productId: string; generatedSkus?: string[] }>;
  skipped: Array<{ handle: string; title: string }>;
  failed: Array<{ handle: string; title: string; reason: string }>;
  images: Array<{ handle: string; url: string; ok: boolean; error?: string }>;
  validOnly: boolean;
}

export interface ImportJobPreview {
  counts: {
    totalRows: number;
    totalProducts: number;
    productsToCreate: number;
    productsToUpdate: number;
    productsToSkip: number;
    productsToFail: number;
    variantsToCreate: number;
    variantsToUpdate: number;
    rowsWithErrors: number;
  };
  products: Array<{
    handle: string;
    title: string;
    action: string;
    variants: number;
    rows: number[];
    hasErrors: boolean;
  }>;
  /** Codes generated for blank-SKU rows (shown in the preview + report). */
  generatedSkus?: Array<{ handle: string; variantKey: string; sku: string }>;
  /** Spreadsheet warnings, e.g. formula cells / merged ranges (§15). */
  warnings?: string[];
}

const JOB_TTL_MS = 90 * 24 * 60 * 60 * 1000; // jobs + reports kept 90 days
export const ROLLBACK_WINDOW_MS = 24 * 60 * 60 * 1000; // rollback within 24h

function storage(): ImageStorage {
  return storageFromEnv({ uploadsRoot: process.cwd() + "/public" });
}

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

export function jobToView(job: {
  id: string;
  kind: string;
  parentId: string | null;
  fileName: string;
  fileSizeBytes: number;
  fileHash: string;
  status: string;
  onExisting: string;
  createCategories: boolean;
  totalRows: number;
  processedRows: number;
  progressPct: number;
  currentRow: number;
  preview: unknown;
  errors: unknown;
  report: unknown;
  productId: string | null;
  productHandle: string | null;
  createdById: string;
  startedAt: Date | null;
  completedAt: Date | null;
  expiresAt: Date;
  rolledBackAt: Date | null;
  createdAt: Date;
}, duplicateOfFile: string | null = null): ImportJobView {
  return {
    id: job.id,
    kind: job.kind,
    parentId: job.parentId,
    fileName: job.fileName,
    fileSizeBytes: job.fileSizeBytes,
    fileHash: job.fileHash,
    status: job.status as ImportJobStatus,
    onExisting: job.onExisting as OnExisting,
    createCategories: job.createCategories,
    totalRows: job.totalRows,
    processedRows: job.processedRows,
    progressPct: job.progressPct,
    currentRow: job.currentRow,
    preview: (job.preview ?? null) as Record<string, unknown> | null,
    errors: (job.errors ?? []) as unknown as BatchRowError[],
    report: (job.report ?? null) as Record<string, unknown> | null,
    productId: job.productId,
    productHandle: job.productHandle,
    createdById: job.createdById,
    startedAt: job.startedAt?.toISOString() ?? null,
    completedAt: job.completedAt?.toISOString() ?? null,
    expiresAt: job.expiresAt.toISOString(),
    rolledBackAt: job.rolledBackAt?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
    duplicateOfFile,
  };
}

/* ------------------------------------------------------------------ */
/* Template                                                            */
/* ------------------------------------------------------------------ */

/** XLSX template: a Products sheet with example rows + a Guide sheet. */
export function buildBatchTemplateXlsx(): Buffer {
  const header = BATCH_HEADER;
  const examples = [
    ["classic-cotton-tee", "Classic Cotton Tee", "Soft combed cotton tee, regular fit.", "draft", "Rarehaul", "Men > Tops > T-Shirts", "cotton,new", "Size", "Colour", "", "M", "Black", "", "TEE-BLK-M", "1250.00", "1490.00", "10", "", "", "180", "https://example.com/images/tee-black.jpg", "Classic Cotton Tee in black", "", "", ""],
    ["classic-cotton-tee", "", "", "", "", "", "", "Size", "Colour", "", "L", "Black", "", "TEE-BLK-L", "1250.00", "1490.00", "8", "", "", "180", "", "", "", "", ""],
    ["linen-kurta", "Linen Kurta", "Breathable linen kurta for summer.", "draft", "Rarehaul", "Men > Ethnic > Kurtas", "linen,summer", "Size", "", "", "M", "", "", "KUR-LIN-M", "2450.00", "", "5", "", "", "320", "https://example.com/images/kurta.jpg", "Linen Kurta", "Men's Tops", "", ""],
  ];
  const productsSheet = XLSX.utils.aoa_to_sheet([header, ...examples]);
  const guideSheet = XLSX.utils.aoa_to_sheet([
    ["Column", "Required", "Rules"],
    ...BATCH_COLUMNS.map((c) => [c.name, c.required ? "Yes" : "No", c.guide]),
    [],
    ["Limits", "", "Max 5 MB or 5,000 rows per file. Larger files must be split."],
    ["Matching", "", "Products are matched by product_handle, variants by SKU. Re-uploading the same file updates instead of duplicating."],
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, productsSheet, "Products");
  XLSX.utils.book_append_sheet(workbook, guideSheet, "Guide");
  return Buffer.from(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
}

/* ------------------------------------------------------------------ */
/* Create a job (upload)                                               */
/* ------------------------------------------------------------------ */

export async function createImportJob(input: {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  onExisting: OnExisting;
  createCategories: boolean;
  actor: Actor;
}): Promise<ImportJobView> {
  if (input.buffer.length === 0) throw new CatalogueValidationError(["The file is empty."]);
  if (input.buffer.length > BATCH_MAX_BYTES) {
    throw new CatalogueValidationError([
      `The file is ${(input.buffer.length / 1024 / 1024).toFixed(1)} MB — the limit is 5 MB. Split it into smaller files (at most 5,000 rows each) and upload them one at a time.`,
    ]);
  }
  const lower = input.fileName.toLowerCase();
  if (!lower.endsWith(".csv") && !lower.endsWith(".xlsx")) {
    throw new CatalogueValidationError(["Only CSV (.csv) and Excel (.xlsx) files are accepted."]);
  }
  const fileHash = crypto.createHash("sha256").update(input.buffer).digest("hex");
  const job = await prisma.importJob.create({
    data: {
      kind: "bulk-upload",
      fileName: input.fileName,
      fileKey: "",
      fileSizeBytes: input.buffer.length,
      fileHash,
      mimeType: input.mimeType,
      status: "uploaded",
      onExisting: input.onExisting,
      createCategories: input.createCategories,
      createdById: input.actor.id,
      expiresAt: new Date(Date.now() + JOB_TTL_MS),
    },
  });
  const key = `imports/${job.id}/${input.fileName.replace(/[^A-Za-z0-9/_.\\-]/g, "_")}`;
  await storage().put(key, input.buffer, input.mimeType || "application/octet-stream");
  const updated = await prisma.importJob.update({ where: { id: job.id }, data: { fileKey: key } });
  const duplicate = await prisma.importJob.findFirst({
    where: { fileHash, id: { not: job.id }, kind: "bulk-upload", status: { in: ["awaiting_review", "completed"] } },
    select: { id: true },
  });
  await prisma.auditLog.create({
    data: { userId: input.actor.id, action: "import.run", entity: "ImportJob", entityId: job.id, before: Prisma.JsonNull, after: { fileName: input.fileName, fileSizeBytes: input.buffer.length } },
  });
  return jobToView(updated, duplicate?.id ?? null);
}

export async function getImportJob(id: string): Promise<ImportJobView | null> {
  const job = await prisma.importJob.findUnique({ where: { id } });
  return job ? jobToView(job) : null;
}

export async function listImportJobs(): Promise<ImportJobView[]> {
  await purgeExpiredImportJobs().catch(() => undefined);
  const jobs = await prisma.importJob.findMany({
    where: { kind: "bulk-upload" },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return jobs.map((j) => jobToView(j));
}

/** Delete jobs + their stored files older than 90 days (spec §6.2). */
export async function purgeExpiredImportJobs(): Promise<number> {
  const expired = await prisma.importJob.findMany({
    where: { expiresAt: { lt: new Date() } },
    select: { id: true, fileKey: true, errorReportKey: true },
  });
  if (expired.length === 0) return 0;
  const store = storage();
  for (const job of expired) {
    await store.delete(job.fileKey).catch(() => undefined);
    if (job.errorReportKey) await store.delete(job.errorReportKey).catch(() => undefined);
  }
  const deleted = await prisma.importJob.deleteMany({ where: { id: { in: expired.map((j) => j.id) } } });
  return deleted.count;
}

/* ------------------------------------------------------------------ */
/* Parse job                                                           */
/* ------------------------------------------------------------------ */

/**
 * The "type" a generated item code is based on, for a batch draft:
 * the leaf category name from `category_path` (e.g. "T-Shirts" from
 * "Men > Tops > T-Shirts"), the existing category's name when the path
 * is empty, else the "General" fallback. Batch rows carry no product
 * type column; the single-product form uses its `productType` field.
 */
async function typeNameForDraft(draft: BatchProductDraft): Promise<string> {
  const path = (draft.categoryPath ?? "").trim();
  if (path) {
    const leaf = path.split(">").map((s) => s.trim()).filter(Boolean).pop();
    if (leaf) return leaf;
  }
  if (draft.categoryId) {
    const cat = await prisma.category.findUnique({ where: { id: draft.categoryId }, select: { name: true } });
    if (cat) return cat.name;
  }
  return FALLBACK_TYPE_NAME;
}

const CLAIM_STALE_MS = 5 * 60 * 1000;

/**
 * Atomically claim a job for this worker pass. Returns false when
 * another pass already claimed it (or the status moved on) — the caller
 * must then do nothing. Claims older than 5 minutes are stale (the
 * worker crashed) and may be re-claimed. Without this, two kicks (e.g.
 * the admin's confirm + a manual worker run) processed the same job
 * concurrently and created duplicate products.
 */
async function claimJob(jobId: string, status: string): Promise<boolean> {
  const staleBefore = new Date(Date.now() - CLAIM_STALE_MS);
  const claimed = await prisma.importJob.updateMany({
    where: { id: jobId, status, OR: [{ claimedAt: null }, { claimedAt: { lt: staleBefore } }] },
    data: { claimedAt: new Date() },
  });
  return claimed.count > 0;
}

async function releaseClaim(jobId: string): Promise<void> {
  await prisma.importJob.update({ where: { id: jobId }, data: { claimedAt: null } }).catch(() => undefined);
}

async function buildValidationContext(onExisting: OnExisting, createCategories: boolean): Promise<BatchValidationContext> {
  const [variants, products, categories, locations, charts] = await Promise.all([
    prisma.variant.findMany({ select: { sku: true, productId: true, product: { select: { title: true, handle: true } } } }),
    prisma.product.findMany({ where: { isDeleted: false }, select: { id: true, handle: true, title: true } }),
    prisma.category.findMany({ select: { id: true, name: true, parentId: true } }),
    prisma.location.findMany({ where: { isActive: true }, select: { name: true } }),
    prisma.sizeChart.findMany({ select: { id: true, name: true } }),
  ]);
  const existingSkus = new Map<string, { productId: string; productTitle: string; handle: string }>();
  for (const v of variants) {
    existingSkus.set(v.sku.toLowerCase(), { productId: v.productId, productTitle: v.product.title, handle: v.product.handle });
  }
  const existingHandles = new Map(products.map((p) => [p.handle.toLowerCase(), { id: p.id, title: p.title }]));
  const existingBarcodes = new Map<string, string>();
  for (const v of await prisma.variant.findMany({ where: { barcode: { not: null } }, select: { barcode: true, product: { select: { title: true } } } })) {
    if (v.barcode) existingBarcodes.set(v.barcode, v.product.title);
  }
  // Full category paths ("men > tops > t-shirts") from the tree.
  const byId = new Map(categories.map((c) => [c.id, c]));
  const categoriesByPath = new Map<string, string>();
  for (const c of categories) {
    const segments: string[] = [c.name];
    let parentId = c.parentId;
    while (parentId) {
      const parent = byId.get(parentId);
      if (!parent) break;
      segments.unshift(parent.name);
      parentId = parent.parentId;
    }
    categoriesByPath.set(segments.map((s) => s.toLowerCase()).join(" > "), c.id);
  }
  return {
    existingSkus,
    existingHandles,
    existingBarcodes,
    categoriesByPath,
    locationsByName: new Map(locations.map((l) => [l.name.toLowerCase(), l.name])),
    sizeChartsByName: new Map(charts.map((c) => [c.name.toLowerCase(), c.id])),
    onExisting,
    createCategories,
  };
}

/**
 * XLSX buffer → string rows (first sheet, header row 1). Cells are read
 * with `raw: false` so values come back as their formatted text — a SKU or
 * barcode cell formatted as text keeps its leading zeros ("0123" stays
 * "0123", spec §15), instead of being converted to the number 123.
 * Formula cells read as their cached values (the stored result, never the
 * formula itself); see `xlsxWarnings` for the flagging of those cells.
 */
export function xlsxBufferToRows(buffer: Buffer): string[][] {
  const workbook = XLSX.read(buffer, { type: "buffer" });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error("The spreadsheet has no sheets.");
  const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: "", raw: false }) as unknown[][];
  return rows.map((r) => r.map((c) => (c == null ? "" : String(c)).trim())).filter((r) => r.some((c) => c !== ""));
}

/**
 * Warnings for a spreadsheet upload (spec §15): formula cells are read as
 * their cached values only, and merged cells only carry a value in their
 * top-left cell — both are flagged so the admin can check the file instead
 * of silently importing a wrong value.
 */
export function xlsxWarnings(buffer: Buffer): string[] {
  const warnings: string[] = [];
  let workbook;
  try {
    workbook = XLSX.read(buffer, { type: "buffer" });
  } catch {
    return warnings;
  }
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) return warnings;
  const formulaCells: string[] = [];
  for (const [ref, cell] of Object.entries(sheet)) {
    if (ref.startsWith("!")) continue;
    const c = cell as { f?: string };
    if (typeof c?.f === "string") formulaCells.push(ref);
  }
  if (formulaCells.length > 0) {
    warnings.push(
      `Formula cells were read as their stored values only: ${formulaCells.slice(0, 10).join(", ")}${formulaCells.length > 10 ? ` and ${formulaCells.length - 10} more` : ""}. Check the values before committing.`,
    );
  }
  const merges = (sheet["!merges"] as Array<{ s: { r: number; c: number }; e: { r: number; c: number } }> | undefined) ?? [];
  if (merges.length > 0) {
    warnings.push(
      `${merges.length} merged cell range${merges.length > 1 ? "s" : ""} found — only the top-left cell of a merged range carries a value; the other cells read as empty. Check the file before committing.`,
    );
  }
  return warnings;
}

function isXlsx(buffer: Buffer, fileName: string): boolean {
  if (fileName.toLowerCase().endsWith(".xlsx")) return true;
  // ZIP magic bytes (XLSX is a zip archive).
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
}

/**
 * Parse + validate the uploaded file. Runs in the background worker.
 * Stores the preview (counts + per-product plan) and all row errors;
 * a missing required column or an oversize file fails the job outright.
 */
export async function runParseJob(jobId: string): Promise<void> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== "bulk-upload" || job.status !== "uploaded") return;
  if (!(await claimJob(jobId, "uploaded"))) return;
  const startedAt = new Date();
  await prisma.importJob.update({
    where: { id: jobId },
    data: { status: "parsing", startedAt, processedRows: 0, progressPct: 0, currentRow: 0 },
  });
  const fail = async (message: string) => {
    await prisma.importJob.update({
      where: { id: jobId },
      data: {
        status: "failed",
        completedAt: new Date(),
        errors: [{ row: 0, column: "", value: "", rule: message, fix: "Fix the file and upload it again, or use the Retry button to re-parse the stored file." }],
      },
    });
  };
  try {
    const buffer = await storage().get(job.fileKey);
    let rows: string[][];
    if (isXlsx(buffer, job.fileName)) {
      try {
        rows = xlsxBufferToRows(buffer);
      } catch {
        await fail("This file is not a valid spreadsheet.");
        return;
      }
    } else {
      const parsed = parseBatchText(buffer);
      if (parsed.error) {
        await fail(parsed.error);
        return;
      }
      rows = parsed.rows;
    }
    if (rows.length - 1 > BATCH_MAX_ROWS) {
      await fail(`The file has ${rows.length - 1} data rows — the limit is ${BATCH_MAX_ROWS} rows. Split it into smaller files and upload them one at a time.`);
      return;
    }
    const { records, missingColumns, header } = rowsToRecords(rows);
    if (missingColumns.length > 0) {
      await fail(
        `Missing required column${missingColumns.length > 1 ? "s" : ""}: ${missingColumns.join(", ")}. The header must include exactly: ${BATCH_HEADER.join(", ")}.`,
      );
      return;
    }
    const ctx = await buildValidationContext(job.onExisting as OnExisting, job.createCategories);
    const result = validateBatchRecords(records, ctx);
    // Allocate generated SKUs for blank-SKU rows now (parse time) so the
    // preview shows the real codes that will be committed. Skipped /
    // failed products get none — their rows never commit. Numbers are
    // consumed even if the admin abandons the job (gaps are expected).
    const manualSkus = new Set<string>();
    for (const p of result.products) {
      for (const v of p.variants) if (v.sku) manualSkus.add(v.sku.toLowerCase());
    }
    const generatedSkus: Array<{ handle: string; variantKey: string; sku: string }> = [];
    let reusedSkus = 0;
    for (const p of result.products) {
      if (p.action === "skip" || p.action === "fail") continue;
      const blanks = p.variants.filter((v) => v.sku === "");
      if (blanks.length === 0) continue;
      // Re-import idempotency: a blank row for a variant that already
      // exists (same variantKey on the existing product) reuses that
      // variant's SKU instead of allocating a new code — otherwise every
      // re-upload would churn the item code, breaking the rule that
      // issued codes never change (and any image file named after it).
      const reuseByKey = new Map<string, string>();
      if (p.action === "update" && p.existingProductId) {
        const existingProduct = await getProductForEdit(p.existingProductId);
        for (const v of existingProduct?.variants ?? []) {
          reuseByKey.set(v.variantKey, v.sku);
        }
      }
      const toAllocate = blanks.filter((v) => {
        const reused = reuseByKey.get(v.variantKey);
        if (reused) {
          v.sku = reused;
          v.skuGenerated = false;
          v.action = "update";
          reusedSkus++;
          manualSkus.add(reused.toLowerCase());
          return false;
        }
        return true;
      });
      if (toAllocate.length === 0) continue;
      const typeName = await typeNameForDraft(p);
      const allocated = await generateSkus(
        toAllocate.map(() => ({ typeName })),
        new Set(manualSkus),
      );
      for (const [i, v] of toAllocate.entries()) {
        v.sku = allocated[i].sku;
        v.skuGenerated = true;
        manualSkus.add(allocated[i].sku.toLowerCase());
        generatedSkus.push({ handle: p.handle, variantKey: v.variantKey, sku: allocated[i].sku });
      }
    }
    // Reused SKUs were counted as "to create" by validation (the row was
    // blank); they are updates, so fix the preview counts.
    if (reusedSkus > 0) {
      result.counts.variantsToCreate -= reusedSkus;
      result.counts.variantsToUpdate += reusedSkus;
    }
    const preview: ImportJobPreview = {
      counts: result.counts,
      generatedSkus,
      products: result.products.map((p) => ({
        handle: p.handle,
        title: p.title,
        action: p.action,
        variants: p.variants.length,
        rows: p.rows,
        hasErrors: p.rows.some((row) => result.errors.some((e) => e.row === row)),
      })),
    };
    let errorReportKey: string | null = null;
    if (result.errors.length > 0) {
      const csv = buildBatchErrorCsv(records, result.errors, header);
      const stored = await storage().put(`imports/${jobId}/errors.csv`, Buffer.from(csv, "utf-8"), "text/csv");
      errorReportKey = stored.key;
    }
    // Spreadsheet warnings (§15): formulas / merged ranges on XLSX uploads.
    if (isXlsx(buffer, job.fileName)) {
      const warnings = xlsxWarnings(buffer);
      if (warnings.length > 0) preview.warnings = warnings;
    }
    await prisma.importJob.update({
      where: { id: jobId },
      data: {
        status: "awaiting_review",
        totalRows: records.length,
        processedRows: records.length,
        progressPct: 100,
        currentRow: records.length + 1,
        preview: preview as unknown as Prisma.InputJsonValue,
        errors: result.errors as unknown as Prisma.InputJsonValue,
        errorReportKey,
        // Keep the validated drafts for the commit step without re-parsing.
        parsedData: { products: result.products } as unknown as Prisma.InputJsonValue,
      },
    });
  } catch (e) {
    await fail(e instanceof Error ? e.message : "Parsing failed.");
  }
}

/** Re-run parsing for a failed job without re-uploading (spec §6.2). */
export async function retryParseJob(jobId: string, actor: Actor): Promise<void> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== "bulk-upload") throw new CatalogueValidationError(["Import job not found"]);
  if (job.status !== "failed") throw new CatalogueValidationError(["Only a failed job can be re-parsed"]);
  await prisma.importJob.update({ where: { id: jobId }, data: { status: "uploaded", claimedAt: null, errors: [], preview: Prisma.JsonNull, parsedData: Prisma.JsonNull, errorReportKey: null } });
  await prisma.auditLog.create({
    data: { userId: actor.id, action: "import.run", entity: "ImportJob", entityId: jobId, before: { status: "failed" }, after: { status: "uploaded", retried: true } },
  });
  void runPendingImportJobs();
}

/* ------------------------------------------------------------------ */
/* Commit                                                              */
/* ------------------------------------------------------------------ */

/** Full product snapshot (for rollback of an updated product). Exported for the Phase 7 source-import service, which reuses it to rebuild a save input from a live product when resolving duplicates. */
interface ProductSnapshot {
  input: ProductSaveInput;
  version: number;
  variantIds: string[];
}

export function productToSaveInput(
  p: NonNullable<Awaited<ReturnType<typeof getProductForEdit>>>,
): { input: ProductSaveInput; version: number; variantIds: string[] } {
  const variants: VariantRowInput[] = p.variants.map((v, i) => {
    const stock = v.inventory.reduce((n, l) => n + l.onHand, 0);
    const firstLevel = v.inventory[0];
    return {
      id: v.id,
      variantKey: v.variantKey,
      optionValues: (v.optionValues ?? {}) as Record<string, string>,
      sku: v.sku,
      pricePaisa: v.pricePaisa,
      compareAtPaisa: v.compareAtPaisa ?? null,
      costPaisa: v.costPaisa ?? null,
      barcode: v.barcode ?? null,
      weightGrams: v.weightGrams,
      lengthCm: v.lengthCm ?? null,
      widthCm: v.widthCm ?? null,
      heightCm: v.heightCm ?? null,
      requiresShipping: v.requiresShipping,
      taxable: v.taxable,
      stock,
      locationId: firstLevel?.locationId ?? null,
      status: v.status as "active" | "archived",
      imageIds: v.imageIds ?? [],
      position: v.position ?? i,
    };
  });
  return {
    input: {
      title: p.title,
      handle: p.handle,
      description: p.description ?? "",
      status: p.status as "draft" | "active" | "archived",
      brand: p.brand ?? undefined,
      vendor: p.vendor ?? undefined,
      categoryId: p.categoryId ?? null,
      productType: p.productType ?? undefined,
      tags: p.tags ?? [],
      gender: (p.gender as "men" | "women" | "unisex" | "kids" | undefined) ?? undefined,
      ageGroup: p.ageGroup ?? undefined,
      sizeChartId: p.sizeChartId ?? null,
      optionNames: p.optionNames ?? [],
      optionValues: (p.optionValues ?? {}) as Record<string, Array<{ value: string; swatchHex?: string | null; order: number }>>,
      seoTitle: p.seoTitle ?? undefined,
      seoDescription: p.seoDescription ?? undefined,
      hsCode: p.hsCode ?? undefined,
      variants,
      images: p.images.map((img) => ({
        id: img.id,
        url: img.url,
        altText: img.altText,
        width: img.width,
        height: img.height,
        fileSize: img.fileSize,
        sortOrder: img.sortOrder,
        variantIds: img.variantIds ?? [],
      })),
    },
    version: p.version,
    variantIds: p.variants.map((v) => v.id),
  };
}

async function ensureCategoryPath(
  segments: string[],
  actor: Actor,
): Promise<string> {
  // Reuse the catalogue category service (max 4 levels, cycle check).
  let parentId: string | null = null;
  for (const name of segments) {
    const existing: { id: string } | null = await prisma.category.findFirst({
      where: { name: { equals: name, mode: "insensitive" }, parentId },
      select: { id: true },
    });
    if (existing) {
      parentId = existing.id;
      continue;
    }
    const created = await createCategory({ name, parentId }, actor);
    parentId = created.id;
  }
  return parentId as string;
}

function draftToSaveInput(
  draft: BatchProductDraft,
  opts: {
    categoryId: string | null;
    sizeChartId: string | null;
    locationIds: Map<string, string>;
    defaultLocationId: string;
    mergeWith?: NonNullable<Awaited<ReturnType<typeof getProductForEdit>>>;
  },
): ProductSaveInput {
  const base = opts.mergeWith ? productToSaveInput(opts.mergeWith).input : null;
  // Merge semantics on update: variants not listed in the file are kept.
  const mergedVariants = new Map<string, VariantRowInput>();
  if (base) {
    for (const v of base.variants) mergedVariants.set(v.variantKey, v);
  }
  for (const [i, v] of draft.variants.entries()) {
    const locationId = v.location
      ? opts.locationIds.get(v.location.toLowerCase()) ?? opts.defaultLocationId
      : opts.defaultLocationId;
    const prev = mergedVariants.get(v.variantKey);
    mergedVariants.set(v.variantKey, {
      ...(prev ?? {}),
      id: prev?.id,
      variantKey: v.variantKey,
      optionValues: v.optionValues,
      sku: v.sku,
      pricePaisa: v.pricePaisa,
      compareAtPaisa: v.compareAtPaisa,
      costPaisa: prev?.costPaisa ?? null,
      barcode: v.barcode,
      weightGrams: v.weightGrams,
      lengthCm: prev?.lengthCm ?? null,
      widthCm: prev?.widthCm ?? null,
      heightCm: prev?.heightCm ?? null,
      requiresShipping: prev?.requiresShipping ?? true,
      taxable: prev?.taxable ?? true,
      stock: v.stock,
      locationId,
      status: prev?.status ?? "active",
      imageIds: prev?.imageIds ?? [],
      position: prev?.position ?? i,
    });
  }
  // Option axes: the file's axes win; kept variants' axes are already in
  // the merged set, so rebuild optionValues from all merged variants.
  const optionValues: Record<string, Array<{ value: string; order: number }>> = {};
  for (const name of draft.optionNames) {
    const seen = new Map<string, number>();
    for (const v of mergedVariants.values()) {
      const val = v.optionValues[name];
      if (val && !seen.has(val)) seen.set(val, seen.size);
    }
    optionValues[name] = [...seen.entries()].map(([value, order]) => ({ value, order }));
  }
  // Axes from the existing product that the file does not mention are kept
  // when merging (a file that adds a Size variant to a Size+Colour
  // product must not drop the Colour axis).
  if (base) {
    for (const name of base.optionNames) {
      if (!optionValues[name]) optionValues[name] = base.optionValues[name] ?? [];
    }
  }
  const optionNames = [...new Set([...draft.optionNames, ...(base?.optionNames ?? [])])];
  return {
    title: draft.title,
    handle: draft.handle,
    description: sanitizeRichText(draft.description || ""),
    status: draft.status,
    brand: draft.brand ?? base?.brand ?? undefined,
    vendor: base?.vendor ?? undefined,
    categoryId: opts.categoryId ?? base?.categoryId ?? null,
    productType: base?.productType ?? undefined,
    tags: draft.tags.length > 0 ? draft.tags : base?.tags ?? [],
    gender: base?.gender as "men" | "women" | "unisex" | "kids" | undefined,
    ageGroup: base?.ageGroup ?? undefined,
    sizeChartId: opts.sizeChartId ?? base?.sizeChartId ?? null,
    optionNames,
    optionValues,
    seoTitle: draft.seoTitle ?? base?.seoTitle ?? undefined,
    seoDescription: draft.seoDescription ?? base?.seoDescription ?? undefined,
    hsCode: base?.hsCode ?? undefined,
    variants: [...mergedVariants.values()],
    images: base?.images ?? [],
  };
}

interface RollbackEntry {
  action: "created" | "updated";
  productId: string;
  handle: string;
  title: string;
  version: number;
  variantIds: string[];
  before?: ProductSnapshot;
}

/**
 * Commit the parsed job. Runs in the background worker after the admin
 * confirms. Each product commits in its own transaction (via the
 * catalogue service); a failed product is recorded and the rest still
 * commit. Image downloads are enqueued as one child job per product.
 */
export async function runCommitJob(jobId: string): Promise<void> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== "bulk-upload" || job.status !== "committing") return;
  if (!(await claimJob(jobId, "committing"))) return;
  const actor = await actorForJob(job.createdById);
  const startedAt = job.startedAt ?? job.createdAt;
  const parsed = (job.parsedData ?? {}) as { products?: BatchProductDraft[] };
  const products = parsed.products ?? [];
  const errors = (job.errors ?? []) as unknown as BatchRowError[];
  const errorRows = new Set(errors.map((e) => e.row));
  const validOnly = job.commitValidOnly;
  const report: ImportJobReport = {
    startedAt: startedAt.toISOString(),
    completedAt: "",
    durationMs: 0,
    totalRows: job.totalRows,
    totalProducts: products.length,
    created: [],
    updated: [],
    skipped: [],
    failed: [],
    images: [],
    validOnly,
  };
  const rollback: RollbackEntry[] = [];
  const locations = await prisma.location.findMany({ where: { isActive: true }, select: { id: true, name: true } });
  const locationIds = new Map(locations.map((l) => [l.name.toLowerCase(), l.id]));
  const defaultLocation = await getDefaultLocation();
  const defaultLocationId = locationIds.get(defaultLocation.name.toLowerCase()) ?? defaultLocation.id;

  let processed = 0;
  for (const draft of products) {
    processed++;
    const hasErrors = draft.rows.some((r) => errorRows.has(r));
    await prisma.importJob.update({
      where: { id: jobId },
      data: {
        processedRows: processed,
        progressPct: Math.round((processed / Math.max(1, products.length)) * 100),
        currentRow: draft.rows[0] ?? 0,
      },
    });
    if (draft.action === "skip") {
      report.skipped.push({ handle: draft.handle, title: draft.title });
      continue;
    }
    if (draft.action === "fail") {
      report.failed.push({ handle: draft.handle, title: draft.title, reason: "Product already exists and \"When a product exists\" is set to Fail." });
      continue;
    }
    if (hasErrors && !validOnly) {
      report.failed.push({ handle: draft.handle, title: draft.title, reason: "Rows have validation errors." });
      continue;
    }
    if (hasErrors && validOnly) {
      // "Import valid rows only": a product whose own rows error is left
      // out entirely (per-product transactions cannot split a product).
      report.failed.push({ handle: draft.handle, title: draft.title, reason: "Rows have validation errors — skipped by \"Import valid rows only\"." });
      continue;
    }
    try {
      // Safety net for generated SKUs: a draft that still has a blank
      // SKU (parsed before this feature) gets one now, and an allocated
      // SKU that was taken after parse time is replaced with a fresh one
      // — the commit never fails on a generated-code collision.
      const typeName = await typeNameForDraft(draft);
      for (const v of draft.variants) {
        if (v.sku !== "" && !v.skuGenerated) continue;
        if (v.sku !== "") {
          const taken = await prisma.variant.findUnique({ where: { sku: v.sku }, select: { id: true } });
          if (!taken) continue;
        }
        const g = await generateSku(typeName);
        v.sku = g.sku;
        v.skuGenerated = true;
      }
      const generatedForReport = draft.variants.filter((v) => v.skuGenerated).map((v) => v.sku);
      const categoryId = draft.categoriesToCreate
        ? await ensureCategoryPath(draft.categoriesToCreate, actor)
        : draft.categoryId;
      const sizeChartId = draft.sizeChartId;
      if (draft.action === "create") {
        const input = draftToSaveInput(draft, { categoryId, sizeChartId, locationIds, defaultLocationId });
        const created = await createProduct(input, actor, { allowActiveWithoutImages: true });
        report.created.push({ handle: draft.handle, title: draft.title, productId: created.id, generatedSkus: generatedForReport });
        // The variant IDs only exist after creation — record them, or the
        // rollback order check (OrderLine by variantId) can never fire and
        // a delete fails later on the FK constraint instead of blocking.
        const createdVariants = await prisma.variant.findMany({ where: { productId: created.id }, select: { id: true } });
        rollback.push({ action: "created", productId: created.id, handle: draft.handle, title: draft.title, version: 1, variantIds: createdVariants.map((v) => v.id) });
        if (draft.imageUrls.length > 0) {
          await enqueueImageJob(jobId, created.id, draft.handle, draft.imageUrls, draft.imageAlts, actor.id);
        }
      } else {
        const existing = await getProductForEdit(draft.existingProductId as string);
        if (!existing) {
          report.failed.push({ handle: draft.handle, title: draft.title, reason: "The existing product was deleted before the commit." });
          continue;
        }
        const before = productToSaveInput(existing);
        const input = draftToSaveInput(draft, { categoryId, sizeChartId, locationIds, defaultLocationId, mergeWith: existing });
        const updated = await updateProduct(existing.id, input, actor, existing.version, { allowActiveWithoutImages: true });
        report.updated.push({ handle: draft.handle, title: draft.title, productId: updated.id, generatedSkus: generatedForReport });
        // Union of before + after variant IDs: an update can add variants,
        // and an order for a newly added variant must block the rollback
        // just as an order for a pre-existing one does.
        const afterVariants = await prisma.variant.findMany({ where: { productId: updated.id }, select: { id: true } });
        const allVariantIds = [...new Set([...before.variantIds, ...afterVariants.map((v) => v.id)])];
        rollback.push({ action: "updated", productId: updated.id, handle: draft.handle, title: draft.title, version: updated.version, variantIds: allVariantIds, before: { input: before.input, version: before.version, variantIds: before.variantIds } });
        if (draft.imageUrls.length > 0) {
          await enqueueImageJob(jobId, updated.id, draft.handle, draft.imageUrls, draft.imageAlts, actor.id);
        }
      }
    } catch (e) {
      report.failed.push({
        handle: draft.handle,
        title: draft.title,
        reason: e instanceof Error ? e.message : "Commit failed.",
      });
    }
  }

  const completedAt = new Date();
  report.completedAt = completedAt.toISOString();
  report.durationMs = completedAt.getTime() - startedAt.getTime();
  await prisma.importJob.update({
    where: { id: jobId },
    data: {
      status: "completed",
      completedAt,
      processedRows: products.length,
      progressPct: 100,
      report: report as unknown as Prisma.InputJsonValue,
      rollbackData: { entries: rollback } as unknown as Prisma.InputJsonValue,
    },
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.commit",
      entity: "ImportJob",
      entityId: jobId,
      before: Prisma.JsonNull,
      after: { created: report.created.length, updated: report.updated.length, skipped: report.skipped.length, failed: report.failed.length, validOnly } as unknown as Prisma.InputJsonValue,
    },
  });
}

async function enqueueImageJob(
  parentJobId: string,
  productId: string,
  productHandle: string,
  imageUrls: string[],
  imageAlts: string[],
  createdById: string,
): Promise<void> {
  await prisma.importJob.create({
    data: {
      kind: "bulk-upload-images",
      parentId: parentJobId,
      fileName: `Images for ${productHandle}`,
      fileKey: "",
      fileSizeBytes: 0,
      fileHash: "",
      mimeType: "",
      status: "uploaded",
      onExisting: "update",
      createCategories: false,
      totalRows: imageUrls.length,
      productId,
      productHandle,
      createdById,
      expiresAt: new Date(Date.now() + JOB_TTL_MS),
      parsedData: { imageUrls, imageAlts } as unknown as Prisma.InputJsonValue,
    },
  });
}

/**
 * Ask the admin to commit. Validates the preconditions (preview exists,
 * no blocking errors unless validOnly) and hands the job to the worker.
 */
export async function requestCommit(jobId: string, actor: Actor, validOnly: boolean): Promise<void> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== "bulk-upload") throw new CatalogueValidationError(["Import job not found"]);
  if (job.status !== "awaiting_review") throw new CatalogueValidationError(["This job is not waiting for review."]);
  const errors = (job.errors ?? []) as unknown as BatchRowError[];
  if (errors.length > 0 && !validOnly) {
    throw new CatalogueValidationError([
      `${errors.length} row error${errors.length > 1 ? "s" : ""} must be fixed or tick "Import valid rows only" before committing.`,
    ]);
  }
  await prisma.importJob.update({
    where: { id: jobId },
    data: { status: "committing", commitValidOnly: validOnly, claimedAt: null, processedRows: 0, progressPct: 0, currentRow: 0 },
  });
  void runPendingImportJobs();
}

/* ------------------------------------------------------------------ */
/* Image jobs                                                          */
/* ------------------------------------------------------------------ */

const IMAGE_FETCH_TIMEOUT_MS = 15_000;
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Download one product's images (a child job of the import). A failed
 * URL never fails the product: it is recorded in the report and the
 * product is flagged "image missing".
 */
export async function runImageJob(jobId: string): Promise<void> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== "bulk-upload-images" || job.status !== "uploaded") return;
  if (!(await claimJob(jobId, "uploaded"))) return;
  const actor = await actorForJob(job.createdById);
  const startedAt = new Date();
  await prisma.importJob.update({ where: { id: jobId }, data: { status: "committing", startedAt } });
  const parsed = (job.parsedData ?? {}) as { imageUrls?: string[]; imageAlts?: string[] };
  const imageUrls = parsed.imageUrls ?? [];
  const imageAlts = parsed.imageAlts ?? [];
  const results: Array<{ handle: string; url: string; ok: boolean; error?: string }> = [];
  const store = storage();
  let attached = 0;
  let processed = 0;
  for (const [i, url] of imageUrls.entries()) {
    processed++;
    await prisma.importJob.update({
      where: { id: jobId },
      data: { processedRows: processed, progressPct: Math.round((processed / Math.max(1, imageUrls.length)) * 100), currentRow: i + 1 },
    });
    const handle = job.productHandle ?? "";
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
      const contentLength = Number(res.headers.get("content-length") ?? "0");
      if (contentLength > IMAGE_MAX_BYTES) throw new Error("Image is larger than 10 MB");
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length > IMAGE_MAX_BYTES) throw new Error("Image is larger than 10 MB");
      const existingCount = await prisma.image.count({ where: { productId: job.productId as string } });
      const processedImage = await processImage(
        { buffer, filename: url.split("/").pop() ?? "image.jpg", existingCount, prefix: `products/${job.productId}`, canonicalWebp: true },
        store,
      );
      await attachImageToProduct(
        job.productId as string,
        {
          url: processedImage.url,
          altText: imageAlts[i] ?? "",
          width: processedImage.width,
          height: processedImage.height,
          fileSize: processedImage.bytes,
          sortOrder: existingCount,
        },
        actor,
      );
      attached++;
      results.push({ handle, url, ok: true });
    } catch (e) {
      results.push({ handle, url, ok: false, error: e instanceof Error ? e.message : "Download failed" });
    }
  }
  const completedAt = new Date();
  const imageCount = await prisma.image.count({ where: { productId: job.productId as string } });
  if (imageCount === 0) {
    // No image at all: flip an Active product back to draft and flag it.
    await setProductImageMissing(job.productId as string, true, actor, { draftWhenMissing: true });
  } else if (results.some((r) => !r.ok)) {
    await setProductImageMissing(job.productId as string, true, actor);
  } else {
    await setProductImageMissing(job.productId as string, false, actor);
  }
  await prisma.importJob.update({
    where: { id: jobId },
    data: {
      status: "completed",
      completedAt,
      processedRows: imageUrls.length,
      progressPct: 100,
      report: {
        startedAt: startedAt.toISOString(),
        completedAt: completedAt.toISOString(),
        durationMs: completedAt.getTime() - startedAt.getTime(),
        attached,
        failed: results.filter((r) => !r.ok).length,
        results,
      } as unknown as Prisma.InputJsonValue,
    },
  });
  // Append the image results to the parent job's report.
  if (job.parentId) {
    const parent = await prisma.importJob.findUnique({ where: { id: job.parentId }, select: { report: true } });
    if (parent?.report) {
      const parentReport = parent.report as unknown as ImportJobReport;
      parentReport.images = [...(parentReport.images ?? []), ...results];
      await prisma.importJob.update({ where: { id: job.parentId }, data: { report: parentReport as unknown as Prisma.InputJsonValue } });
    }
  }
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.images",
      entity: "ImportJob",
      entityId: jobId,
      before: Prisma.JsonNull,
      after: { productHandle: job.productHandle, attached, failed: results.filter((r) => !r.ok).length } as unknown as Prisma.InputJsonValue,
    },
  });
}

/* ------------------------------------------------------------------ */
/* Rollback                                                            */
/* ------------------------------------------------------------------ */

/**
 * Roll a completed batch back within 24 hours — but only if no orders
 * have been placed for its variants (spec §6.2). Created products are
 * deleted; updated products are restored from their before-snapshot.
 * A product whose version changed since the commit is left alone and
 * reported, never force-overwritten.
 */
export async function rollbackImportJob(jobId: string, actor: Actor): Promise<{ rolledBack: number; skipped: Array<{ handle: string; reason: string }> }> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== "bulk-upload") throw new CatalogueValidationError(["Import job not found"]);
  if (job.status !== "completed") throw new CatalogueValidationError(["Only a completed batch can be rolled back."]);
  if (job.rolledBackAt) throw new CatalogueValidationError(["This batch was already rolled back."]);
  const completedAt = job.completedAt ?? job.createdAt;
  if (Date.now() - completedAt.getTime() > ROLLBACK_WINDOW_MS) {
    throw new CatalogueValidationError(["Batches can only be rolled back within 24 hours of completion."]);
  }
  const rollback = (job.rollbackData ?? {}) as { entries?: RollbackEntry[] };
  const entries = rollback.entries ?? [];
  const variantIds = entries.flatMap((e) => e.variantIds);
  if (variantIds.length > 0) {
    const ordered = await prisma.orderLine.findFirst({ where: { variantId: { in: variantIds } }, select: { id: true } });
    if (ordered) {
      throw new CatalogueValidationError(["An order has been placed for a variant in this batch, so it can no longer be rolled back."]);
    }
  }
  let rolledBack = 0;
  const skipped: Array<{ handle: string; reason: string }> = [];
  for (const entry of [...entries].reverse()) {
    const current = await prisma.product.findUnique({ where: { id: entry.productId }, select: { id: true, version: true, isDeleted: true } });
    if (!current || current.isDeleted) {
      skipped.push({ handle: entry.handle, reason: "The product was deleted after the import." });
      continue;
    }
    if (current.version !== entry.version) {
      skipped.push({ handle: entry.handle, reason: "The product changed after the import, so it was left as-is." });
      continue;
    }
    try {
      if (entry.action === "created") {
        await prisma.product.delete({ where: { id: entry.productId } });
      } else if (entry.before) {
        await updateProduct(entry.productId, entry.before.input, actor, current.version, { allowActiveWithoutImages: true });
      }
      rolledBack++;
    } catch (e) {
      skipped.push({ handle: entry.handle, reason: e instanceof Error ? e.message : "Rollback failed." });
    }
  }
  await prisma.importJob.update({
    where: { id: jobId },
    data: { status: "rolled_back", rolledBackAt: new Date() },
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.rollback",
      entity: "ImportJob",
      entityId: jobId,
      before: { status: "completed" },
      after: { status: "rolled_back", rolledBack, skipped: skipped.length } as unknown as Prisma.InputJsonValue,
    },
  });
  return { rolledBack, skipped };
}

/* ------------------------------------------------------------------ */
/* Worker                                                              */
/* ------------------------------------------------------------------ */

async function actorForJob(userId: string): Promise<Actor> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, role: true } });
  if (!user) return { id: userId, email: "", role: "Owner" };
  return { id: user.id, email: user.email ?? "", role: user.role };
}

let workerPromise: Promise<void> | null = null;

/**
 * In-process worker: runs pending parse / commit / image jobs one at a
 * time, oldest first. Kicked with Next.js `after()` from the upload /
 * commit / retry actions (and from the /api/admin/jobs/run route), so
 * the admin's request returns immediately while the job runs in the
 * background with progress on its row. Concurrent kicks share the one
 * running pass instead of starting a second worker.
 */
export function runPendingImportJobs(): Promise<void> {
  if (workerPromise) return workerPromise;
  workerPromise = (async () => {
    const staleBefore = new Date(Date.now() - CLAIM_STALE_MS);
    for (;;) {
      const next = await prisma.importJob.findFirst({
        where: {
          OR: [
            { kind: "bulk-upload", status: "uploaded" },
            { kind: "bulk-upload", status: "committing" },
            { kind: "bulk-upload-images", status: "uploaded" },
            { kind: "bulk-images", status: "uploaded" },
            { kind: "bulk-images", status: "committing" },
          ],
          AND: [{ OR: [{ claimedAt: null }, { claimedAt: { lt: staleBefore } }] }],
        },
        orderBy: { createdAt: "asc" },
      });
      if (!next) break;
      try {
        if (next.kind === "bulk-upload" && next.status === "uploaded") await runParseJob(next.id);
        else if (next.kind === "bulk-upload" && next.status === "committing") await runCommitJob(next.id);
        else if (next.kind === "bulk-upload-images") await runImageJob(next.id);
        else if (next.kind === "bulk-images") await runImageBatchJob(next.id);
      } catch (e) {
        // Never let one job kill the worker: mark it failed and continue.
        await prisma.importJob.update({
          where: { id: next.id },
          data: {
            status: "failed",
            completedAt: new Date(),
            claimedAt: null,
            errors: [{ row: 0, column: "", value: "", rule: e instanceof Error ? e.message : "Job failed.", fix: "Use the Retry button to run the job again." }],
          },
        }).catch(() => undefined);
      }
    }
  })().finally(() => {
    workerPromise = null;
  });
  return workerPromise;
}

/* ------------------------------------------------------------------ */
/* Batch image upload                                                  */
/* ------------------------------------------------------------------ */

export const IMAGE_BATCH_MAX_FILES = 50;
const IMAGE_BATCH_MAX_BYTES = 10 * 1024 * 1024;

export interface ImageBatchFile {
  key: string;
  name: string;
  stem: string;
  sizeBytes: number;
  /** Rejection reason at upload time (non-image / oversize). */
  rejected?: string;
}

export interface ImageBatchPreview {
  files: Array<ImageMatch & { rejected?: string }>;
  counts: { total: number; matchedVariant: number; matchedProduct: number; unmatched: number; rejected: number };
}

/**
 * Upload a batch of images. Each file is validated on the spot
 * (magic-byte detection, corrupt files rejected with a clear message,
 * 10 MB limit) — rejected files are recorded and the rest continue.
 * Valid files are stored raw; matching and WebP conversion happen in
 * the worker, so the admin gets a match preview before confirming.
 */
export async function createImageBatchJob(input: {
  files: Array<{ buffer: Buffer; fileName: string; mimeType: string }>;
  actor: Actor;
}): Promise<ImportJobView> {
  if (input.files.length === 0) throw new CatalogueValidationError(["Upload at least one image."]);
  if (input.files.length > IMAGE_BATCH_MAX_FILES) {
    throw new CatalogueValidationError([
      `At most ${IMAGE_BATCH_MAX_FILES} images per batch. Split the upload into smaller batches.`,
    ]);
  }
  const job = await prisma.importJob.create({
    data: {
      kind: "bulk-images",
      fileName: `Batch image upload (${input.files.length} file${input.files.length > 1 ? "s" : ""})`,
      fileKey: "",
      fileSizeBytes: input.files.reduce((n, f) => n + f.buffer.length, 0),
      fileHash: crypto.createHash("sha256").update(input.files.map((f) => f.fileName).join("|")).digest("hex"),
      mimeType: "",
      status: "uploaded",
      onExisting: "update",
      createCategories: false,
      totalRows: input.files.length,
      createdById: input.actor.id,
      expiresAt: new Date(Date.now() + JOB_TTL_MS),
    },
  });
  const store = storage();
  const storedFiles: ImageBatchFile[] = [];
  for (const [i, file] of input.files.entries()) {
    const safeName = file.fileName.replace(/[^A-Za-z0-9/_.\\-]/g, "_");
    if (file.buffer.length > IMAGE_BATCH_MAX_BYTES) {
      storedFiles.push({ key: "", name: file.fileName, stem: imageFileStem(file.fileName), sizeBytes: file.buffer.length, rejected: "File is larger than 10 MB." });
      continue;
    }
    const inspected = inspectImageFile({ buffer: file.buffer, bytes: file.buffer.length, existingCount: 0 });
    if ("error" in inspected) {
      storedFiles.push({ key: "", name: file.fileName, stem: imageFileStem(file.fileName), sizeBytes: file.buffer.length, rejected: inspected.error });
      continue;
    }
    const key = `imports/${job.id}/raw/${i}-${safeName}`;
    await store.put(key, file.buffer, file.mimeType || "application/octet-stream");
    storedFiles.push({ key, name: file.fileName, stem: imageFileStem(file.fileName), sizeBytes: file.buffer.length });
  }
  const updated = await prisma.importJob.update({
    where: { id: job.id },
    data: { parsedData: { files: storedFiles } as unknown as Prisma.InputJsonValue },
  });
  await prisma.auditLog.create({
    data: { userId: input.actor.id, action: "import.run", entity: "ImportJob", entityId: job.id, before: Prisma.JsonNull, after: { kind: "bulk-images", files: input.files.length } },
  });
  void runPendingImportJobs();
  return jobToView(updated);
}

/** Match the uploaded files against SKUs/handles (worker, uploaded → awaiting_review). */
export async function runImageBatchMatch(jobId: string): Promise<void> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== "bulk-images" || job.status !== "uploaded") return;
  if (!(await claimJob(jobId, "uploaded"))) return;
  await prisma.importJob.update({ where: { id: jobId }, data: { status: "parsing", startedAt: new Date() } });
  const parsed = (job.parsedData ?? {}) as { files?: ImageBatchFile[] };
  const files = parsed.files ?? [];
  const [variants, products] = await Promise.all([
    prisma.variant.findMany({ select: { id: true, sku: true, productId: true, product: { select: { title: true } } } }),
    prisma.product.findMany({ where: { isDeleted: false }, select: { id: true, handle: true, title: true } }),
  ]);
  const skuMap = new Map(variants.map((v) => [v.sku.toLowerCase(), { variantId: v.id, productId: v.productId, productTitle: v.product.title, sku: v.sku }]));
  const handleMap = new Map(products.map((p) => [p.handle.toLowerCase(), { productId: p.id, title: p.title, handle: p.handle }]));
  const validNames = files.filter((f) => !f.rejected).map((f) => f.name);
  const matches = matchBatchImageFiles(validNames, skuMap, handleMap);
  const byName = new Map(matches.map((m) => [m.fileName, m]));
  const previewFiles: Array<ImageMatch & { rejected?: string }> = files.map((f) => {
    if (f.rejected) return { fileName: f.name, stem: f.stem, match: null, reason: f.rejected, rejected: f.rejected };
    const m = byName.get(f.name);
    return m ?? { fileName: f.name, stem: f.stem, match: null, reason: "No match." };
  });
  const preview: ImageBatchPreview = {
    files: previewFiles,
    counts: {
      total: files.length,
      matchedVariant: previewFiles.filter((f) => f.match?.type === "variant").length,
      matchedProduct: previewFiles.filter((f) => f.match?.type === "product").length,
      unmatched: previewFiles.filter((f) => !f.match && !f.rejected).length,
      rejected: previewFiles.filter((f) => f.rejected).length,
    },
  };
  await prisma.importJob.update({
    where: { id: jobId },
    data: {
      status: "awaiting_review",
      processedRows: files.length,
      progressPct: 100,
      preview: preview as unknown as Prisma.InputJsonValue,
      parsedData: { files, matches } as unknown as Prisma.InputJsonValue,
    },
  });
}

/** Ask the admin to confirm the attachments (worker does the work). */
export async function requestImageBatchCommit(jobId: string, actor: Actor): Promise<void> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== "bulk-images") throw new CatalogueValidationError(["Image batch not found"]);
  if (job.status !== "awaiting_review") throw new CatalogueValidationError(["This batch is not waiting for review."]);
  await prisma.importJob.update({ where: { id: jobId }, data: { status: "committing", claimedAt: null, processedRows: 0, progressPct: 0, currentRow: 0 } });
  await prisma.auditLog.create({
    data: { userId: actor.id, action: "import.commit", entity: "ImportJob", entityId: jobId, before: { status: "awaiting_review" }, after: { status: "committing", kind: "bulk-images" } },
  });
  void runPendingImportJobs();
}

/**
 * Attach the matched images (worker, committing → completed). Each file
 * is converted to WebP and stored as the canonical file; attachments
 * are per product in upload order, capped at 20 images per product —
 * extras are reported, never silently dropped. A failed conversion is
 * recorded per file and does not stop the batch.
 */
export async function runImageBatchCommit(jobId: string): Promise<void> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== "bulk-images" || job.status !== "committing") return;
  if (!(await claimJob(jobId, "committing"))) return;
  const actor = await actorForJob(job.createdById);
  const startedAt = job.startedAt ?? job.createdAt;
  const parsed = (job.parsedData ?? {}) as { files?: ImageBatchFile[]; matches?: ImageMatch[] };
  const files = parsed.files ?? [];
  const matches = parsed.matches ?? [];
  const byName = new Map(matches.map((m) => [m.fileName, m]));
  const store = storage();
  const results: Array<{ name: string; stem: string; match: ImageMatch["match"]; ok: boolean; error?: string; imageUrl?: string; productId?: string; productHandle?: string }> = [];
  const attachedPerProduct = new Map<string, number>();
  const failedPerProduct = new Map<string, boolean>();
  let processed = 0;
  for (const file of files) {
    processed++;
    await prisma.importJob.update({
      where: { id: jobId },
      data: { processedRows: processed, progressPct: Math.round((processed / Math.max(1, files.length)) * 100), currentRow: processed },
    });
    const match = byName.get(file.name);
    if (file.rejected) {
      results.push({ name: file.name, stem: file.stem, match: null, ok: false, error: file.rejected });
      continue;
    }
    if (!match?.match) {
      results.push({ name: file.name, stem: file.stem, match: null, ok: false, error: match?.reason ?? "No variant SKU or product handle matches this file name." });
      continue;
    }
    const target = match.match;
    const productId = target.productId;
    const existingCount = await prisma.image.count({ where: { productId } });
    const alreadyAttached = attachedPerProduct.get(productId) ?? 0;
    if (existingCount + alreadyAttached >= 20) {
      failedPerProduct.set(productId, true);
      results.push({ name: file.name, stem: file.stem, match: target, ok: false, error: `Product "${target.productTitle}" already has 20 images — the limit is 20 per product.`, productId, productHandle: target.type === "product" ? target.handle : undefined });
      continue;
    }
    try {
      const buffer = await store.get(file.key);
      const processedImage = await processImage(
        { buffer, filename: file.name, existingCount: existingCount + alreadyAttached, prefix: `products/${productId}`, canonicalWebp: true },
        store,
      );
      await attachImageToProduct(
        productId,
        {
          url: processedImage.url,
          altText: target.productTitle,
          width: processedImage.width,
          height: processedImage.height,
          fileSize: processedImage.bytes,
          sortOrder: existingCount + alreadyAttached,
          variantIds: target.type === "variant" && target.variantId ? [target.variantId] : [],
        },
        actor,
      );
      attachedPerProduct.set(productId, alreadyAttached + 1);
      results.push({ name: file.name, stem: file.stem, match: target, ok: true, imageUrl: processedImage.url, productId });
    } catch (e) {
      failedPerProduct.set(productId, true);
      results.push({ name: file.name, stem: file.stem, match: target, ok: false, error: e instanceof Error ? e.message : "WebP conversion failed.", productId });
    }
  }
  // Flag products that lost images, clear the flag where all succeeded.
  const affected = new Set(results.filter((r) => r.productId).map((r) => r.productId as string));
  for (const productId of affected) {
    await setProductImageMissing(productId, failedPerProduct.get(productId) ?? false, actor);
  }
  const completedAt = new Date();
  const attached = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  await prisma.importJob.update({
    where: { id: jobId },
    data: {
      status: "completed",
      completedAt,
      processedRows: files.length,
      progressPct: 100,
      report: {
        startedAt: startedAt.toISOString(),
        completedAt: completedAt.toISOString(),
        durationMs: completedAt.getTime() - startedAt.getTime(),
        totalFiles: files.length,
        attached,
        failed,
        unmatched: results.filter((r) => !r.match && !r.error?.startsWith("File is larger") && !r.error?.includes("not a valid image")).length,
        results,
      } as unknown as Prisma.InputJsonValue,
    },
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.commit",
      entity: "ImportJob",
      entityId: jobId,
      before: { status: "committing" },
      after: { status: "completed", attached, failed, kind: "bulk-images" } as unknown as Prisma.InputJsonValue,
    },
  });
}

/** Dispatch for bulk-image jobs: uploaded → match, committing → attach. */
export async function runImageBatchJob(jobId: string): Promise<void> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId }, select: { status: true, kind: true } });
  if (!job || job.kind !== "bulk-images") return;
  if (job.status === "uploaded") await runImageBatchMatch(jobId);
  else if (job.status === "committing") await runImageBatchCommit(jobId);
}
