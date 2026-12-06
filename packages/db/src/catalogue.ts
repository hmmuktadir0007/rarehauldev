/**
 * Catalogue service — spec §5, §5.2, §6.1, §6.3, §9.
 * The only place that writes catalogue data to Postgres. Every function:
 *  - validates with Zod / core validators (never trusts the caller),
 *  - checks RBAC at the call site (server actions), not here,
 *  - runs in a transaction so a product is fully saved or not at all,
 *  - writes audit entries (product.create/update/publish/delete,
 *    price.change, stock.adjust) with before/after values.
 * Money is integer paisa throughout. Times are UTC.
 */
import { prisma } from "../prisma/client";
import type { Prisma } from "@prisma/client";
import {
  productInputSchema,
  variantInputSchema,
  normalizeTags,
  validateTags,
  validatePublishable,
  MAX_TAGS,
} from "@ecommerce/core/validation";
import { validateAxes, generateVariantGrid, DEFAULT_VARIANT_LIMIT } from "@ecommerce/core/variants";
import { validateSku, validateBarcode } from "@ecommerce/core/sku";
import { handleize, validateHandle } from "@ecommerce/core/slug";
import { validatePrice, validateCompareAt } from "@ecommerce/core/pricing";
import { sanitizeRichText } from "@ecommerce/core/sanitize";
import { validateCollectionRules, matchesCollectionRules, type RuleProduct } from "@ecommerce/core/collections";
import { STOCK_ADJUST_REASONS, type StockAdjustReason } from "@ecommerce/core/inventory";

export interface Actor {
  id: string;
  email: string;
  role: string;
}

export class CatalogueValidationError extends Error {
  readonly errors: string[];
  readonly fieldErrors: Record<string, string>;
  constructor(errors: string[], fieldErrors: Record<string, string> = {}) {
    super(errors.join(" "));
    this.name = "CatalogueValidationError";
    this.errors = errors;
    this.fieldErrors = fieldErrors;
  }
}

export class VersionConflictError extends Error {
  readonly currentVersion: number;
  readonly currentUpdatedAt: Date;
  constructor(currentVersion: number, currentUpdatedAt: Date) {
    super("This product changed. Reload to see changes");
    this.name = "VersionConflictError";
    this.currentVersion = currentVersion;
    this.currentUpdatedAt = currentUpdatedAt;
  }
}

export interface VariantRowInput {
  id?: string;
  variantKey: string;
  optionValues: Record<string, string>;
  sku: string;
  pricePaisa: number;
  compareAtPaisa?: number | null;
  costPaisa?: number | null;
  barcode?: string | null;
  weightGrams: number;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  requiresShipping?: boolean;
  taxable?: boolean;
  stock: number;
  /** Inventory location for this row's stock (batch import, §6.2). When
   *  absent the default location is used. */
  locationId?: string | null;
  status?: "active" | "archived";
  imageIds?: string[];
  position?: number;
}

export interface ImageRowInput {
  id?: string;
  url: string;
  key?: string;
  altText: string;
  width: number;
  height: number;
  fileSize: number;
  sortOrder: number;
  variantIds?: string[];
}

export interface ProductSaveInput {
  title: string;
  handle: string;
  description?: string;
  status: "draft" | "active" | "archived";
  brand?: string;
  vendor?: string;
  categoryId?: string | null;
  productType?: string;
  tags?: string[];
  gender?: "men" | "women" | "unisex" | "kids";
  ageGroup?: string;
  sizeChartId?: string | null;
  optionNames: string[];
  optionValues: Record<string, Array<{ value: string; swatchHex?: string | null; order: number }>>;
  seoTitle?: string;
  seoDescription?: string;
  hsCode?: string;
  scheduledPublishAt?: string | null;
  variants: VariantRowInput[];
  images: ImageRowInput[];
}

type Tx = Prisma.TransactionClient;

/* ------------------------------------------------------------------ */
/* Lookups                                                             */
/* ------------------------------------------------------------------ */

export async function getDefaultLocation() {
  return prisma.location.upsert({
    where: { name: "Main Warehouse" },
    update: {},
    create: { id: "loc-main", name: "Main Warehouse", address: "Dhaka, Bangladesh", isDefault: true },
  });
}

export async function listCategories() {
  return prisma.category.findMany({ orderBy: [{ parentId: "asc" }, { name: "asc" }] });
}

export async function getSizeCharts() {
  return prisma.sizeChart.findMany({ where: { status: "active" }, orderBy: { name: "asc" } });
}

export async function listCollections() {
  return prisma.collection.findMany({ orderBy: { title: "asc" } });
}

