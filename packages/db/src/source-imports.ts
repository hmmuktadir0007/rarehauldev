/**
 * Source imports — spec §8 (Phase 7). The ONLY place that writes
 * source-import data to Postgres. Every function:
 *  - validates with core validators (never trusts the caller),
 *  - checks RBAC at the call site (server actions / route handlers),
 *    not here,
 *  - creates imported products as Drafts in a review queue (never
 *    auto-publishes; publishing requires the rights tick),
 *  - writes audit entries (`import.source.*`) with before/after values.
 *
 * A failed item never stops the batch (§8.6): each item ends as
 * imported | skipped | blocked | failed | needs_review | published,
 * with a reason. A live product's price NEVER changes without explicit
 * admin approval (resolveDuplicate), unless the product has
 * autoSyncPrices enabled — then a re-import applies price changes
 * automatically and records it in the report.
 *
 * Background processing follows the Phase 5 pattern: Postgres rows
 * (`import_jobs`, kind "source-import") with an in-process worker
 * (`runPendingSourceImportJobs`), claimed atomically (5-minute stale
 * window) so two kicks can never process the same job twice. A job
 * running longer than 30 minutes stops after the current item, saves
 * its progress and is marked "paused" (resumable via
 * resumeSourceImportJob).
 *
 * Test injection: processSourceImportJob accepts an optional adapter
 * override (`opts.adapter`) — tests pass a stub adapter instead of a
 * real one. The registry can also be extended at runtime with
 * registerAdapter (see @ecommerce/importers).
 */
import crypto from "node:crypto";
import { prisma } from "../prisma/client";
import { Prisma } from "@prisma/client";
import { priceImportedVariant, UnknownCurrencyError } from "@ecommerce/core/source-pricing";
import { sanitizeRichText } from "@ecommerce/core/sanitize";
import { handleize } from "@ecommerce/core/slug";
import { variantKey } from "@ecommerce/core/variants";
import { encryptSecret, decryptSecret, maskSecret } from "@ecommerce/core/secrets";
import {
  adapterIds,
  applyAttributeMappings,
  createAdapter,
  noTranslationProvider,
  ImportError,
  type AttributeMappingRow,
  type RawProduct,
  type SourceAdapter,
  type TranslationProvider,
} from "@ecommerce/importers";
import {
  attachImageToProduct,
  createProduct,
  getProductForEdit,
  publishProduct,
  setProductImageMissing,
  updateProduct,
  CatalogueValidationError,
  type Actor,
  type ProductSaveInput,
  type VariantRowInput,
} from "./catalogue";
import { productToSaveInput } from "./batch";
import { processImage } from "./image-processing";
import { storageFromEnv, type ImageStorage } from "./storage";
import { getImportSettings, getStoreDetails, type ImportSettings } from "./settings";

export type { Actor };

type Tx = Prisma.TransactionClient;

export const SOURCE_IMPORT_KIND = "source-import";
/** A job running longer than this stops after the current item (§8.6). */
export const SOURCE_IMPORT_MAX_RUN_MS = 30 * 60 * 1000;
/** Retry only failed items, at most this many times (§8.6). */
export const SOURCE_IMPORT_RETRY_LIMIT = 3;
/** First retry delay; doubles on each retry (60s, 120s, 240s). */
export const SOURCE_IMPORT_RETRY_BASE_DELAY_MS = 60 * 1000;
const JOB_TTL_MS = 90 * 24 * 60 * 60 * 1000; // jobs + reports kept 90 days
const CLAIM_STALE_MS = 5 * 60 * 1000;
const IMAGE_FETCH_TIMEOUT_MS = 15_000;
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const MAX_IMAGES_PER_PRODUCT = 20;
/** Source data never carries a weight; catalogue requires one. */
const DEFAULT_WEIGHT_GRAMS = 100;

export type SourceImportItemStatus =
  | "pending"
  | "fetching"
  | "imported"
  | "skipped"
  | "blocked"
  | "failed"
  | "needs_review"
  | "published";

export type OnDuplicate = "prices" | "everything" | "skip";

export interface DiffEntry {
  field: string;
  old: unknown;
  new: unknown;
}

export interface SourceImportDraftVariant {
  sku: string;
  optionValues: Record<string, string>;
  /** Final store price in BDT paisa (after conversion + markup + rounding). */
  pricePaisa: number;
  sourcePriceMinor: number | null;
  sourceCurrency: string;
  rate: number | null;
  rateDate: string | null;
  convertedPaisa: number | null;
  markupPct: number;
  fixedFeePaisa: number;
  /** Same as pricePaisa — kept explicit for the review screen. */
  finalPaisa: number;
  /** Always true: shipping/customs are NOT in the price unless entered manually. */
  shippingWarning: true;
  stock: number;
  weightGrams: number;
  /** True when the weight is the 100 g default (the source gave none). */
  weightDefaulted: boolean;
}

export interface SourceImportDraft {
  title: string;
  description: string;
  images: Array<{ url: string; altText: string }>;
  variants: SourceImportDraftVariant[];
  sizeChartId: string | null;
  /** Source option values with no store mapping — flagged, never guessed. */
  unmapped: Array<{ attribute: string; value: string }>;
  machineTranslated: boolean;
  translationProvider: string | null;
  sourceUrl?: string;
  sourceSku?: string;
  adapterId: string;
  /** The job-level duplicate choice, recorded when a duplicate exists. */
  onDuplicate?: OnDuplicate;
}

export interface SourceImportItemView {
  id: string;
  jobId: string | null;
  adapterId: string;
  ref: string;
  status: SourceImportItemStatus;
  reason: string | null;
  retryCount: number;
  nextRetryAt: string | null;
  priceAlert: boolean;
  rightsConfirmed: boolean;
  /** The review-queue draft (null until the item has been fetched). */
  draft: SourceImportDraft | null;
  /** Field-level diff against the live product, when a duplicate exists. */
  diff: DiffEntry[] | null;
  onDuplicate: OnDuplicate | null;
  product: { id: string; handle: string; status: string } | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
}

export interface SourceImportJobView {
  id: string;
  kind: string;
  adapterId: string;
  onDuplicate: OnDuplicate;
  status: string;
  totalRows: number;
  processedRows: number;
  progressPct: number;
  currentRow: number;
  report: Record<string, unknown> | null;
  errorReportKey: string | null;
  createdById: string;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface SourceImportJobReport {
  jobId: string;
  adapterId: string;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  totals: { total: number; imported: number; skipped: number; blocked: number; failed: number; needs_review: number; published: number; pending: number };
  countsByStatus: Record<string, number>;
  items: Array<{ id: string; ref: string; status: string; reason: string | null }>;
  errorReportKey: string | null;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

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

async function actorForJob(userId: string): Promise<Actor> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, role: true } });
  if (!user) return { id: userId, email: "", role: "Owner" };
  return { id: user.id, email: user.email ?? "", role: user.role };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseDraft(value: unknown): SourceImportDraft | null {
  const r = asRecord(value);
  if (!r || typeof r.title !== "string" || !Array.isArray(r.variants)) return null;
  return value as SourceImportDraft;
}

function parseDiff(value: unknown): DiffEntry[] | null {
  return Array.isArray(value) ? (value as DiffEntry[]) : null;
}