export async function listProducts(input: {
  search?: string;
  status?: string;
  categoryId?: string;
  includeDeleted?: boolean;
  page?: number;
  pageSize?: number;
}) {
  const { search = "", status = "", categoryId = "", includeDeleted = false, page = 1, pageSize = 25 } = input;
  const where: Prisma.ProductWhereInput = { isDeleted: includeDeleted ? undefined : false };
  if (status) where.status = status as "draft" | "active" | "archived";
  if (categoryId) where.categoryId = categoryId;
  if (search.trim()) {
    const q = search.trim();
    where.OR = [
      { title: { contains: q, mode: "insensitive" } },
      { handle: { contains: q, mode: "insensitive" } },
      { brand: { contains: q, mode: "insensitive" } },
      { variants: { some: { sku: { contains: q, mode: "insensitive" } } } },
    ];
  }
  const [items, total] = await Promise.all([
    prisma.product.findMany({
      where,
      include: { variants: { include: { inventory: true } }, images: true, category: true },
      orderBy: { updatedAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.product.count({ where }),
  ]);
  return { items, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function getProductForEdit(id: string) {
  return prisma.product.findUnique({
    where: { id },
    include: {
      variants: { include: { inventory: true }, orderBy: { position: "asc" } },
      images: { orderBy: { sortOrder: "asc" } },
      category: true,
      sizeChart: true,
    },
  });
}

export async function getProductByHandle(handle: string) {
  return prisma.product.findFirst({
    where: { handle: { equals: handle, mode: "insensitive" }, isDeleted: false },
    include: {
      variants: { include: { inventory: true }, orderBy: { position: "asc" } },
      images: { orderBy: { sortOrder: "asc" } },
      category: true,
      sizeChart: true,
    },
  });
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

function validateSaveInput(input: ProductSaveInput, opts: { allowActiveWithoutImages?: boolean } = {}): string[] {
  const errors: string[] = [];
  const productResult = productInputSchema.safeParse({
    title: input.title,
    description: input.description ?? "",
    handle: input.handle,
    status: input.status,
    brand: input.brand,
    vendor: input.vendor,
    categoryId: input.categoryId ?? undefined,
    productType: input.productType,
    tags: input.tags ?? [],
    gender: input.gender,
    seoTitle: input.seoTitle,
    seoDescription: input.seoDescription,
    sizeChartId: input.sizeChartId ?? undefined,
  });
  if (!productResult.success) {
    errors.push(...productResult.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  if (validateHandle(input.handle) !== null) errors.push(`handle: ${validateHandle(input.handle)}`);
  const tagError = validateTags(input.tags ?? []);
  if (tagError) errors.push(tagError);

  // Options / axes.
  const axes = input.optionNames.map((name) => ({
    name,
    values: (input.optionValues[name] ?? []).map((v) => v.value),
  }));
  if (axes.length > 0) {
    const axisError = validateAxes(axes);
    if (axisError) errors.push(axisError);
  } else if (input.variants.length === 0) {
    errors.push("At least one variant is required");
  }
  if (input.variants.length > DEFAULT_VARIANT_LIMIT) {
    errors.push(`At most ${DEFAULT_VARIANT_LIMIT} variants per product`);
  }
  const seenKeys = new Set<string>();
  for (const v of input.variants) {
    if (seenKeys.has(v.variantKey)) errors.push(`Duplicate variant combination: ${v.variantKey}`);
    seenKeys.add(v.variantKey);
    const r = variantInputSchema.safeParse({
      sku: v.sku,
      pricePaisa: v.pricePaisa,
      compareAtPaisa: v.compareAtPaisa ?? null,
      barcode: v.barcode ?? null,
      weightGrams: v.weightGrams,
      lengthCm: v.lengthCm ?? null,
      widthCm: v.widthCm ?? null,
      heightCm: v.heightCm ?? null,
      stock: v.stock,
      optionValues: v.optionValues,
      status: v.status ?? "active",
    });
    if (!r.success) {
      errors.push(...r.error.issues.map((i) => `Variant ${v.sku || v.variantKey}: ${i.path.join(".")}: ${i.message}`));
    }
    if (validateSku(v.sku) !== null) errors.push(`Variant ${v.variantKey}: ${validateSku(v.sku)}`);
    if (validateBarcode(v.barcode ?? undefined) !== null) {
      errors.push(`Variant ${v.sku}: ${validateBarcode(v.barcode ?? undefined)}`);
    }
    if (validatePrice(v.pricePaisa) !== null) errors.push(`Variant ${v.sku}: ${validatePrice(v.pricePaisa)}`);
    if (validateCompareAt(v.pricePaisa, v.compareAtPaisa ?? null) !== null) {
      errors.push(`Variant ${v.sku}: compare-at price must be greater than or equal to the price`);
    }
  }
  // Duplicate SKUs / barcodes inside the submission itself.
  const skuSeen = new Map<string, string>();
  for (const v of input.variants) {
    const norm = v.sku.trim().toLowerCase();
    if (skuSeen.has(norm)) errors.push(`Duplicate SKU in this product: ${v.sku}`);
    skuSeen.set(norm, v.sku);
  }
  // Publish rules. Batch imports (§6.2) may commit an Active product
  // before its images are downloaded (the image job runs after the
  // commit); the image job flips such a product back to draft and flags
  // it "image missing" when no image succeeds.
  if (input.status === "active") {
    const publishable = validatePublishable({
      imageCount: input.images.length,
      variants: input.variants.map((v) => ({ status: v.status ?? "active", sku: v.sku, pricePaisa: v.pricePaisa, weightGrams: v.weightGrams })),
    });
    errors.push(...(opts.allowActiveWithoutImages ? publishable.filter((e) => !e.startsWith("At least one image")) : publishable));
  }
  return errors;
}

async function checkDuplicates(tx: Tx, input: ProductSaveInput, productId?: string): Promise<string[]> {
  const errors: string[] = [];
  // Handle (case-insensitive), excluding this product.
  const byHandle = await tx.product.findFirst({
    where: { handle: { equals: input.handle, mode: "insensitive" }, ...(productId ? { id: { not: productId } } : {}) },
  });
  if (byHandle) {
    errors.push(`Handle "${input.handle}" is already used by product "${byHandle.title}"`);
  }
  // SKUs (case-insensitive), excluding this product's variants.
  for (const v of input.variants) {
    const existing = await tx.variant.findFirst({
      where: {
        sku: { equals: v.sku.trim(), mode: "insensitive" },
        ...(productId ? { productId: { not: productId } } : {}),
      },
      include: { product: { select: { title: true } } },
    });
    if (existing) {
      errors.push(`SKU "${v.sku}" is already used by product "${existing.product.title}"`);
    }
  }
  // Barcodes, excluding this product's variants.
  for (const v of input.variants) {
    if (!v.barcode) continue;
    const existing = await tx.variant.findFirst({
      where: {
        barcode: v.barcode.trim(),
        ...(productId ? { productId: { not: productId } } : {}),
      },
      include: { product: { select: { title: true } } },
    });
    if (existing) {
      errors.push(`Barcode "${v.barcode}" is already used by product "${existing.product.title}"`);
    }
  }
  return errors;
}

function productData(input: ProductSaveInput, scheduledPublishAt: Date | null) {
  return {
    handle: handleize(input.handle),
    title: input.title.trim(),
    description: sanitizeRichText(input.description ?? ""),
    status: input.status,
    brand: input.brand?.trim() || null,
    vendor: input.vendor?.trim() || null,
    categoryId: input.categoryId || null,
    productType: input.productType?.trim() || null,
    tags: normalizeTags(input.tags ?? []),
    gender: input.gender ?? null,
    ageGroup: input.ageGroup?.trim() || null,
    sizeChartId: input.sizeChartId || null,
    optionNames: input.optionNames.map((n) => n.trim()),
    optionValues: input.optionValues,
    seoTitle: input.seoTitle?.trim() || null,
    seoDescription: input.seoDescription?.trim() || null,
    hsCode: input.hsCode?.trim() || null,
    scheduledPublishAt,
  };
}

async function writeAudit(
  tx: Tx,
  actor: Actor,
  action: string,
  entity: string,
  entityId: string,
  before: unknown,
  after: unknown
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

/* ------------------------------------------------------------------ */
/* Products                                                            */
/* ------------------------------------------------------------------ */

export async function createProduct(
  input: ProductSaveInput,
  actor: Actor,
  opts: { allowActiveWithoutImages?: boolean } = {},
) {
  const errors = validateSaveInput(input, opts);
  if (errors.length > 0) throw new CatalogueValidationError(errors);
  const scheduledPublishAt =
    input.scheduledPublishAt && input.status !== "active" ? new Date(input.scheduledPublishAt) : null;
  return prisma.$transaction(async (tx) => {
    const dupes = await checkDuplicates(tx, input);
    if (dupes.length > 0) throw new CatalogueValidationError(dupes);
    const location = await getDefaultLocationTx(tx);
    const product = await tx.product.create({
      data: {
        ...productData(input, scheduledPublishAt),
        publishedAt: input.status === "active" ? new Date() : null,
      },
    });
    await syncVariants(tx, product.id, input.variants, location.id, []);
    await syncImages(tx, product.id, input.images, []);
    await writeAudit(tx, actor, "product.create", "Product", product.id, null, {
      title: product.title,
      handle: product.handle,
      status: product.status,
      variantCount: input.variants.length,
    });
    return product;
  });
}

export async function updateProduct(
  id: string,
  input: ProductSaveInput,
  actor: Actor,
  expectedVersion: number,
  opts: { allowActiveWithoutImages?: boolean } = {},
) {
  const errors = validateSaveInput(input, opts);
  if (errors.length > 0) throw new CatalogueValidationError(errors);
  const scheduledPublishAt =
    input.scheduledPublishAt && input.status !== "active" ? new Date(input.scheduledPublishAt) : null;
  return prisma.$transaction(async (tx) => {
    const current = await tx.product.findUnique({
      where: { id },
      include: { variants: { include: { inventory: true, orderLines: { select: { id: true } } } }, images: true },
    });
    if (!current) throw new CatalogueValidationError([`Product not found: ${id}`]);
    if (current.version !== expectedVersion) {
      throw new VersionConflictError(current.version, current.updatedAt);
    }
    const dupes = await checkDuplicates(tx, input, id);
    if (dupes.length > 0) throw new CatalogueValidationError(dupes);

    const before = {
      title: current.title,
      status: current.status,
      priceBySku: Object.fromEntries(current.variants.map((v) => [v.sku, v.pricePaisa])),
      stockBySku: Object.fromEntries(
        current.variants.map((v) => [v.sku, v.inventory.reduce((n, l) => n + l.onHand, 0)])
      ),
    };
    const wasDraft = current.status !== "active";
    const location = await getDefaultLocationTx(tx);
    let updated;
    try {
      updated = await tx.product.update({
        where: { id, version: expectedVersion },
        data: {
          ...productData(input, scheduledPublishAt),
          // First publish stamps publishedAt; later edits leave it alone.
          ...(wasDraft && input.status === "active" ? { publishedAt: new Date() } : {}),
          version: { increment: 1 },
        },
      });
    } catch (e) {
      // Lost the race: another save bumped the version between read and write.
      if (e instanceof Error && "code" in e && (e as { code?: string }).code === "P2025") {
        const fresh = await tx.product.findUnique({ where: { id }, select: { version: true, updatedAt: true } });
        throw new VersionConflictError(fresh?.version ?? current.version, fresh?.updatedAt ?? current.updatedAt);
      }
      throw e;
    }

    const priceChanges: Array<{ sku: string; before: number; after: number }> = [];
    const stockChanges: Array<{ sku: string; before: number; after: number }> = [];
    for (const v of input.variants) {
      const prev = current.variants.find((c) => c.variantKey === v.variantKey);
      if (prev) {
        if (prev.pricePaisa !== v.pricePaisa) priceChanges.push({ sku: v.sku, before: prev.pricePaisa, after: v.pricePaisa });
        const prevStock = prev.inventory.reduce((n, l) => n + l.onHand, 0);
        if (prevStock !== v.stock) stockChanges.push({ sku: v.sku, before: prevStock, after: v.stock });
      }
    }
    await syncVariants(tx, id, input.variants, location.id, current.variants);
    await syncImages(tx, id, input.images, current.images);

    await writeAudit(tx, actor, "product.update", "Product", id, before, {
      title: updated.title,
      status: updated.status,
      version: updated.version,
    });
    if (wasDraft && updated.status === "active") {
      await writeAudit(tx, actor, "product.publish", "Product", id, { status: current.status }, { status: "active" });
    }
    for (const pc of priceChanges) {
      await writeAudit(tx, actor, "price.change", "Variant", pc.sku, { pricePaisa: pc.before }, { pricePaisa: pc.after });
    }
    for (const sc of stockChanges) {
      await writeAudit(tx, actor, "stock.adjust", "Variant", sc.sku, { onHand: sc.before }, { onHand: sc.after, reason: "correction", source: "product form" });
    }
    return updated;
  });
}

async function getDefaultLocationTx(tx: Tx) {
  return tx.location.upsert({
    where: { name: "Main Warehouse" },
    update: {},
    create: { id: "loc-main", name: "Main Warehouse", address: "Dhaka, Bangladesh", isDefault: true },
  });
}

type ExistingVariant = {
  id: string;
  variantKey: string;
  orderLines: Array<{ id: string }>;
};

/** Create/update/delete variant rows + their inventory levels. */
async function syncVariants(
  tx: Tx,
  productId: string,
  rows: VariantRowInput[],
  locationId: string,
  existing: ExistingVariant[]
) {
  const keepIds = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const prev = existing.find((e) => e.variantKey === row.variantKey);
    const data = {
      sku: row.sku.trim(),
      optionValues: row.optionValues,
      variantKey: row.variantKey,
      pricePaisa: row.pricePaisa,
      compareAtPaisa: row.compareAtPaisa ?? null,
      costPaisa: row.costPaisa ?? null,
      barcode: row.barcode?.trim() || null,
      weightGrams: row.weightGrams,
      lengthCm: row.lengthCm ?? null,
      widthCm: row.widthCm ?? null,
      heightCm: row.heightCm ?? null,
      requiresShipping: row.requiresShipping ?? true,
      taxable: row.taxable ?? true,
      imageIds: row.imageIds ?? [],
      position: row.position ?? i,
      status: row.status ?? "active",
    };
    let variantId: string;
    if (prev) {
      variantId = prev.id;
      await tx.variant.update({ where: { id: prev.id }, data });
    } else {
      const created = await tx.variant.create({ data: { ...data, productId } });
      variantId = created.id;
    }
    keepIds.add(variantId);
    // Batch imports (§6.2) carry per-variant locations; the product form
    // uses the default location for every row.
    const rowLocationId = row.locationId ?? locationId;
    await tx.inventoryLevel.upsert({
      where: { variantId_locationId: { variantId, locationId: rowLocationId } },
      update: { onHand: row.stock },
      create: { variantId, locationId: rowLocationId, onHand: row.stock, reserved: 0, lowStockThreshold: 2, trackInventory: true, allowBackorder: false },
    });
  }
  // Rows removed from the grid: delete only when no orders reference them,
  // otherwise archive (spec §5.2).
  for (const prev of existing) {
    if (keepIds.has(prev.id)) continue;
    if (prev.orderLines.length > 0) {
      await tx.variant.update({ where: { id: prev.id }, data: { status: "archived" } });
    } else {
      await tx.variant.delete({ where: { id: prev.id } });
    }
  }
}

type ExistingImage = { id: string };

async function syncImages(tx: Tx, productId: string, rows: ImageRowInput[], existing: ExistingImage[]) {
  const keepIds = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const data = {
      url: row.url,
      altText: row.altText.trim(),
      width: row.width,
      height: row.height,
      fileSize: row.fileSize,
      sortOrder: row.sortOrder ?? i,
      variantIds: row.variantIds ?? [],
    };
    if (row.id && existing.some((e) => e.id === row.id)) {
      keepIds.add(row.id);
      await tx.image.update({ where: { id: row.id }, data });
    } else {
      const created = await tx.image.create({ data: { ...data, productId } });
      keepIds.add(created.id);
    }
  }
  for (const prev of existing) {
    if (!keepIds.has(prev.id)) await tx.image.delete({ where: { id: prev.id } });
  }
}

export async function publishProduct(id: string, actor: Actor, at?: Date | null) {
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findUnique({
      where: { id },
      include: { variants: true, images: true },
    });
    if (!product) throw new CatalogueValidationError([`Product not found: ${id}`]);
    if (at && at.getTime() > Date.now()) {
      // Schedule: stays a draft until the scheduled time (see applyScheduledPublishes).
      const updated = await tx.product.update({
        where: { id },
        data: { scheduledPublishAt: at, version: { increment: 1 } },
      });
      await writeAudit(tx, actor, "product.publish", "Product", id, { status: product.status }, { status: "draft", scheduledPublishAt: at.toISOString() });
      return updated;
    }
    const errors = validatePublishable({
      imageCount: product.images.length,
      variants: product.variants.map((v) => ({ status: v.status, sku: v.sku, pricePaisa: v.pricePaisa, weightGrams: v.weightGrams })),
    });
    if (errors.length > 0) throw new CatalogueValidationError(errors);
    const updated = await tx.product.update({
      where: { id },
      data: { status: "active", publishedAt: new Date(), scheduledPublishAt: null, version: { increment: 1 } },
    });
    await writeAudit(tx, actor, "product.publish", "Product", id, { status: product.status }, { status: "active" });
    return updated;
  });
}

/** Flip scheduled drafts whose time has come (called from admin / a future cron). */
export async function applyScheduledPublishes(actor: Actor): Promise<number> {
  const due = await prisma.product.findMany({
    where: { status: "draft", isDeleted: false, scheduledPublishAt: { lte: new Date() } },
    include: { variants: true, images: true },
  });
  let flipped = 0;
  for (const p of due) {
    const errors = validatePublishable({
      imageCount: p.images.length,
      variants: p.variants.map((v) => ({ status: v.status, sku: v.sku, pricePaisa: v.pricePaisa, weightGrams: v.weightGrams })),
    });
    if (errors.length > 0) continue; // stays draft; admin sees the publish errors
    await prisma.$transaction(async (tx) => {
      await tx.product.update({
        where: { id: p.id },
        data: { status: "active", publishedAt: new Date(), scheduledPublishAt: null, version: { increment: 1 } },
      });
      await writeAudit(tx, actor, "product.publish", "Product", p.id, { status: "draft" }, { status: "active", scheduled: true });
    });
    flipped++;
  }
  return flipped;
}

export async function deleteProduct(id: string, actor: Actor) {
  const product = await prisma.product.findUnique({ where: { id } });
  if (!product) throw new CatalogueValidationError([`Product not found: ${id}`]);
  const updated = await prisma.product.update({
    where: { id },
    data: { isDeleted: true, deletedAt: new Date(), status: "archived", version: { increment: 1 } },
  });
  await writeAudit(prisma, actor, "product.delete", "Product", id, { title: product.title, status: product.status }, { isDeleted: true });
  return updated;
}

export async function restoreProduct(id: string, actor: Actor) {
  const product = await prisma.product.findUnique({ where: { id } });
  if (!product || !product.isDeleted) throw new CatalogueValidationError([`Product not found or not deleted: ${id}`]);
  if (product.deletedAt && Date.now() - product.deletedAt.getTime() > 30 * 24 * 60 * 60 * 1000) {
    throw new CatalogueValidationError(["This product was deleted more than 30 days ago and can no longer be restored"]);
  }
  const updated = await prisma.product.update({
    where: { id },
    data: { isDeleted: false, deletedAt: null, status: "draft", version: { increment: 1 } },
  });
  await writeAudit(prisma, actor, "product.update", "Product", id, { isDeleted: true }, { isDeleted: false, status: "draft" });
  return updated;
}

export async function duplicateProduct(id: string, actor: Actor) {
  const source = await prisma.product.findUnique({
    where: { id },
    include: { variants: { include: { inventory: true } }, images: true },
  });
  if (!source) throw new CatalogueValidationError([`Product not found: ${id}`]);
  const location = await getDefaultLocation();
  const baseHandle = handleize(`${source.handle}-copy`);
  const existingHandles = new Set(
    (await prisma.product.findMany({ where: { handle: { startsWith: baseHandle } }, select: { handle: true } })).map((p) => p.handle)
  );
  let handle = baseHandle;
  let n = 2;
  while (existingHandles.has(handle)) handle = `${baseHandle}-${n++}`;
  return prisma.$transaction(async (tx) => {
    const copy = await tx.product.create({
      data: {
        handle,
        title: `${source.title} (copy)`,
        description: source.description,
        status: "draft",
        brand: source.brand,
        vendor: source.vendor,
        categoryId: source.categoryId,
        productType: source.productType,
        tags: source.tags,
        gender: source.gender,
        ageGroup: source.ageGroup,
        sizeChartId: source.sizeChartId,
        optionNames: source.optionNames,
        optionValues: source.optionValues as Prisma.InputJsonValue,
        seoTitle: source.seoTitle,
        seoDescription: source.seoDescription,
        hsCode: source.hsCode,
      },
    });
    for (const v of source.variants) {
      const sku = `${v.sku}-COPY`.slice(0, 64);
      const created = await tx.variant.create({
        data: {
          productId: copy.id,
          sku,
          optionValues: v.optionValues as Prisma.InputJsonValue,
          variantKey: v.variantKey,
          pricePaisa: v.pricePaisa,
          compareAtPaisa: v.compareAtPaisa,
          costPaisa: v.costPaisa,
          barcode: null, // barcodes must be re-set by the admin (must stay unique)
          weightGrams: v.weightGrams,
          lengthCm: v.lengthCm,
          widthCm: v.widthCm,
          heightCm: v.heightCm,
          requiresShipping: v.requiresShipping,
          taxable: v.taxable,
          imageIds: [],
          position: v.position,
          status: "active",
        },
      });
      const stock = v.inventory.reduce((sum, l) => sum + l.onHand, 0);
      await tx.inventoryLevel.create({
        data: { variantId: created.id, locationId: location.id, onHand: stock, reserved: 0, lowStockThreshold: 2 },
      });
    }
    for (const img of source.images) {
      await tx.image.create({
        data: {
          productId: copy.id,
          url: img.url,
          altText: img.altText,
          width: img.width,
          height: img.height,
          fileSize: img.fileSize,
          sortOrder: img.sortOrder,
        },
      });
    }
    await writeAudit(tx, actor, "product.create", "Product", copy.id, { duplicatedFrom: source.id }, { title: copy.title, handle: copy.handle });
    return copy;
  });
}

/* ------------------------------------------------------------------ */
/* Bulk actions (§6.3)                                                 */
/* ------------------------------------------------------------------ */

export type BulkOp =
  | { type: "setStatus"; status: "draft" | "active" | "archived" }
  | { type: "addTags"; tags: string[] }
  | { type: "removeTags"; tags: string[] }
  | { type: "assignCollection"; collectionId: string }
  | { type: "assignSizeChart"; sizeChartId: string | null }
  | { type: "priceChange"; mode: "percent" | "fixed"; direction: "increase" | "decrease"; value: number }
  | { type: "archive" }
  | { type: "delete" };

export interface PricePreviewRow {
  productId: string;
  sku: string;
  oldPaisa: number;
  newPaisa: number;
}

export function applyPriceChange(oldPaisa: number, op: Extract<BulkOp, { type: "priceChange" }>): number {
  let next: number;
  if (op.mode === "percent") {
    const delta = Math.round((oldPaisa * op.value) / 100);
    next = op.direction === "increase" ? oldPaisa + delta : oldPaisa - delta;
  } else {
    const delta = Math.round(op.value * 100);
    next = op.direction === "increase" ? oldPaisa + delta : oldPaisa - delta;
  }
  return Math.max(1, next); // price must stay > 0
}

/** Preview a bulk price change without applying it (spec §6.3). */
export async function previewBulkPriceChange(
  productIds: string[],
  op: Extract<BulkOp, { type: "priceChange" }>
): Promise<PricePreviewRow[]> {
  const variants = await prisma.variant.findMany({
    where: { productId: { in: productIds } },
    select: { productId: true, sku: true, pricePaisa: true },
    orderBy: { sku: "asc" },
  });
  return variants.map((v) => ({ productId: v.productId, sku: v.sku, oldPaisa: v.pricePaisa, newPaisa: applyPriceChange(v.pricePaisa, op) }));
}

export async function bulkProducts(productIds: string[], op: BulkOp, actor: Actor): Promise<{ updated: number }> {
  if (productIds.length === 0) throw new CatalogueValidationError(["Select at least one product"]);
  return prisma.$transaction(async (tx) => {
    let updated = 0;
    if (op.type === "setStatus") {
      if (op.status === "active") {
        // Publish rules apply per product.
        for (const id of productIds) {
          const p = await tx.product.findUnique({ where: { id }, include: { variants: true, images: true } });
          if (!p) continue;
          const errors = validatePublishable({
            imageCount: p.images.length,
            variants: p.variants.map((v) => ({ status: v.status, sku: v.sku, pricePaisa: v.pricePaisa, weightGrams: v.weightGrams })),
          });
          if (errors.length > 0) {
            throw new CatalogueValidationError([`Cannot publish "${p.title}": ${errors.join("; ")}`]);
          }
          await tx.product.update({ where: { id }, data: { status: "active", publishedAt: new Date(), version: { increment: 1 } } });
          updated++;
        }
      } else {
        const r = await tx.product.updateMany({ where: { id: { in: productIds } }, data: { status: op.status, version: { increment: 1 } } });
        updated = r.count;
      }
    } else if (op.type === "addTags" || op.type === "removeTags") {
      const tags = normalizeTags(op.tags);
      for (const id of productIds) {
        const p = await tx.product.findUnique({ where: { id }, select: { tags: true } });
        if (!p) continue;
        const next =
          op.type === "addTags"
            ? normalizeTags([...p.tags, ...tags]).slice(0, MAX_TAGS)
            : p.tags.filter((t) => !tags.includes(t));
        await tx.product.update({ where: { id }, data: { tags: next, version: { increment: 1 } } });
        updated++;
      }
    } else if (op.type === "assignCollection") {
      const collection = await tx.collection.findUnique({ where: { id: op.collectionId } });
      if (!collection || collection.kind !== "manual") {
        throw new CatalogueValidationError(["Bulk assign only works for manual collections"]);
      }
      const merged = Array.from(new Set([...collection.productIds, ...productIds]));
      await tx.collection.update({ where: { id: op.collectionId }, data: { productIds: merged } });
      updated = productIds.length;
    } else if (op.type === "assignSizeChart") {
      const r = await tx.product.updateMany({ where: { id: { in: productIds } }, data: { sizeChartId: op.sizeChartId, version: { increment: 1 } } });
      updated = r.count;
    } else if (op.type === "priceChange") {
      const variants = await tx.variant.findMany({ where: { productId: { in: productIds } } });
      for (const v of variants) {
        const next = applyPriceChange(v.pricePaisa, op);
        await tx.variant.update({ where: { id: v.id }, data: { pricePaisa: next } });
        await writeAudit(tx, actor, "price.change", "Variant", v.sku, { pricePaisa: v.pricePaisa }, { pricePaisa: next, bulk: true });
        updated++;
      }
    } else if (op.type === "archive") {
      const r = await tx.product.updateMany({ where: { id: { in: productIds } }, data: { status: "archived", version: { increment: 1 } } });
      updated = r.count;
    } else if (op.type === "delete") {
      const r = await tx.product.updateMany({
        where: { id: { in: productIds } },
        data: { isDeleted: true, deletedAt: new Date(), status: "archived", version: { increment: 1 } },
      });
      updated = r.count;
    }
    await writeAudit(tx, actor, "product.update", "Product", productIds.join(","), { bulk: op.type, count: productIds.length }, { updated });
    return { updated };
  });
}

/* ------------------------------------------------------------------ */
/* Categories (§5.1: hierarchical, up to 4 levels)                     */
/* ------------------------------------------------------------------ */

export async function categoryDepth(categoryId: string | null): Promise<number> {
  if (!categoryId) return 0;
  let depth = 1;
  let current = await prisma.category.findUnique({ where: { id: categoryId }, select: { parentId: true } });
  while (current?.parentId) {
    depth++;
    current = await prisma.category.findUnique({ where: { id: current.parentId }, select: { parentId: true } });
  }
  return depth;
}

export async function createCategory(input: { name: string; slug?: string; description?: string; parentId?: string | null; imageUrl?: string }, actor: Actor) {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 100) throw new CatalogueValidationError(["Category name must be 2 to 100 characters"]);
  const slug = handleize(input.slug?.trim() || name);
  if (validateHandle(slug) !== null) throw new CatalogueValidationError([`Invalid category slug: ${slug}`]);
  const parentDepth = await categoryDepth(input.parentId ?? null);
  if (parentDepth >= 4) throw new CatalogueValidationError(["Categories can be at most 4 levels deep"]);
  const existing = await prisma.category.findUnique({ where: { slug } });
  if (existing) throw new CatalogueValidationError([`Category slug "${slug}" is already used by "${existing.name}"`]);
  const created = await prisma.category.create({
    data: { name, slug, description: input.description?.trim() || null, parentId: input.parentId || null, imageUrl: input.imageUrl || null },
  });
  await writeAudit(prisma, actor, "product.update", "Category", created.id, null, { name, slug });
  return created;
}

export async function updateCategory(id: string, input: { name?: string; description?: string; parentId?: string | null }, actor: Actor) {
  const current = await prisma.category.findUnique({ where: { id } });
  if (!current) throw new CatalogueValidationError([`Category not found: ${id}`]);
  if (input.parentId === id) throw new CatalogueValidationError(["A category cannot be its own parent"]);
  if (input.parentId) {
    const parentDepth = await categoryDepth(input.parentId);
    if (parentDepth >= 4) throw new CatalogueValidationError(["Categories can be at most 4 levels deep"]);
    // Prevent cycles: the new parent must not be a descendant of this category.
    let cursor: string | null = input.parentId;
    while (cursor) {
      if (cursor === id) throw new CatalogueValidationError(["A category cannot be moved under one of its own subcategories"]);
      const row: { parentId: string | null } | null = await prisma.category.findUnique({ where: { id: cursor }, select: { parentId: true } });
      cursor = row?.parentId ?? null;
    }
  }
  const updated = await prisma.category.update({
    where: { id },
    data: {
      name: input.name?.trim() || current.name,
      description: input.description?.trim() ?? current.description,
      parentId: input.parentId === undefined ? current.parentId : input.parentId,
    },
  });
  await writeAudit(prisma, actor, "product.update", "Category", id, { name: current.name }, { name: updated.name });
  return updated;
}

export async function deleteCategory(id: string, actor: Actor) {
  const category = await prisma.category.findUnique({ where: { id } });
  if (!category) throw new CatalogueValidationError([`Category not found: ${id}`]);
  const children = await prisma.category.findMany({ where: { parentId: id }, select: { name: true } });
  if (children.length > 0) {
    throw new CatalogueValidationError([
      `Cannot delete "${category.name}": move or delete its subcategories first (${children.map((c) => c.name).join(", ")})`,
    ]);
  }
  const products = await prisma.product.findMany({ where: { categoryId: id, isDeleted: false }, select: { title: true } });
  if (products.length > 0) {
    throw new CatalogueValidationError([
      `Cannot delete "${category.name}": ${products.length} product(s) use it (${products.slice(0, 3).map((p) => p.title).join(", ")}${products.length > 3 ? ", …" : ""}). Move the products first.`,
    ]);
  }
  await prisma.category.delete({ where: { id } });
  await writeAudit(prisma, actor, "product.delete", "Category", id, { name: category.name }, null);
}

/* ------------------------------------------------------------------ */
/* Collections                                                         */
/* ------------------------------------------------------------------ */

export async function createCollection(
  input: { title: string; handle?: string; kind: "manual" | "automated"; rules?: unknown; productIds?: string[] },
  actor: Actor
) {
  const title = input.title.trim();
  if (title.length < 2 || title.length > 100) throw new CatalogueValidationError(["Collection title must be 2 to 100 characters"]);
  const handle = handleize(input.handle?.trim() || title);
  if (validateHandle(handle) !== null) throw new CatalogueValidationError([`Invalid collection handle: ${handle}`]);
  const existing = await prisma.collection.findUnique({ where: { handle } });
  if (existing) throw new CatalogueValidationError([`Collection handle "${handle}" is already used by "${existing.title}"`]);
  if (input.kind === "automated") {
    const err = validateCollectionRules(input.rules as never);
    if (err) throw new CatalogueValidationError([err]);
  }
  const created = await prisma.collection.create({
    data: {
      title,
      handle,
      kind: input.kind,
      rules: (input.kind === "automated" ? input.rules ?? {} : {}) as Prisma.InputJsonValue,
      productIds: input.kind === "manual" ? input.productIds ?? [] : [],
    },
  });
  await writeAudit(prisma, actor, "product.update", "Collection", created.id, null, { title, handle, kind: input.kind });
  return created;
}

export async function updateCollection(
  id: string,
  input: { title?: string; kind?: "manual" | "automated"; rules?: unknown; productIds?: string[] },
  actor: Actor
) {
  const current = await prisma.collection.findUnique({ where: { id } });
  if (!current) throw new CatalogueValidationError([`Collection not found: ${id}`]);
  const kind = input.kind ?? current.kind;
  if (kind === "automated") {
    const err = validateCollectionRules((input.rules ?? current.rules) as never);
    if (err) throw new CatalogueValidationError([err]);
  }
  const updated = await prisma.collection.update({
    where: { id },
    data: {
      title: input.title?.trim() || current.title,
      kind,
      rules: (kind === "automated" ? (input.rules ?? current.rules ?? {}) : {}) as Prisma.InputJsonValue,
      productIds: kind === "manual" ? (input.productIds ?? current.productIds) : [],
    },
  });
  await writeAudit(prisma, actor, "product.update", "Collection", id, { title: current.title }, { title: updated.title });
  return updated;
}

export async function deleteCollection(id: string, actor: Actor) {
  const current = await prisma.collection.findUnique({ where: { id } });
  if (!current) throw new CatalogueValidationError([`Collection not found: ${id}`]);
  await prisma.collection.delete({ where: { id } });
  await writeAudit(prisma, actor, "product.delete", "Collection", id, { title: current.title }, null);
}

export interface CollectionProductSnapshot {
  id: string;
  title: string;
  handle: string;
  tags: string[];
  minPricePaisa: number;
  hasCompareAt: boolean;
  category: string | null;
  brand: string | null;
  productType: string | null;
  gender: string | null;
  status: string;
}

/** Products belonging to a collection: hand-picked IDs, or rule-matched. */
export async function collectionProducts(collectionId: string): Promise<CollectionProductSnapshot[]> {
  const collection = await prisma.collection.findUnique({ where: { id: collectionId } });
  if (!collection) throw new CatalogueValidationError([`Collection not found: ${collectionId}`]);
  const products = await prisma.product.findMany({
    where: { status: "active", isDeleted: false },
    include: { variants: { select: { pricePaisa: true, compareAtPaisa: true } }, category: true },
  });
  const snapshots: CollectionProductSnapshot[] = products.map((p) => ({
    id: p.id,
    title: p.title,
    handle: p.handle,
    tags: p.tags,
    minPricePaisa: p.variants.length ? Math.min(...p.variants.map((v) => v.pricePaisa)) : 0,
    hasCompareAt: p.variants.some((v) => v.compareAtPaisa != null && v.compareAtPaisa > v.pricePaisa),
    category: p.category?.slug ?? null,
    brand: p.brand,
    productType: p.productType,
    gender: p.gender,
    status: p.status,
  }));
  if (collection.kind === "manual") {
    const wanted = new Set(collection.productIds);
    return snapshots.filter((s) => wanted.has(s.id));
  }
  return snapshots.filter((s) => matchesCollectionRules(s as RuleProduct, collection.rules as never));
}

/* ------------------------------------------------------------------ */
/* Inventory (§9)                                                      */
/* ------------------------------------------------------------------ */

/**
 * Inline variant edit for the products list (§6.3): change a single
 * variant's price and/or total stock and/or status. Stock is set on the
 * default location (the list shows total stock). Writes price.change /
 * stock.adjust audit entries and bumps the product version. Returns the
 * previous values so the UI can offer undo.
 */
export async function updateVariantInline(
  productId: string,
  variantId: string,
  patch: { pricePaisa?: number; stock?: number; status?: "active" | "archived" },
  actor: Actor,
): Promise<{ pricePaisa: number; stock: number; status: string }> {
  if (patch.pricePaisa !== undefined) {
    const priceError = validatePrice(patch.pricePaisa);
    if (priceError) throw new CatalogueValidationError([priceError]);
  }
  if (patch.stock !== undefined && (!Number.isInteger(patch.stock) || patch.stock < 0 || patch.stock > 1_000_000)) {
    throw new CatalogueValidationError(["Stock must be a whole number from 0 to 1,000,000"]);
  }
  return prisma.$transaction(async (tx) => {
    const variant = await tx.variant.findUnique({
      where: { id: variantId },
      include: { inventory: true, product: { select: { id: true, version: true } } },
    });
    if (!variant || variant.productId !== productId) {
      throw new CatalogueValidationError(["Variant not found"]);
    }
    const before = {
      pricePaisa: variant.pricePaisa,
      stock: variant.inventory.reduce((n, l) => n + l.onHand, 0),
      status: variant.status,
    };
    const data: { pricePaisa?: number; status?: "active" | "archived" } = {};
    if (patch.pricePaisa !== undefined) data.pricePaisa = patch.pricePaisa;
    if (patch.status !== undefined) data.status = patch.status;
    if (Object.keys(data).length > 0) {
      await tx.variant.update({ where: { id: variantId }, data });
    }
    if (patch.stock !== undefined) {
      const location = await getDefaultLocationTx(tx);
      await tx.inventoryLevel.upsert({
        where: { variantId_locationId: { variantId, locationId: location.id } },
        update: { onHand: patch.stock },
        create: { variantId, locationId: location.id, onHand: patch.stock, reserved: 0, lowStockThreshold: 2, trackInventory: true, allowBackorder: false },
      });
    }
    await tx.product.update({ where: { id: productId }, data: { version: { increment: 1 } } });
    if (patch.pricePaisa !== undefined && patch.pricePaisa !== before.pricePaisa) {
      await writeAudit(tx, actor, "price.change", "Variant", variant.sku, { pricePaisa: before.pricePaisa }, { pricePaisa: patch.pricePaisa });
    }
    if (patch.stock !== undefined && patch.stock !== before.stock) {
      await writeAudit(tx, actor, "stock.adjust", "Variant", variant.sku, { onHand: before.stock }, { onHand: patch.stock, reason: "correction", source: "products list" });
    }
    return before;
  });
}

/**
 * Attach one downloaded image to a product (batch image job, §6.2).
 * Clears the "image missing" flag — a successful download proves the
 * product has images again.
 */
export async function attachImageToProduct(
  productId: string,
  image: ImageRowInput,
  actor: Actor,
): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: productId }, select: { id: true, images: true } });
    if (!product) throw new CatalogueValidationError([`Product not found: ${productId}`]);
    const created = await tx.image.create({
      data: {
        productId,
        url: image.url,
        altText: image.altText,
        width: image.width,
        height: image.height,
        fileSize: image.fileSize,
        sortOrder: product.images.length,
        variantIds: image.variantIds ?? [],
      },
    });
    if (product.images.length === 0) {
      await tx.product.update({ where: { id: productId }, data: { imageMissing: false } });
    }
    await writeAudit(tx, actor, "import.images", "Product", productId, null, { imageId: created.id, url: image.url });
    return created.id;
  });
}

/** Set (or clear) the "image missing" flag; optionally flip Active → draft. */
export async function setProductImageMissing(
  productId: string,
  missing: boolean,
  actor: Actor,
  opts: { draftWhenMissing?: boolean } = {},
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const product = await tx.product.findUnique({
      where: { id: productId },
      select: { id: true, status: true, images: true },
    });
    if (!product) throw new CatalogueValidationError([`Product not found: ${productId}`]);
    const data: { imageMissing: boolean; status?: "draft" } = { imageMissing: missing };
    if (missing && opts.draftWhenMissing && product.status === "active" && product.images.length === 0) {
      data.status = "draft";
    }
    await tx.product.update({ where: { id: productId }, data });
    await writeAudit(tx, actor, "import.images", "Product", productId, { imageMissing: !missing }, { imageMissing: missing, ...(data.status ? { status: data.status } : {}) });
  });
}

export async function listInventory(locationId?: string) {
  const location = locationId
    ? await prisma.location.findUnique({ where: { id: locationId } })
    : await getDefaultLocation();
  if (!location) throw new CatalogueValidationError(["Location not found"]);
  const levels = await prisma.inventoryLevel.findMany({
    where: { locationId: location.id },
    include: { variant: { include: { product: { select: { title: true, handle: true } } } } },
    orderBy: { variant: { sku: "asc" } },
  });
  return { location, levels };
}