function itemToView(item: {
  id: string;
  jobId: string | null;
  adapterId: string;
  ref: string;
  status: string;
  reason: string | null;
  retryCount: number;
  nextRetryAt: Date | null;
  priceAlert: boolean;
  rightsConfirmed: boolean;
  mappedData: unknown;
  diff: unknown;
  productId: string | null;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
  product?: { id: string; handle: string; status: string } | null;
}): SourceImportItemView {
  const draft = parseDraft(item.mappedData);
  return {
    id: item.id,
    jobId: item.jobId,
    adapterId: item.adapterId,
    ref: item.ref,
    status: item.status as SourceImportItemStatus,
    reason: item.reason,
    retryCount: item.retryCount,
    nextRetryAt: item.nextRetryAt?.toISOString() ?? null,
    priceAlert: item.priceAlert,
    rightsConfirmed: item.rightsConfirmed,
    draft,
    diff: parseDiff(item.diff),
    onDuplicate: draft?.onDuplicate ?? null,
    product: item.product
      ? { id: item.product.id, handle: item.product.handle, status: item.product.status }
      : null,
    createdById: item.createdById,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

function jobToView(job: {
  id: string;
  kind: string;
  status: string;
  totalRows: number;
  processedRows: number;
  progressPct: number;
  currentRow: number;
  preview: unknown;
  report: unknown;
  errorReportKey: string | null;
  createdById: string;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
}): SourceImportJobView {
  const preview = asRecord(job.preview) ?? {};
  return {
    id: job.id,
    kind: job.kind,
    adapterId: typeof preview.adapterId === "string" ? preview.adapterId : "",
    onDuplicate: (preview.onDuplicate as OnDuplicate) ?? "skip",
    status: job.status,
    totalRows: job.totalRows,
    processedRows: job.processedRows,
    progressPct: job.progressPct,
    currentRow: job.currentRow,
    report: (job.report ?? null) as Record<string, unknown> | null,
    errorReportKey: job.errorReportKey,
    createdById: job.createdById,
    startedAt: job.startedAt?.toISOString() ?? null,
    completedAt: job.completedAt?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
  };
}

async function loadItemWithProduct(id: string) {
  return prisma.sourceImportItem.findUnique({
    where: { id },
    include: { product: { select: { id: true, handle: true, status: true } } },
  });
}

async function loadMappings(adapterId: string): Promise<AttributeMappingRow[]> {
  const rows = await prisma.attributeMapping.findMany({
    where: { adapterId: { in: [adapterId, "global"] } },
    orderBy: [{ sourceAttribute: "asc" }, { sourceValue: "asc" }],
  });
  return rows.map((r) => ({
    adapterId: r.adapterId,
    sourceAttribute: r.sourceAttribute,
    sourceValue: r.sourceValue,
    storeValue: r.storeValue,
  }));
}

/* ------------------------------------------------------------------ */
/* Create a job                                                        */
/* ------------------------------------------------------------------ */

export async function createSourceImportJob(
  actor: Actor,
  input: { adapterId: string; refs: string[]; onDuplicate?: OnDuplicate },
): Promise<SourceImportJobView> {
  if (!adapterIds().includes(input.adapterId)) {
    throw new CatalogueValidationError([`Unknown import adapter: "${input.adapterId}"`]);
  }
  if (!Array.isArray(input.refs) || input.refs.length === 0) {
    throw new CatalogueValidationError(["Paste at least one product URL or ID."]);
  }
  if (input.refs.length > 100) {
    throw new CatalogueValidationError([
      `Too many references: ${input.refs.length} given, at most 100 per batch. Split the list and import it in parts.`,
    ]);
  }
  const refs = input.refs.map((r) => (typeof r === "string" ? r.trim() : ""));
  const emptyIndex = refs.findIndex((r) => r === "");
  if (emptyIndex >= 0) {
    throw new CatalogueValidationError([`Reference ${emptyIndex + 1} is empty.`]);
  }
  // No length cap on refs: a pasted product (manual-paste) can be long.
  const onDuplicate = input.onDuplicate ?? "skip";
  const fileHash = crypto.createHash("sha256").update(refs.join("\n"), "utf-8").digest("hex");
  const job = await prisma.$transaction(async (tx) => {
    const created = await tx.importJob.create({
      data: {
        kind: SOURCE_IMPORT_KIND,
        fileName: `Source import via ${input.adapterId} (${refs.length} ref${refs.length > 1 ? "s" : ""})`,
        fileKey: "",
        fileSizeBytes: 0,
        fileHash,
        mimeType: "",
        status: "uploaded",
        onExisting: "update",
        createCategories: false,
        totalRows: refs.length,
        createdById: actor.id,
        expiresAt: new Date(Date.now() + JOB_TTL_MS),
        preview: { adapterId: input.adapterId, onDuplicate, totalRefs: refs.length } as unknown as Prisma.InputJsonValue,
      },
    });
    await tx.sourceImportItem.createMany({
      data: refs.map((ref) => ({
        jobId: created.id,
        adapterId: input.adapterId,
        ref,
        status: "pending",
        createdById: actor.id,
      })),
    });
    await writeAudit(tx, actor, "import.source.create", "ImportJob", created.id, null, {
      adapterId: input.adapterId,
      refs: refs.length,
      onDuplicate,
    });
    return created;
  });
  return jobToView(job);
}

export async function getSourceImportJob(id: string): Promise<SourceImportJobView | null> {
  const job = await prisma.importJob.findUnique({ where: { id } });
  if (!job || job.kind !== SOURCE_IMPORT_KIND) return null;
  return jobToView(job);
}

export async function listSourceImportJobs(): Promise<SourceImportJobView[]> {
  const jobs = await prisma.importJob.findMany({
    where: { kind: SOURCE_IMPORT_KIND },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return jobs.map(jobToView);
}

/* ------------------------------------------------------------------ */
/* Pricing + draft building (pure-ish, shared by process + resolve)    */
/* ------------------------------------------------------------------ */

interface PricedVariant {
  sku: string;
  optionValues: Record<string, string>;
  sourcePriceMinor: number | null;
  sourceCurrency: string;
  stock: number | undefined;
  breakdown: ReturnType<typeof priceImportedVariant> | null;
}

/**
 * Price every raw variant with the current import settings. Returns
 * the priced variants plus the first pricing problem encountered
 * (unknown currency, or a missing price) — the caller turns those into
 * a needs_review item instead of failing the batch.
 */
function priceRawVariants(
  raw: RawProduct,
  settings: ImportSettings,
  mappings: AttributeMappingRow[],
  adapterId: string,
): {
  priced: PricedVariant[];
  unmapped: Array<{ attribute: string; value: string }>;
  optionNames: string[];
  priceError: string | null;
  priceMissing: boolean;
} {
  const priced: PricedVariant[] = [];
  const unmapped: Array<{ attribute: string; value: string }> = [];
  const optionNameOrder: string[] = [];
  let priceError: string | null = null;
  let priceMissing = false;
  for (const variant of raw.variants) {
    const { mapped, unmapped: itemUnmapped } = applyAttributeMappings(adapterId, variant.optionValues, mappings);
    unmapped.push(...itemUnmapped);
    for (const name of Object.keys(mapped)) {
      if (!optionNameOrder.includes(name)) optionNameOrder.push(name);
    }
    let breakdown: ReturnType<typeof priceImportedVariant> | null = null;
    if (variant.sourcePrice === null || variant.sourcePrice === undefined) {
      priceMissing = true;
    } else {
      try {
        breakdown = priceImportedVariant({
          sourcePriceMinor: variant.sourcePrice,
          sourceCurrency: variant.sourceCurrency || "BDT",
          rates: settings.exchangeRates,
          markupPct: settings.markupPct,
          fixedFeePaisa: settings.fixedFeePaisa,
          rounding: settings.rounding,
        });
      } catch (e) {
        if (e instanceof UnknownCurrencyError && !priceError) priceError = e.message;
        else if (!priceError) priceError = e instanceof Error ? e.message : "Pricing failed.";
      }
    }
    priced.push({
      sku: variant.sku,
      optionValues: mapped,
      sourcePriceMinor: variant.sourcePrice ?? null,
      sourceCurrency: (variant.sourceCurrency || "BDT").toUpperCase(),
      stock: variant.stock,
      breakdown,
    });
  }
  return { priced, unmapped, optionNames: optionNameOrder, priceError, priceMissing };
}

function buildDraft(
  raw: RawProduct,
  priced: PricedVariant[],
  unmapped: Array<{ attribute: string; value: string }>,
  settings: ImportSettings,
  adapterId: string,
  onDuplicate: OnDuplicate,
): SourceImportDraft {
  return {
    title: raw.title.trim(),
    description: sanitizeRichText(raw.description ?? ""),
    images: raw.images.slice(0, MAX_IMAGES_PER_PRODUCT).map((img) => ({ url: img.url, altText: img.altText || raw.title.trim() })),
    variants: priced.map((v) => ({
      sku: v.sku,
      optionValues: v.optionValues,
      pricePaisa: v.breakdown?.finalPaisa ?? 0,
      sourcePriceMinor: v.sourcePriceMinor,
      sourceCurrency: v.sourceCurrency,
      rate: v.breakdown?.rate ?? null,
      rateDate: v.breakdown?.rateDate ?? null,
      convertedPaisa: v.breakdown?.convertedPaisa ?? null,
      markupPct: settings.markupPct,
      fixedFeePaisa: settings.fixedFeePaisa,
      finalPaisa: v.breakdown?.finalPaisa ?? 0,
      shippingWarning: true as const,
      stock: v.stock ?? 0,
      weightGrams: DEFAULT_WEIGHT_GRAMS,
      weightDefaulted: true,
    })),
    sizeChartId: null,
    unmapped,
    machineTranslated: false,
    translationProvider: null,
    sourceUrl: raw.sourceUrl,
    sourceSku: raw.sourceSku,
    adapterId,
    onDuplicate,
  };
}

/** Field-level diff between a live product and an import draft. */
function computeDiff(
  live: NonNullable<Awaited<ReturnType<typeof getProductForEdit>>>,
  draft: SourceImportDraft,
): DiffEntry[] {
  const diff: DiffEntry[] = [];
  if (live.title !== draft.title) {
    diff.push({ field: "title", old: live.title, new: draft.title });
  }
  const liveDescription = (live.description ?? "").replace(/<[^>]+>/g, "").trim();
  const draftDescription = draft.description.replace(/<[^>]+>/g, "").trim();
  if (liveDescription !== draftDescription) {
    diff.push({
      field: "description",
      old: liveDescription.slice(0, 120),
      new: draftDescription.slice(0, 120),
    });
  }
  const liveBySku = new Map(live.variants.map((v) => [v.sku.toLowerCase(), v]));
  for (const variant of draft.variants) {
    const existing = liveBySku.get(variant.sku.toLowerCase());
    if (!existing) {
      diff.push({ field: `variant:${variant.sku}`, old: null, new: "new variant" });
      continue;
    }
    if (existing.pricePaisa !== variant.finalPaisa) {
      diff.push({ field: `variant:${variant.sku}:price`, old: existing.pricePaisa, new: variant.finalPaisa });
    }
    const liveStock = existing.inventory.reduce((n, l) => n + l.onHand, 0);
    if (liveStock !== variant.stock) {
      diff.push({ field: `variant:${variant.sku}:stock`, old: liveStock, new: variant.stock });
    }
  }
  if (live.images.length !== draft.images.length) {
    diff.push({ field: "images", old: live.images.length, new: draft.images.length });
  }
  return diff;
}

/* ------------------------------------------------------------------ */
/* Images                                                              */
/* ------------------------------------------------------------------ */

async function downloadAndAttachImages(
  productId: string,
  images: Array<{ url: string; altText: string }>,
  actor: Actor,
): Promise<{ attached: number; failures: Array<{ url: string; error: string }> }> {
  const store = storage();
  const failures: Array<{ url: string; error: string }> = [];
  let attached = 0;
  for (const image of images.slice(0, MAX_IMAGES_PER_PRODUCT)) {
    try {
      const res = await fetch(image.url, { signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
      const contentLength = Number(res.headers.get("content-length") ?? "0");
      if (contentLength > IMAGE_MAX_BYTES) throw new Error("Image is larger than 10 MB");
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length > IMAGE_MAX_BYTES) throw new Error("Image is larger than 10 MB");
      const existingCount = await prisma.image.count({ where: { productId } });
      const processed = await processImage(
        { buffer, filename: image.url.split("/").pop() ?? "image.jpg", existingCount, prefix: `products/${productId}`, canonicalWebp: true },
        store,
      );
      await attachImageToProduct(
        productId,
        {
          url: processed.url,
          altText: image.altText || "",
          width: processed.width,
          height: processed.height,
          fileSize: processed.bytes,
          sortOrder: existingCount,
        },
        actor,
      );
      attached++;
    } catch (e) {
      failures.push({ url: image.url, error: e instanceof Error ? e.message : "Download failed" });
    }
  }
  return { attached, failures };
}

/* ------------------------------------------------------------------ */
/* Processing                                                          */
/* ------------------------------------------------------------------ */

async function claimSourceJob(jobId: string, status: string): Promise<boolean> {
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

function statusForImportError(error: ImportError): SourceImportItemStatus {
  return error.kind === "Blocked" ? "blocked" : "failed";
}

interface ProcessContext {
  adapter: SourceAdapter;
  actor: Actor;
  settings: ImportSettings;
  mappings: AttributeMappingRow[];
  onDuplicate: OnDuplicate;
  adapterId: string;
}

/** Find a live, non-deleted product by source URL or source SKU. */
async function findDuplicate(raw: RawProduct) {
  const conditions: Array<Record<string, unknown>> = [];
  if (raw.sourceUrl) conditions.push({ sourceUrl: raw.sourceUrl });
  if (raw.sourceSku) conditions.push({ sourceSku: raw.sourceSku });
  if (conditions.length === 0) return null;
  return prisma.product.findFirst({
    where: { isDeleted: false, OR: conditions as never },
    select: { id: true, handle: true, title: true, autoSyncPrices: true },
  });
}

async function findFreeHandle(title: string): Promise<string> {
  const base = handleize(title) || "imported-product";
  let handle = base;
  for (let i = 2; i <= 100; i++) {
    const taken = await prisma.product.findFirst({
      where: { handle: { equals: handle, mode: "insensitive" } },
      select: { id: true },
    });
    if (!taken) return handle;
    handle = `${base}-${i}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}

async function setItem(
  id: string,
  data: Prisma.SourceImportItemUpdateInput,
): Promise<void> {
  await prisma.sourceImportItem.update({ where: { id }, data });
}

/**
 * Build the draft product for a review-queue draft (status draft — never
 * auto-published). Shared by the import worker and by the review screen:
 * an item that landed in needs_review without a price (e.g. Amazon, whose
 * catalogue API returns no price) has no product until the admin enters
 * one — see updateSourceImportDraft. Throws on catalogue failure; the
 * caller records the failure on the item.
 */
async function createDraftProductFromDraft(
  draft: SourceImportDraft,
  raw: RawProduct,
  adapterId: string,
  actor: Actor,
): Promise<{ productId: string; imageFailures: number }> {
  const optionNames: string[] = [];
  for (const v of draft.variants) {
    for (const name of Object.keys(v.optionValues)) {
      if (!optionNames.includes(name)) optionNames.push(name);
    }
  }
  const optionValues: Record<string, Array<{ value: string; order: number }>> = {};
  for (const name of optionNames) {
    const seen = new Map<string, number>();
    for (const v of draft.variants) {
      const val = v.optionValues[name];
      if (val && !seen.has(val)) seen.set(val, seen.size);
    }
    optionValues[name] = [...seen.entries()].map(([value, order]) => ({ value, order }));
  }
  const variantsInput: VariantRowInput[] = draft.variants.map((v, i) => ({
    variantKey: variantKey(v.optionValues, optionNames),
    optionValues: v.optionValues,
    sku: v.sku,
    pricePaisa: v.finalPaisa,
    compareAtPaisa: null,
    costPaisa: null,
    barcode: null,
    weightGrams: v.weightGrams,
    stock: v.stock,
    status: "active" as const,
    position: i,
  }));
  const handle = await findFreeHandle(draft.title);
  const input: ProductSaveInput = {
    title: draft.title,
    handle,
    description: draft.description,
    status: "draft",
    optionNames,
    optionValues,
    variants: variantsInput,
    images: [],
  };
  const product = await createProduct(input, actor, { allowActiveWithoutImages: true });
  // Source fields + per-variant source prices (catalogue's createProduct
  // does not take them — this service is the only source-import writer).
  await prisma.product.update({
    where: { id: product.id },
    data: {
      sourceUrl: raw.sourceUrl ?? null,
      sourceSku: raw.sourceSku,
      rightsConfirmed: false,
      autoSyncPrices: false,
      importAdapterId: adapterId,
    },
  });
  const createdVariants = await prisma.variant.findMany({
    where: { productId: product.id },
    select: { id: true, sku: true },
  });
  for (const variant of createdVariants) {
    const d = draft.variants.find((v) => v.sku.toLowerCase() === variant.sku.toLowerCase());
    if (!d) continue;
    await prisma.variant.update({
      where: { id: variant.id },
      data: { sourcePriceMinor: d.sourcePriceMinor, sourceCurrency: d.sourceCurrency, sourceSku: d.sku },
    });
  }
  // Images: a failed download flags the product, it never fails the item.
  const { failures } = await downloadAndAttachImages(product.id, draft.images, actor);
  if (draft.images.length > 0) {
    await setProductImageMissing(product.id, failures.length > 0, actor);
  }
  return { productId: product.id, imageFailures: failures.length };
}

/**
 * Process one item: fetch → price → duplicate check → draft product.
 * Failures are recorded on the item; they never throw out of here.
 */
async function processSourceImportItem(
  item: { id: string; ref: string },
  ctx: ProcessContext,
): Promise<void> {
  await setItem(item.id, { status: "fetching" });
  let raw: RawProduct;
  try {
    raw = await ctx.adapter.fetchProduct(item.ref);
  } catch (e) {
    if (e instanceof ImportError) {
      await setItem(item.id, { status: statusForImportError(e), reason: e.message });
    } else {
      await setItem(item.id, { status: "failed", reason: e instanceof Error ? e.message : "Fetch failed." });
    }
    return;
  }

  const title = (raw.title ?? "").trim();
  if (title.length < 3 || title.length > 150) {
    await setItem(item.id, {
      status: "failed",
      reason: "The source returned no usable title (3–150 characters required).",
      rawData: raw as unknown as Prisma.InputJsonValue,
    });
    return;
  }

  const { priced, unmapped, optionNames, priceError, priceMissing } = priceRawVariants(
    raw,
    ctx.settings,
    ctx.mappings,
    ctx.adapterId,
  );
  const draft = buildDraft(raw, priced, unmapped, ctx.settings, ctx.adapterId, ctx.onDuplicate);

  if (priceMissing) {
    await setItem(item.id, {
      status: "needs_review",
      reason: "Price not provided by the source — enter a price on the review screen.",
      rawData: raw as unknown as Prisma.InputJsonValue,
      mappedData: draft as unknown as Prisma.InputJsonValue,
    });
    return;
  }
  if (priceError) {
    await setItem(item.id, {
      status: "needs_review",
      reason: priceError,
      rawData: raw as unknown as Prisma.InputJsonValue,
      mappedData: draft as unknown as Prisma.InputJsonValue,
    });
    return;
  }
  if (optionNames.length > 3) {
    await setItem(item.id, {
      status: "failed",
      reason: `The source has ${optionNames.length} option axes (${optionNames.join(", ")}) — the store supports at most 3.`,
      rawData: raw as unknown as Prisma.InputJsonValue,
      mappedData: draft as unknown as Prisma.InputJsonValue,
    });
    return;
  }
  // Variant keys must be unique inside the draft.
  const seenKeys = new Set<string>();
  for (const v of draft.variants) {
    const key = variantKey(v.optionValues, optionNames);
    if (seenKeys.has(key)) {
      await setItem(item.id, {
        status: "needs_review",
        reason: `Two source variants map to the same combination (${key || "no options"}) — fix the option values on the review screen.`,
        rawData: raw as unknown as Prisma.InputJsonValue,
        mappedData: draft as unknown as Prisma.InputJsonValue,
      });
      return;
    }
    seenKeys.add(key);
  }
  if (draft.variants.some((v) => v.finalPaisa <= 0)) {
    await setItem(item.id, {
      status: "needs_review",
      reason: "Imported price is ৳0 for at least one variant — set a price on the review screen.",
      rawData: raw as unknown as Prisma.InputJsonValue,
      mappedData: draft as unknown as Prisma.InputJsonValue,
    });
    return;
  }

  // Duplicate check by source URL or source SKU (§8.3).
  const duplicate = await findDuplicate(raw);
  if (duplicate) {
    const live = await getProductForEdit(duplicate.id);
    const diff = live ? computeDiff(live, draft) : [];
    if (duplicate.autoSyncPrices && live) {
      // Auto-sync is on: apply prices + stock now, record the alert.
      const { input, version } = productToSaveInput(live);
      const draftBySku = new Map(draft.variants.map((v) => [v.sku.toLowerCase(), v]));
      let priceChanged = false;
      for (const variant of input.variants) {
        const incoming = draftBySku.get(variant.sku.toLowerCase());
        if (!incoming) continue;
        if (variant.pricePaisa !== incoming.finalPaisa) priceChanged = true;
        variant.pricePaisa = incoming.finalPaisa;
        variant.stock = incoming.stock;
      }
      try {
        await updateProduct(duplicate.id, input, ctx.actor, version, { allowActiveWithoutImages: true });
      } catch (e) {
        await setItem(item.id, {
          status: "needs_review",
          reason: `Duplicate of "${duplicate.title}" — auto-sync failed: ${e instanceof Error ? e.message : "update failed"}`,
          rawData: raw as unknown as Prisma.InputJsonValue,
          mappedData: draft as unknown as Prisma.InputJsonValue,
          diff: diff as unknown as Prisma.InputJsonValue,
          product: { connect: { id: duplicate.id } },
        });
        return;
      }
      await setItem(item.id, {
        status: "imported",
        reason: `Duplicate of "${duplicate.title}" — prices and stock auto-synced (auto-sync is on for this product).`,
        rawData: raw as unknown as Prisma.InputJsonValue,
        mappedData: draft as unknown as Prisma.InputJsonValue,
        diff: diff as unknown as Prisma.InputJsonValue,
        product: { connect: { id: duplicate.id } },
        priceAlert: priceChanged,
      });
      return;
    }
    await setItem(item.id, {
      status: "needs_review",
      reason: `Duplicate of "${duplicate.title}" (${duplicate.handle}) — review the changes before choosing what to update.`,
      rawData: raw as unknown as Prisma.InputJsonValue,
      mappedData: draft as unknown as Prisma.InputJsonValue,
      diff: diff as unknown as Prisma.InputJsonValue,
      product: { connect: { id: duplicate.id } },
    });
    return;
  }

  // A variant SKU that belongs to another product blocks the import —
  // the admin must change the SKU on the review screen.
  for (const variant of draft.variants) {
    const collision = await prisma.variant.findFirst({
      where: { sku: { equals: variant.sku, mode: "insensitive" } },
      include: { product: { select: { title: true } } },
    });
    if (collision) {
      await setItem(item.id, {
        status: "needs_review",
        reason: `SKU "${variant.sku}" is already used by product "${collision.product.title}" — change the SKU on the review screen.`,
        rawData: raw as unknown as Prisma.InputJsonValue,
        mappedData: draft as unknown as Prisma.InputJsonValue,
      });
      return;
    }
  }

  // Build the draft product (status draft — never auto-published).
  let productId: string;
  let imageFailures = 0;
  try {
    ({ productId, imageFailures } = await createDraftProductFromDraft(draft, raw, ctx.adapterId, ctx.actor));
  } catch (e) {
    await setItem(item.id, {
      status: "failed",
      reason: e instanceof Error ? e.message : "Could not create the draft product.",
      rawData: raw as unknown as Prisma.InputJsonValue,
      mappedData: draft as unknown as Prisma.InputJsonValue,
    });
    return;
  }

  await setItem(item.id, {
    status: "imported",
    reason: imageFailures > 0 ? `${imageFailures} image(s) failed to download — the product is flagged "image missing".` : null,
    rawData: raw as unknown as Prisma.InputJsonValue,
    mappedData: draft as unknown as Prisma.InputJsonValue,
    product: { connect: { id: productId } },
  });
  await prisma.auditLog.create({
    data: {
      userId: ctx.actor.id,
      action: "import.source.import",
      entity: "SourceImportItem",
      entityId: item.id,
      before: Prisma.JsonNull,
      after: { productId, title: draft.title, adapterId: ctx.adapterId } as unknown as Prisma.InputJsonValue,
    },
  });
}

function buildErrorCsv(items: Array<{ ref: string; status: string; reason: string | null }>): string {
  const escape = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = ["ref,status,reason", ...items.map((i) => [escape(i.ref), escape(i.status), escape(i.reason ?? "")].join(","))];
  return lines.join("\n");
}

export interface ProcessSourceImportJobOptions {
  /** Test/stub adapter override — used for every item in this job. */
  adapter?: SourceAdapter;
  /** Test override for the 30-minute run cap (default 30 min). */
  maxRunMs?: number;
}

/**
 * Process one source-import job: every pending/fetching item in order.
 * Safe to call repeatedly; only the claimer proceeds. A job running
 * longer than `maxRunMs` stops after the current item, saves progress
 * and is marked "paused" (resumable).
 */
export async function processSourceImportJob(
  jobId: string,
  opts: ProcessSourceImportJobOptions = {},
): Promise<void> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== SOURCE_IMPORT_KIND) return;
  if (job.status !== "uploaded" && job.status !== "parsing") return;
  if (!(await claimSourceJob(jobId, job.status))) return;
  const maxRunMs = opts.maxRunMs ?? SOURCE_IMPORT_MAX_RUN_MS;
  const runStartedAt = Date.now();
  const startedAt = job.startedAt ?? new Date();
  await prisma.importJob.update({
    where: { id: jobId },
    data: { status: "parsing", startedAt },
  });
  try {
    const actor = await actorForJob(job.createdById);
    const preview = asRecord(job.preview) ?? {};
    const adapterId = typeof preview.adapterId === "string" ? preview.adapterId : "";
    const onDuplicate = (preview.onDuplicate as OnDuplicate) ?? "skip";
    const settings = await getImportSettings();
    const storeDetails = await getStoreDetails();
    const credentials = await getDecryptedSourceCredential(adapterId);
    const adapter =
      opts.adapter ??
      createAdapter(adapterId, {
        credentials,
        crawlerContact: settings.crawlerContact || storeDetails.email || "",
      });
    if (!adapter) {
      await prisma.importJob.update({
        where: { id: jobId },
        data: { status: "failed", completedAt: new Date() },
      });
      return;
    }
    const mappings = await loadMappings(adapterId);
    const ctx: ProcessContext = { adapter, actor, settings, mappings, onDuplicate, adapterId };
    const items = await prisma.sourceImportItem.findMany({
      where: { jobId, status: { in: ["pending", "fetching"] } },
      orderBy: { createdAt: "asc" },
      select: { id: true, ref: true, nextRetryAt: true },
    });
    let processed = 0;
    let paused = false;
    for (const item of items) {
      if (item.nextRetryAt && item.nextRetryAt.getTime() > Date.now()) continue; // retry delay not reached yet
      if (Date.now() - runStartedAt > maxRunMs) {
        paused = true;
        break;
      }
      await processSourceImportItem(item, ctx);
      processed++;
      await prisma.importJob.update({
        where: { id: jobId },
        data: {
          processedRows: processed,
          progressPct: Math.round((processed / Math.max(1, items.length)) * 100),
          currentRow: processed,
        },
      });
    }
    if (paused) {
      await prisma.importJob.update({
        where: { id: jobId },
        data: { status: "paused", claimedAt: null, processedRows: processed },
      });
      await prisma.auditLog.create({
        data: {
          userId: actor.id,
          action: "import.source.process",
          entity: "ImportJob",
          entityId: jobId,
          before: { status: "parsing" },
          after: { status: "paused", processedRows: processed } as unknown as Prisma.InputJsonValue,
        },
      });
      return;
    }
    // Finished: if items remain pending, they are waiting on a future
    // retry time — leave the job "uploaded" so a later tick picks it
    // up; only a run with nothing left is "completed" (with a report).
    const allItems = await prisma.sourceImportItem.findMany({
      where: { jobId },
      select: { ref: true, status: true, reason: true },
    });
    const remaining = allItems.filter((i) => i.status === "pending" || i.status === "fetching").length;
    if (remaining > 0) {
      await prisma.importJob.update({
        where: { id: jobId },
        data: { status: "uploaded", claimedAt: null, processedRows: processed },
      });
      return;
    }
    const countsByStatus: Record<string, number> = {};
    for (const i of allItems) countsByStatus[i.status] = (countsByStatus[i.status] ?? 0) + 1;
    const errorItems = allItems.filter((i) => i.status === "failed" || i.status === "blocked");
    let errorReportKey: string | null = null;
    if (errorItems.length > 0) {
      const stored = await storage().put(
        `imports/${jobId}/source-errors.csv`,
        Buffer.from(buildErrorCsv(errorItems), "utf-8"),
        "text/csv",
      );
      errorReportKey = stored.key;
    }
    const completedAt = new Date();
    const report = {
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      durationMs: completedAt.getTime() - startedAt.getTime(),
      total: allItems.length,
      countsByStatus,
    };
    await prisma.importJob.update({
      where: { id: jobId },
      data: {
        status: "completed",
        completedAt,
        processedRows: allItems.length,
        progressPct: 100,
        claimedAt: null,
        errorReportKey,
        report: report as unknown as Prisma.InputJsonValue,
      },
    });
    await prisma.auditLog.create({
      data: {
        userId: actor.id,
        action: "import.source.process",
        entity: "ImportJob",
        entityId: jobId,
        before: { status: "parsing" },
        after: { status: "completed", ...report } as unknown as Prisma.InputJsonValue,
      },
    });
  } finally {
    await releaseClaim(jobId);
  }
}

let workerPromise: Promise<void> | null = null;

/**
 * In-process worker: runs pending source-import jobs one at a time,
 * oldest first. Paused jobs are NOT picked up here — they need an
 * explicit resumeSourceImportJob. Concurrent kicks share the one
 * running pass instead of starting a second worker.
 */
export function runPendingSourceImportJobs(): Promise<void> {
  if (workerPromise) return workerPromise;
  workerPromise = (async () => {
    // A job whose items are all waiting on a future retry stays
    // "uploaded" after a pass — track the jobs already handled in this
    // pass so the loop never spins on the same waiting job.
    const seen = new Set<string>();
    for (;;) {
      const staleBefore = new Date(Date.now() - CLAIM_STALE_MS);
      const next = await prisma.importJob.findFirst({
        where: {
          kind: SOURCE_IMPORT_KIND,
          status: { in: ["uploaded", "parsing"] },
          id: { notIn: [...seen] },
          OR: [{ claimedAt: null }, { claimedAt: { lt: staleBefore } }],
        },
        orderBy: { createdAt: "asc" },
      });
      if (!next) break;
      seen.add(next.id);
      try {
        await processSourceImportJob(next.id);
      } catch {
        await prisma.importJob
          .update({ where: { id: next.id }, data: { status: "failed", completedAt: new Date(), claimedAt: null } })
          .catch(() => undefined);
      }
    }
  })().finally(() => {
    workerPromise = null;
  });
  return workerPromise;
}

/** Re-queue a paused job and kick the runner (the caller need not wait). */
export async function resumeSourceImportJob(jobId: string, actor: Actor): Promise<SourceImportJobView> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== SOURCE_IMPORT_KIND) {
    throw new CatalogueValidationError(["Source import job not found"]);
  }
  if (job.status !== "paused") {
    throw new CatalogueValidationError(["Only a paused job can be resumed."]);
  }
  const updated = await prisma.importJob.update({
    where: { id: jobId },
    data: { status: "uploaded", claimedAt: null },
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.source.process",
      entity: "ImportJob",
      entityId: jobId,
      before: { status: "paused" },
      after: { status: "uploaded", resumed: true } as unknown as Prisma.InputJsonValue,
    },
  });
  void runPendingSourceImportJobs();
  return jobToView(updated);
}

/**
 * Re-queue failed items (retryCount < 3) with the next retry time
 * (delay = 60s × 2^retryCount). Items at the retry limit stay failed
 * with the reason "retry limit reached". The worker skips items whose
 * nextRetryAt is in the future.
 */
export async function retryFailedSourceImportItems(
  jobId: string,
  actor: Actor,
): Promise<{ requeued: number; atLimit: number }> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== SOURCE_IMPORT_KIND) {
    throw new CatalogueValidationError(["Source import job not found"]);
  }
  const failed = await prisma.sourceImportItem.findMany({
    where: { jobId, status: "failed" },
    orderBy: { createdAt: "asc" },
  });
  let requeued = 0;
  let atLimit = 0;
  const now = Date.now();
  for (const item of failed) {
    if (item.retryCount >= SOURCE_IMPORT_RETRY_LIMIT) {
      atLimit++;
      await prisma.sourceImportItem.update({
        where: { id: item.id },
        data: { reason: "retry limit reached" },
      });
      continue;
    }
    const delay = SOURCE_IMPORT_RETRY_BASE_DELAY_MS * 2 ** item.retryCount;
    await prisma.sourceImportItem.update({
      where: { id: item.id },
      data: {
        status: "pending",
        retryCount: { increment: 1 },
        nextRetryAt: new Date(now + delay),
      },
    });
    requeued++;
  }
  if (requeued > 0 || atLimit > 0) {
    await prisma.auditLog.create({
      data: {
        userId: actor.id,
        action: "import.source.retry",
        entity: "ImportJob",
        entityId: jobId,
        before: { failed: failed.length },
        after: { requeued, atLimit } as unknown as Prisma.InputJsonValue,
      },
    });
  }
  if (requeued > 0) {
    // Re-open the job so the worker picks the re-queued items up.
    await prisma.importJob.update({
      where: { id: jobId },
      data: { status: "uploaded", claimedAt: null, completedAt: null },
    });
  }
  return { requeued, atLimit };
}

/* ------------------------------------------------------------------ */
/* Review queue                                                        */
/* ------------------------------------------------------------------ */

export async function listSourceImportItems(
  jobId: string,
  status?: string,
): Promise<SourceImportItemView[]> {
  const items = await prisma.sourceImportItem.findMany({
    where: { jobId, ...(status ? { status } : {}) },
    include: { product: { select: { id: true, handle: true, status: true } } },
    orderBy: { createdAt: "asc" },
  });
  return items.map(itemToView);
}

export async function getSourceImportItem(id: string): Promise<SourceImportItemView | null> {
  const item = await loadItemWithProduct(id);
  return item ? itemToView(item) : null;
}

export async function getSourceImportJobReport(jobId: string): Promise<SourceImportJobReport> {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== SOURCE_IMPORT_KIND) {
    throw new CatalogueValidationError(["Source import job not found"]);
  }
  const items = await prisma.sourceImportItem.findMany({
    where: { jobId },
    select: { id: true, ref: true, status: true, reason: true },
    orderBy: { createdAt: "asc" },
  });
  const countsByStatus: Record<string, number> = {};
  for (const i of items) countsByStatus[i.status] = (countsByStatus[i.status] ?? 0) + 1;
  const preview = asRecord(job.preview) ?? {};
  return {
    jobId: job.id,
    adapterId: typeof preview.adapterId === "string" ? preview.adapterId : "",
    status: job.status,
    startedAt: job.startedAt?.toISOString() ?? null,
    completedAt: job.completedAt?.toISOString() ?? null,
    durationMs:
      job.startedAt && job.completedAt ? job.completedAt.getTime() - job.startedAt.getTime() : null,
    totals: {
      total: items.length,
      imported: countsByStatus.imported ?? 0,
      skipped: countsByStatus.skipped ?? 0,
      blocked: countsByStatus.blocked ?? 0,
      failed: countsByStatus.failed ?? 0,
      needs_review: countsByStatus.needs_review ?? 0,
      published: countsByStatus.published ?? 0,
      pending: (countsByStatus.pending ?? 0) + (countsByStatus.fetching ?? 0),
    },
    countsByStatus,
    items: items.map((i) => ({ id: i.id, ref: i.ref, status: i.status, reason: i.reason })),
    errorReportKey: job.errorReportKey,
  };
}

export interface SourceImportDraftPatch {
  title?: string;
  description?: string;
  /** SKU → new price in BDT paisa (integer ≥ 0; the catalogue requires > 0 on apply). */
  prices?: Record<string, number>;
  sizeChartId?: string | null;
  variants?: Array<{
    sku: string;
    pricePaisa?: number;
    stock?: number;
    optionValues?: Record<string, string>;
  }>;
  /** Set the machine-translated flag explicitly (see confirmTranslation). */
  machineTranslated?: boolean;
}

/**
 * Admin edits to the review-queue draft, applied to the linked draft
 * product immediately (so the product row and the draft never drift)
 * and mirrored into the item's mappedData. Prices are validated as
 * integer paisa ≥ 0 here; the catalogue layer enforces > 0 when the
 * edit is applied (a ৳0 price is rejected with its message).
 */
/** Apply an admin draft patch to a stored draft (pure — no DB writes). */
function applyDraftPatch(
  draft: SourceImportDraft,
  patch: SourceImportDraftPatch,
  priceBySku: Map<string, number>,
  variantPatches: Map<string, NonNullable<SourceImportDraftPatch["variants"]>[number]>,
): SourceImportDraft {
  const nextDraft: SourceImportDraft = { ...draft, variants: draft.variants.map((v) => ({ ...v })) };
  if (patch.title !== undefined) nextDraft.title = patch.title.trim();
  if (patch.description !== undefined) nextDraft.description = sanitizeRichText(patch.description);
  if (patch.sizeChartId !== undefined) nextDraft.sizeChartId = patch.sizeChartId;
  if (patch.machineTranslated !== undefined) nextDraft.machineTranslated = patch.machineTranslated;
  for (const variant of nextDraft.variants) {
    const bySku = priceBySku.get(variant.sku.toLowerCase());
    if (bySku !== undefined) {
      variant.pricePaisa = bySku;
      variant.finalPaisa = bySku;
    }
    const vp = variantPatches.get(variant.sku.toLowerCase());
    if (vp) {
      if (vp.pricePaisa !== undefined) {
        variant.pricePaisa = vp.pricePaisa;
        variant.finalPaisa = vp.pricePaisa;
      }
      if (vp.stock !== undefined) variant.stock = vp.stock;
      if (vp.optionValues !== undefined) variant.optionValues = vp.optionValues;
    }
  }
  return nextDraft;
}

/**
 * An item that landed in needs_review with no draft product yet (no
 * price from the source, or no exchange rate) gains its product here,
 * once the admin has entered a price for every variant. Until every
 * variant is priced the patched draft is only stored and the item
 * stays in needs_review. A duplicate found at this point links the
 * live product and keeps the item in needs_review with its diff,
 * exactly as the worker does.
 */
async function createDraftProductForReviewItem(
  item: NonNullable<Awaited<ReturnType<typeof loadItemWithProduct>>>,
  nextDraft: SourceImportDraft,
  actor: Actor,
): Promise<SourceImportItemView> {
  const saveDraftOnly = async (data: Prisma.SourceImportItemUpdateInput) => {
    const saved = await prisma.sourceImportItem.update({
      where: { id: item.id },
      data: { ...data, mappedData: nextDraft as unknown as Prisma.InputJsonValue },
      include: { product: { select: { id: true, handle: true, status: true } } },
    });
    return itemToView(saved);
  };
  if (nextDraft.variants.length === 0 || nextDraft.variants.some((v) => v.finalPaisa <= 0)) {
    return saveDraftOnly({
      reason: "Price not provided by the source — enter a price for every variant on the review screen.",
    });
  }
  const raw = asRecord(item.rawData) as unknown as RawProduct | null;
  if (raw) {
    const duplicate = await findDuplicate(raw);
    if (duplicate) {
      const live = await getProductForEdit(duplicate.id);
      const diff = live ? computeDiff(live, nextDraft) : [];
      return saveDraftOnly({
        reason: `Duplicate of "${duplicate.title}" (${duplicate.handle}) — review the changes before choosing what to update.`,
        diff: diff as unknown as Prisma.InputJsonValue,
        product: { connect: { id: duplicate.id } },
      });
    }
    for (const variant of nextDraft.variants) {
      const collision = await prisma.variant.findFirst({
        where: { sku: { equals: variant.sku, mode: "insensitive" } },
        include: { product: { select: { title: true } } },
      });
      if (collision) {
        return saveDraftOnly({
          reason: `SKU "${variant.sku}" is already used by product "${collision.product.title}" — change the SKU on the review screen.`,
        });
      }
    }
  }
  const { productId, imageFailures } = await createDraftProductFromDraft(
    nextDraft,
    raw ?? { sourceUrl: nextDraft.sourceUrl, sourceSku: nextDraft.sourceSku ?? nextDraft.variants[0]?.sku ?? "manual-1", title: nextDraft.title, description: nextDraft.description, images: nextDraft.images, variants: [], rightsConfirmed: false },
    item.adapterId,
    actor,
  );
  const saved = await prisma.sourceImportItem.update({
    where: { id: item.id },
    data: {
      status: "imported",
      reason: imageFailures > 0 ? `${imageFailures} image(s) failed to download — the product is flagged "image missing".` : null,
      mappedData: nextDraft as unknown as Prisma.InputJsonValue,
      product: { connect: { id: productId } },
    },
    include: { product: { select: { id: true, handle: true, status: true } } },
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.source.draft.update",
      entity: "SourceImportItem",
      entityId: item.id,
      before: { status: "needs_review", productId: null },
      after: { status: "imported", productId } as unknown as Prisma.InputJsonValue,
    },
  });
  return itemToView(saved);
}

export async function updateSourceImportDraft(
  id: string,
  patch: SourceImportDraftPatch,
  actor: Actor,
): Promise<SourceImportItemView> {
  const item = await loadItemWithProduct(id);
  if (!item) throw new CatalogueValidationError(["Import item not found"]);
  const draft = parseDraft(item.mappedData);
  if (!draft) throw new CatalogueValidationError(["This item has no draft to edit."]);

  if (patch.title !== undefined) {
    const title = patch.title.trim();
    if (title.length < 3 || title.length > 150) {
      throw new CatalogueValidationError(["Title must be 3–150 characters."]);
    }
  }
  const priceBySku = new Map<string, number>();
  for (const [sku, paisa] of Object.entries(patch.prices ?? {})) {
    if (!Number.isInteger(paisa) || paisa < 0) {
      throw new CatalogueValidationError([`Price for SKU "${sku}" must be a whole number of paisa ≥ 0.`]);
    }
    priceBySku.set(sku.toLowerCase(), paisa);
  }
  const variantPatches = new Map((patch.variants ?? []).map((v) => [v.sku.toLowerCase(), v]));
  for (const v of variantPatches.values()) {
    if (v.pricePaisa !== undefined && (!Number.isInteger(v.pricePaisa) || v.pricePaisa < 0)) {
      throw new CatalogueValidationError([`Price for SKU "${v.sku}" must be a whole number of paisa ≥ 0.`]);
    }
    if (v.stock !== undefined && (!Number.isInteger(v.stock) || v.stock < 0 || v.stock > 1_000_000)) {
      throw new CatalogueValidationError([`Stock for SKU "${v.sku}" must be a whole number from 0 to 1,000,000.`]);
    }
  }
  if (patch.sizeChartId !== undefined && patch.sizeChartId !== null) {
    const chart = await prisma.sizeChart.findUnique({ where: { id: patch.sizeChartId }, select: { id: true } });
    if (!chart) throw new CatalogueValidationError([`Size chart not found: ${patch.sizeChartId}`]);
  }

  const nextDraft = applyDraftPatch(draft, patch, priceBySku, variantPatches);
  // No draft product yet (price was missing at import time): the admin's
  // price entry creates it — see createDraftProductForReviewItem.
  if (!item.productId) {
    return createDraftProductForReviewItem(item, nextDraft, actor);
  }
  const product = await getProductForEdit(item.productId);
  if (!product) throw new CatalogueValidationError([`Product not found: ${item.productId}`]);
  if (product.status !== "draft") {
    throw new CatalogueValidationError(["Only a draft product can be edited from the review queue."]);
  }

  const { input, version } = productToSaveInput(product);
  if (patch.title !== undefined) input.title = patch.title.trim();
  if (patch.description !== undefined) input.description = patch.description;
  if (patch.sizeChartId !== undefined) input.sizeChartId = patch.sizeChartId;
  for (const variant of input.variants) {
    const bySku = priceBySku.get(variant.sku.toLowerCase());
    if (bySku !== undefined) variant.pricePaisa = bySku;
    const vp = variantPatches.get(variant.sku.toLowerCase());
    if (vp) {
      if (vp.pricePaisa !== undefined) variant.pricePaisa = vp.pricePaisa;
      if (vp.stock !== undefined) variant.stock = vp.stock;
      if (vp.optionValues !== undefined) {
        variant.optionValues = vp.optionValues;
        variant.variantKey = variantKey(vp.optionValues, input.optionNames);
      }
    }
  }
  const updated = await updateProduct(item.productId, input, actor, version, { allowActiveWithoutImages: true });

  // Mirror the edit into the stored draft.
  const saved = await prisma.sourceImportItem.update({
    where: { id },
    data: { mappedData: nextDraft as unknown as Prisma.InputJsonValue },
    include: { product: { select: { id: true, handle: true, status: true } } },
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.source.draft.update",
      entity: "SourceImportItem",
      entityId: id,
      before: { title: product.title, status: product.status },
      after: { title: updated.title, productId: updated.id } as unknown as Prisma.InputJsonValue,
    },
  });
  return itemToView(saved);
}

/**
 * Publish one reviewed item. REQUIRES the rights tick — imported
 * images and text are never published without it (§8.1).
 */
export async function publishSourceImportItem(
  id: string,
  opts: { rightsConfirmed: boolean },
  actor: Actor,
): Promise<{ productId: string }> {
  if (!opts.rightsConfirmed) {
    throw new CatalogueValidationError([
      "Tick 'I have the rights to publish these images and text' before publishing",
    ]);
  }
  const item = await loadItemWithProduct(id);
  if (!item) throw new CatalogueValidationError(["Import item not found"]);
  if (item.status === "published") {
    throw new CatalogueValidationError(["This item was already published."]);
  }
  if (item.status === "needs_review") {
    throw new CatalogueValidationError(["Resolve the duplicate or review issue before publishing."]);
  }
  if (item.status !== "imported" || !item.productId) {
    throw new CatalogueValidationError(["This item has no imported draft product to publish."]);
  }
  await publishProduct(item.productId, actor);
  await prisma.$transaction(async (tx) => {
    await tx.product.update({
      where: { id: item.productId as string },
      data: { rightsConfirmed: true },
    });
    await tx.sourceImportItem.update({
      where: { id },
      data: { status: "published", rightsConfirmed: true },
    });
    await writeAudit(tx, actor, "import.source.publish", "SourceImportItem", id, { status: item.status }, {
      status: "published",
      productId: item.productId,
      rightsConfirmed: true,
    });
  });
  return { productId: item.productId };
}

/** Publish several items independently — one failure stops no other. */
export async function publishSourceImportItems(
  ids: string[],
  opts: { rightsConfirmed: boolean },
  actor: Actor,
): Promise<Array<{ id: string; ok: boolean; productId?: string; error?: string }>> {
  const results: Array<{ id: string; ok: boolean; productId?: string; error?: string }> = [];
  for (const id of ids) {
    try {
      const { productId } = await publishSourceImportItem(id, opts, actor);
      results.push({ id, ok: true, productId });
    } catch (e) {
      results.push({ id, ok: false, error: e instanceof Error ? e.message : "Publish failed." });
    }
  }
  return results;
}

/**
 * Resolve a duplicate (item in needs_review with a live product).
 * "prices": only the new source prices (recomputed with the current
 * pricing rule) + stock — never title/description/images. "everything":
 * all mapped fields. "skip": mark the item skipped. A price move sets
 * the item's priceAlert.
 */
export async function resolveDuplicate(
  id: string,
  choice: OnDuplicate,
  actor: Actor,
): Promise<SourceImportItemView> {
  const item = await loadItemWithProduct(id);
  if (!item) throw new CatalogueValidationError(["Import item not found"]);
  if (item.status !== "needs_review") {
    throw new CatalogueValidationError(["Only an item waiting for review can have its duplicate resolved."]);
  }
  if (!item.productId) {
    throw new CatalogueValidationError(["This item has no live product to resolve against."]);
  }
  const draft = parseDraft(item.mappedData);
  const raw = asRecord(item.rawData) as unknown as RawProduct | null;
  if (!draft || !raw) {
    throw new CatalogueValidationError(["This item has no import data to resolve."]);
  }
  const live = await getProductForEdit(item.productId);
  if (!live) throw new CatalogueValidationError([`Product not found: ${item.productId}`]);

  if (choice === "skip") {
    const saved = await prisma.sourceImportItem.update({
      where: { id },
      data: { status: "skipped", reason: "Skipped by the admin during duplicate review." },
      include: { product: { select: { id: true, handle: true, status: true } } },
    });
    await prisma.auditLog.create({
      data: {
        userId: actor.id,
        action: "import.source.resolve_duplicate",
        entity: "SourceImportItem",
        entityId: id,
        before: { status: "needs_review" },
        after: { status: "skipped", choice } as unknown as Prisma.InputJsonValue,
      },
    });
    return itemToView(saved);
  }

  const settings = await getImportSettings();
  const mappings = await loadMappings(item.adapterId);
  const { priced, priceError, priceMissing } = priceRawVariants(raw, settings, mappings, item.adapterId);
  if (priceMissing) {
    throw new CatalogueValidationError(["The source price is missing for at least one variant — enter a price first."]);
  }
  if (priceError) {
    throw new CatalogueValidationError([priceError]);
  }
  const pricedBySku = new Map(priced.map((v) => [v.sku.toLowerCase(), v]));
  const { input, version } = productToSaveInput(live);
  const beforePrices = Object.fromEntries(input.variants.map((v) => [v.sku, v.pricePaisa]));
  let priceChanged = false;
  for (const variant of input.variants) {
    const incoming = pricedBySku.get(variant.sku.toLowerCase());
    if (!incoming || !incoming.breakdown) continue;
    if (variant.pricePaisa !== incoming.breakdown.finalPaisa) priceChanged = true;
    variant.pricePaisa = incoming.breakdown.finalPaisa;
    variant.stock = incoming.stock ?? variant.stock;
  }
  if (choice === "everything") {
    input.title = draft.title;
    input.description = draft.description;
    if (draft.sizeChartId) input.sizeChartId = draft.sizeChartId;
    // New variants from the source are added; existing ones keep their ids.
    const liveSkus = new Set(input.variants.map((v) => v.sku.toLowerCase()));
    for (const [i, v] of draft.variants.entries()) {
      if (liveSkus.has(v.sku.toLowerCase())) continue;
      const breakdown = pricedBySku.get(v.sku.toLowerCase())?.breakdown;
      if (!breakdown) continue;
      input.variants.push({
        variantKey: variantKey(v.optionValues, input.optionNames),
        optionValues: v.optionValues,
        sku: v.sku,
        pricePaisa: breakdown.finalPaisa,
        compareAtPaisa: null,
        costPaisa: null,
        barcode: null,
        weightGrams: v.weightGrams,
        stock: v.stock,
        status: "active",
        position: input.variants.length + i,
      });
    }
  }
  const updated = await updateProduct(item.productId, input, actor, version, { allowActiveWithoutImages: true });
  // Keep the variant source fields in step with the new prices.
  const updatedVariants = await prisma.variant.findMany({
    where: { productId: updated.id },
    select: { id: true, sku: true },
  });
  for (const variant of updatedVariants) {
    const p = pricedBySku.get(variant.sku.toLowerCase());
    if (!p) continue;
    await prisma.variant.update({
      where: { id: variant.id },
      data: { sourcePriceMinor: p.sourcePriceMinor, sourceCurrency: p.sourceCurrency, sourceSku: p.sku },
    });
  }
  // "everything" also pulls in new images (failures are recorded, never fatal).
  if (choice === "everything" && draft.images.length > 0) {
    const existingUrls = new Set(live.images.map((img) => img.url));
    const newImages = draft.images.filter((img) => !existingUrls.has(img.url));
    const { failures } = await downloadAndAttachImages(updated.id, newImages, actor);
    if (failures.length > 0) {
      await setProductImageMissing(updated.id, true, actor);
    }
  }
  const afterPrices = Object.fromEntries(
    (await prisma.variant.findMany({ where: { productId: updated.id }, select: { sku: true, pricePaisa: true } })).map(
      (v) => [v.sku, v.pricePaisa],
    ),
  );
  const saved = await prisma.sourceImportItem.update({
    where: { id },
    data: {
      status: "imported",
      reason:
        choice === "prices"
          ? "Prices and stock updated on the live product."
          : "All mapped fields updated on the live product.",
      priceAlert: priceChanged,
    },
    include: { product: { select: { id: true, handle: true, status: true } } },
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.source.resolve_duplicate",
      entity: "SourceImportItem",
      entityId: id,
      before: { prices: beforePrices },
      after: { prices: afterPrices, choice, priceAlert: priceChanged } as unknown as Prisma.InputJsonValue,
    },
  });
  return itemToView(saved);
}

/* ------------------------------------------------------------------ */
/* Attribute mappings                                                  */
/* ------------------------------------------------------------------ */

export interface AttributeMappingView {
  id: string;
  adapterId: string;
  sourceAttribute: string;
  sourceValue: string;
  storeValue: string;
  createdById: string;
  createdAt: string;
  updatedAt: string;
}

function mappingToView(row: {
  id: string;
  adapterId: string;
  sourceAttribute: string;
  sourceValue: string;
  storeValue: string;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}): AttributeMappingView {
  return {
    id: row.id,
    adapterId: row.adapterId,
    sourceAttribute: row.sourceAttribute,
    sourceValue: row.sourceValue,
    storeValue: row.storeValue,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listAttributeMappings(adapterId?: string): Promise<AttributeMappingView[]> {
  const rows = await prisma.attributeMapping.findMany({
    where: adapterId ? { adapterId } : {},
    orderBy: [{ adapterId: "asc" }, { sourceAttribute: "asc" }, { sourceValue: "asc" }],
  });
  return rows.map(mappingToView);
}

export async function upsertAttributeMapping(
  input: { adapterId: string; sourceAttribute: string; sourceValue: string; storeValue: string },
  actor: Actor,
): Promise<AttributeMappingView> {
  const adapterId = (input.adapterId || "global").trim();
  const sourceAttribute = input.sourceAttribute.trim();
  const sourceValue = input.sourceValue.trim();
  const storeValue = input.storeValue.trim();
  if (!sourceAttribute) throw new CatalogueValidationError(["Source attribute is required."]);
  if (!sourceValue) throw new CatalogueValidationError(["Source value is required."]);
  if (!storeValue) throw new CatalogueValidationError(["Store value is required."]);
  if (adapterId !== "global" && !adapterIds().includes(adapterId)) {
    throw new CatalogueValidationError([`Unknown import adapter: "${adapterId}"`]);
  }
  const saved = await prisma.attributeMapping.upsert({
    where: {
      adapterId_sourceAttribute_sourceValue: { adapterId, sourceAttribute, sourceValue },
    },
    update: { storeValue },
    create: { adapterId, sourceAttribute, sourceValue, storeValue, createdById: actor.id },
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.source.mapping",
      entity: "AttributeMapping",
      entityId: saved.id,
      before: Prisma.JsonNull,
      after: { adapterId, sourceAttribute, sourceValue, storeValue } as unknown as Prisma.InputJsonValue,
    },
  });
  return mappingToView(saved);
}

export async function deleteAttributeMapping(id: string, actor: Actor): Promise<void> {
  const existing = await prisma.attributeMapping.findUnique({ where: { id } });
  if (!existing) throw new CatalogueValidationError(["Attribute mapping not found"]);
  await prisma.attributeMapping.delete({ where: { id } });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.source.mapping",
      entity: "AttributeMapping",
      entityId: id,
      before: {
        adapterId: existing.adapterId,
        sourceAttribute: existing.sourceAttribute,
        sourceValue: existing.sourceValue,
        storeValue: existing.storeValue,
      } as unknown as Prisma.InputJsonValue,
      after: { deleted: true } as unknown as Prisma.InputJsonValue,
    },
  });
}

/* ------------------------------------------------------------------ */
/* Credentials (AES-256-GCM, never plain text)                         */
/* ------------------------------------------------------------------ */

export async function getSourceCredentialStatus(
  adapterId: string,
): Promise<{ configured: boolean; masked?: string }> {
  const row = await prisma.sourceCredential.findUnique({ where: { adapterId } });
  if (!row) return { configured: false };
  let masked: string | undefined;
  try {
    const plain = decryptSecret(row.encryptedBlob);
    const parsed = asRecord(JSON.parse(plain));
    const firstSecret = parsed
      ? Object.values(parsed).find((v) => typeof v === "string" && v.length > 0)
      : undefined;
    masked = typeof firstSecret === "string" ? maskSecret(firstSecret) : "****";
  } catch {
    masked = "****";
  }
  return { configured: true, masked };
}

/**
 * Server-only: decrypt one adapter's stored credentials for adapter
 * construction. Never call from client code, never log the result.
 */
export async function getDecryptedSourceCredential(
  adapterId: string,
): Promise<Record<string, unknown> | null> {
  const row = await prisma.sourceCredential.findUnique({ where: { adapterId } });
  if (!row) return null;
  try {
    const parsed = JSON.parse(decryptSecret(row.encryptedBlob)) as unknown;
    return asRecord(parsed);
  } catch {
    return null;
  }
}

export async function saveSourceCredential(
  adapterId: string,
  plainJson: string,
  actor: Actor,
): Promise<{ configured: boolean; masked: string }> {
  if (!adapterIds().includes(adapterId)) {
    throw new CatalogueValidationError([`Unknown import adapter: "${adapterId}"`]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(plainJson);
  } catch {
    throw new CatalogueValidationError(["Credentials must be valid JSON."]);
  }
  if (!asRecord(parsed)) {
    throw new CatalogueValidationError(["Credentials must be a JSON object (e.g. {\"refreshToken\": \"…\"})."]);
  }
  const encryptedBlob = encryptSecret(plainJson);
  await prisma.sourceCredential.upsert({
    where: { adapterId },
    update: { encryptedBlob, updatedBy: actor.id },
    create: { adapterId, encryptedBlob, updatedBy: actor.id },
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.source.credential",
      entity: "SourceCredential",
      entityId: adapterId,
      before: Prisma.JsonNull,
      // The credential value is NEVER written to the audit log.
      after: { adapterId, saved: true } as unknown as Prisma.InputJsonValue,
    },
  });
  return getSourceCredentialStatus(adapterId) as Promise<{ configured: boolean; masked: string }>;
}

export async function deleteSourceCredential(adapterId: string, actor: Actor): Promise<void> {
  const existing = await prisma.sourceCredential.findUnique({ where: { adapterId } });
  if (!existing) throw new CatalogueValidationError([`No credential is stored for adapter "${adapterId}".`]);
  await prisma.sourceCredential.delete({ where: { adapterId } });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.source.credential",
      entity: "SourceCredential",
      entityId: adapterId,
      before: { adapterId } as unknown as Prisma.InputJsonValue,
      after: { deleted: true } as unknown as Prisma.InputJsonValue,
    },
  });
}

/* ------------------------------------------------------------------ */
/* Translation                                                         */
/* ------------------------------------------------------------------ */

/**
 * The translation provider is module-level and defaults to
 * NoTranslationProvider (nothing is connected). A real provider is
 * wired by calling setTranslationProvider once at server start; the
 * service never fabricates a translation.
 */
let translationProvider: TranslationProvider = noTranslationProvider;

export function setTranslationProvider(provider: TranslationProvider): void {
  translationProvider = provider;
}

export function getTranslationProvider(): TranslationProvider {
  return translationProvider;
}

/**
 * Translate text for an import draft. With no provider configured it
 * returns the original text with machineTranslated false and provider
 * null — the UI must say translation isn't connected.
 */
export async function translateSourceText(
  text: string,
  targetLang: "en" | "bn",
): Promise<{ text: string; machineTranslated: boolean; provider: string | null }> {
  if (translationProvider.id === "none") {
    return { text, machineTranslated: false, provider: null };
  }
  const translated = await translationProvider.translate(text, targetLang);
  return { text: translated, machineTranslated: true, provider: translationProvider.id };
}

/** Human confirmation clears the machine-translated flag on a draft. */
export async function confirmTranslation(id: string, actor: Actor): Promise<SourceImportItemView> {
  const item = await loadItemWithProduct(id);
  if (!item) throw new CatalogueValidationError(["Import item not found"]);
  const draft = parseDraft(item.mappedData);
  if (!draft) throw new CatalogueValidationError(["This item has no draft to confirm."]);
  const nextDraft: SourceImportDraft = {
    ...draft,
    machineTranslated: false,
    translationProvider: draft.translationProvider,
  };
  const saved = await prisma.sourceImportItem.update({
    where: { id },
    data: { mappedData: nextDraft as unknown as Prisma.InputJsonValue },
    include: { product: { select: { id: true, handle: true, status: true } } },
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "import.source.translation.confirm",
      entity: "SourceImportItem",
      entityId: id,
      before: { machineTranslated: true },
      after: { machineTranslated: false, confirmedByHuman: true } as unknown as Prisma.InputJsonValue,
    },
  });
  return itemToView(saved);
}