export async function adjustInventory(input: {
  variantId: string;
  locationId: string;
  delta: number;
  reason: StockAdjustReason;
  actor: Actor;
}) {
  if (!STOCK_ADJUST_REASONS.includes(input.reason)) {
    throw new CatalogueValidationError([`Stock adjustment needs a reason (${STOCK_ADJUST_REASONS.join(", ")})`]);
  }
  if (!Number.isInteger(input.delta) || input.delta === 0) {
    throw new CatalogueValidationError(["Stock adjustment must be a non-zero whole number"]);
  }
  return prisma.$transaction(async (tx) => {
    const level = await tx.inventoryLevel.findUnique({
      where: { variantId_locationId: { variantId: input.variantId, locationId: input.locationId } },
      include: { variant: { select: { sku: true } } },
    });
    if (!level) throw new CatalogueValidationError(["Inventory level not found for this variant and location"]);
    const next = level.onHand + input.delta;
    if (next < 0) {
      throw new CatalogueValidationError([
        `Cannot remove ${-input.delta} units: only ${level.onHand} on hand for SKU ${level.variant.sku}`,
      ]);
    }
    const updated = await tx.inventoryLevel.update({
      where: { id: level.id },
      data: { onHand: next },
    });
    await writeAudit(tx, input.actor, "stock.adjust", "InventoryLevel", level.id,
      { onHand: level.onHand, sku: level.variant.sku },
      { onHand: next, reason: input.reason });
    return updated;
  });
}

/* ------------------------------------------------------------------ */
/* Audit log (§4.3) — searchable, append-only                         */
/* ------------------------------------------------------------------ */

export async function listAudit(input: {
  action?: string;
  entity?: string;
  entityId?: string;
  userId?: string;
  from?: Date;
  to?: Date;
  page?: number;
  pageSize?: number;
}) {
  const { page = 1, pageSize = 50 } = input;
  const where: Prisma.AuditLogWhereInput = {};
  if (input.action) where.action = input.action;
  if (input.entity) where.entity = input.entity;
  if (input.entityId) where.entityId = input.entityId;
  if (input.userId) where.userId = input.userId;
  if (input.from || input.to) {
    where.createdAt = { ...(input.from ? { gte: input.from } : {}), ...(input.to ? { lte: input.to } : {}) };
  }
  const [items, total] = await Promise.all([
    prisma.auditLog.findMany({ where, include: { user: { select: { email: true, name: true } } }, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.auditLog.count({ where }),
  ]);
  return { items, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

/* ------------------------------------------------------------------ */
/* Variant grid helpers for the admin UI (§5.2)                        */
/* ------------------------------------------------------------------ */

/** Build the editable grid rows for a set of axes (client already has this
 *  in core; the server re-generates it so the grid can never be spoofed). */
export function buildVariantGrid(
  axes: Array<{ name: string; values: string[] }>,
  productCode: string,
  defaults: { pricePaisa: number; weightGrams: number; stock: number }
): VariantRowInput[] {
  const grid = generateVariantGrid(axes, productCode || "PROD");
  return grid.map((g, i) => ({
    variantKey: g.variantKey,
    optionValues: g.optionValues,
    sku: g.suggestedSku,
    pricePaisa: defaults.pricePaisa,
    compareAtPaisa: null,
    barcode: null,
    weightGrams: defaults.weightGrams,
    stock: defaults.stock,
    status: "active",
    position: i,
  }));
}
