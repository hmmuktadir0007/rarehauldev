/**
 * Discounts service — spec §11 + §15 (Phase 8).
 * The ONLY discount write path. Admin CRUD + the server-side
 * evaluation used by checkout (never trust the client) + usage
 * recording inside the order transaction.
 *
 * Usage limits are enforced twice: the evaluation counts usages to
 * decide whether a code is valid for pricing, and `recordDiscountUsage`
 * re-checks under a row lock (`SELECT … FOR UPDATE`) inside the order
 * transaction, so two simultaneous checkouts can never push a limit
 * past its cap. The lock check is authoritative — if it fails, the
 * whole order transaction rolls back with the spec's exact message.
 *
 * Dates are stored UTC; the admin enters them in Asia/Dhaka and the
 * server action converts them before they reach this service.
 * Money is integer paisa throughout.
 */
import { z } from "zod";
import { prisma } from "../prisma/client";
import type { Prisma } from "@prisma/client";
import {
  INVALID_CODE_MESSAGE,
  normalizeDiscountCode,
  validateDiscountCode,
  validateDiscount,
  applyDiscounts,
  type DiscountRule,
  type DiscountOrderSnapshot,
  type ApplyDiscountsResult,
} from "@ecommerce/core/discounts";
import { matchesCollectionRules, type RuleProduct } from "@ecommerce/core/collections";
import { getDiscountSettings } from "./settings";
import type { Actor } from "./catalogue";

export class DiscountValidationError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(errors.join(" "));
    this.name = "DiscountValidationError";
    this.errors = errors;
  }
}

/** Thrown (inside the order transaction) when a limit was hit after pricing. */
export class DiscountLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiscountLimitError";
  }
}

type Tx = Prisma.TransactionClient;

async function writeAudit(
  tx: Tx,
  actor: Actor | undefined,
  action: string,
  entityId: string,
  before: unknown,
  after: unknown
) {
  if (!actor) return;
  await tx.auditLog.create({
    data: {
      userId: actor.id,
      action,
      entity: "Discount",
      entityId,
      before: (before ?? null) as Prisma.InputJsonValue,
      after: (after ?? null) as Prisma.InputJsonValue,
    },
  });
}

/* ------------------------------------------------------------------ */
/* Input validation                                                    */
/* ------------------------------------------------------------------ */

export const discountInputSchema = z
  .object({
    code: z.string().trim().max(30).nullable().optional(),
    name: z.string().trim().min(2, "Name is required").max(100),
    description: z.string().trim().max(500).nullable().optional(),
    type: z.enum(["percentage", "fixed", "free_shipping", "buy_x_get_y"]),
    valueBps: z.number().int().min(1).max(10000).nullable().optional(),
    valuePaisa: z.number().int().min(1).max(100_000_000).nullable().optional(),
    buyQty: z.number().int().min(1).max(100).nullable().optional(),
    getQty: z.number().int().min(1).max(100).nullable().optional(),
    scope: z.enum(["order", "products", "collections", "variants"]),
    productIds: z.array(z.string().min(1)).max(1000).default([]),
    collectionIds: z.array(z.string().min(1)).max(1000).default([]),
    variantIds: z.array(z.string().min(1)).max(1000).default([]),
    minSubtotalPaisa: z.number().int().min(0).max(100_000_000).default(0),
    minQuantity: z.number().int().min(0).max(1000).default(0),
    customerGroup: z.string().trim().max(50).default("all"),
    firstOrderOnly: z.boolean().default(false),
    usageLimitTotal: z.number().int().min(1).max(1_000_000).nullable().optional(),
    usageLimitPerCustomer: z.number().int().min(1).max(1_000_000).nullable().optional(),
    startsAt: z.string().datetime().nullable().optional(),
    endsAt: z.string().datetime().nullable().optional(),
    isAutomatic: z.boolean().default(false),
    isActive: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    // Type-specific values.
    if (v.type === "percentage" && (v.valueBps == null || v.valueBps < 1)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["valueBps"], message: "A percentage discount needs a percentage (1–100%)" });
    }
    if (v.type === "fixed" && (v.valuePaisa == null || v.valuePaisa < 1)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["valuePaisa"], message: "A fixed-amount discount needs an amount" });
    }
    if (v.type === "buy_x_get_y" && (v.buyQty == null || v.getQty == null)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["buyQty"], message: "Buy X get Y needs both X and Y" });
    }
    // Codes: automatic discounts have no code; coded discounts need one.
    const code = (v.code ?? "").trim();
    if (v.isAutomatic && code !== "") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["code"], message: "An automatic discount has no code — clear the code or turn off automatic" });
    }
    if (!v.isAutomatic) {
      const checked = validateDiscountCode(code);
      if (!checked.ok) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["code"], message: checked.error ?? "Invalid code" });
      }
    }
    // Scope ids.
    if (v.scope === "products" && v.productIds.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["productIds"], message: "Choose at least one product for a product-scoped discount" });
    }
    if (v.scope === "collections" && v.collectionIds.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["collectionIds"], message: "Choose at least one collection for a collection-scoped discount" });
    }
    if (v.scope === "variants" && v.variantIds.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variantIds"], message: "Choose at least one variant for a variant-scoped discount" });
    }
    // Date range.
    if (v.startsAt && v.endsAt && new Date(v.endsAt) <= new Date(v.startsAt)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["endsAt"], message: "End must be after start" });
    }
  });

export type DiscountInput = z.infer<typeof discountInputSchema>;

function toRule(row: {
  id: string;
  code: string | null;
  name: string;
  type: string;
  valueBps: number | null;
  valuePaisa: number | null;
  buyQty: number | null;
  getQty: number | null;
  scope: string;
  productIds: string[];
  collectionIds: string[];
  variantIds: string[];
  minSubtotalPaisa: number;
  minQuantity: number;
  customerGroup: string;
  firstOrderOnly: boolean;
  usageLimitTotal: number | null;
  usageLimitPerCustomer: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
  isAutomatic: boolean;
  isActive: boolean;
}): DiscountRule {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    type: row.type as DiscountRule["type"],
    valueBps: row.valueBps,
    valuePaisa: row.valuePaisa,
    buyQty: row.buyQty,
    getQty: row.getQty,
    scope: row.scope as DiscountRule["scope"],
    productIds: row.productIds,
    collectionIds: row.collectionIds,
    variantIds: row.variantIds,
    minSubtotalPaisa: row.minSubtotalPaisa,
    minQuantity: row.minQuantity,
    customerGroup: row.customerGroup,
    firstOrderOnly: row.firstOrderOnly,
    usageLimitTotal: row.usageLimitTotal,
    usageLimitPerCustomer: row.usageLimitPerCustomer,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    isAutomatic: row.isAutomatic,
    isActive: row.isActive,
  };
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Error && "code" in e && (e as { code?: string }).code === "P2002";
}

/* ------------------------------------------------------------------ */
/* Admin CRUD                                                          */
/* ------------------------------------------------------------------ */

export interface DiscountListItem {
  id: string;
  code: string | null;
  name: string;
  type: string;
  scope: string;
  isAutomatic: boolean;
  isActive: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
  usageLimitTotal: number | null;
  usageCount: number;
  orderCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export async function listDiscounts(): Promise<DiscountListItem[]> {
  const rows = await prisma.discount.findMany({
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { usages: true, orders: true } } },
  });
  return rows.map((d) => ({
    id: d.id,
    code: d.code,
    name: d.name,
    type: d.type,
    scope: d.scope,
    isAutomatic: d.isAutomatic,
    isActive: d.isActive,
    startsAt: d.startsAt,
    endsAt: d.endsAt,
    usageLimitTotal: d.usageLimitTotal,
    usageCount: d._count.usages,
    orderCount: d._count.orders,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  }));
}

export async function getDiscount(id: string) {
  const row = await prisma.discount.findUnique({
    where: { id },
    include: { _count: { select: { usages: true, orders: true } } },
  });
  if (!row) return null;
  return { ...row, usageCount: row._count.usages, orderCount: row._count.orders };
}

export async function findDiscountByCode(code: string) {
  const normalized = normalizeDiscountCode(code);
  if (!normalized) return null;
  return prisma.discount.findUnique({ where: { codeNormalized: normalized } });
}

function inputToData(input: DiscountInput, actor: Actor) {
  const code = input.isAutomatic ? null : normalizeDiscountCode(input.code ?? "");
  return {
    code,
    codeNormalized: code,
    name: input.name,
    description: input.description ?? null,
    type: input.type,
    valueBps: input.type === "percentage" ? (input.valueBps ?? null) : null,
    valuePaisa: input.type === "fixed" ? (input.valuePaisa ?? null) : null,
    buyQty: input.type === "buy_x_get_y" ? (input.buyQty ?? null) : null,
    getQty: input.type === "buy_x_get_y" ? (input.getQty ?? null) : null,
    scope: input.scope,
    productIds: input.scope === "products" ? input.productIds : [],
    collectionIds: input.scope === "collections" ? input.collectionIds : [],
    variantIds: input.scope === "variants" ? input.variantIds : [],
    minSubtotalPaisa: input.minSubtotalPaisa,
    minQuantity: input.minQuantity,
    customerGroup: input.customerGroup || "all",
    firstOrderOnly: input.firstOrderOnly,
    usageLimitTotal: input.usageLimitTotal ?? null,
    usageLimitPerCustomer: input.usageLimitPerCustomer ?? null,
    startsAt: input.startsAt ? new Date(input.startsAt) : null,
    endsAt: input.endsAt ? new Date(input.endsAt) : null,
    isAutomatic: input.isAutomatic,
    isActive: input.isActive,
    createdById: actor.id,
  };
}

export async function createDiscount(input: unknown, actor: Actor) {
  const parsed = discountInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new DiscountValidationError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const data = inputToData(parsed.data, actor);
  try {
    const created = await prisma.$transaction(async (tx) => {
      const row = await tx.discount.create({ data });
      await writeAudit(tx, actor, "discount.create", row.id, null, { code: row.code, name: row.name, type: row.type });
      return row;
    });
    return created;
  } catch (e) {
    if (isUniqueViolation(e)) {
      throw new DiscountValidationError([`Code "${data.code}" is already in use by another discount`]);
    }
    throw e;
  }
}

export async function updateDiscount(id: string, input: unknown, actor: Actor) {
  const parsed = discountInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new DiscountValidationError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const existing = await prisma.discount.findUnique({ where: { id } });
  if (!existing) throw new DiscountValidationError([`Discount not found: ${id}`]);
  const data = inputToData(parsed.data, actor);
  try {
    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.discount.update({ where: { id }, data: { ...data, createdById: existing.createdById } });
      await writeAudit(tx, actor, "discount.update", row.id, { code: existing.code, name: existing.name }, { code: row.code, name: row.name, type: row.type });
      return row;
    });
    return updated;
  } catch (e) {
    if (isUniqueViolation(e)) {
      throw new DiscountValidationError([`Code "${data.code}" is already in use by another discount`]);
    }
    throw e;
  }
}

export async function setDiscountActive(id: string, isActive: boolean, actor: Actor) {
  const existing = await prisma.discount.findUnique({ where: { id } });
  if (!existing) throw new DiscountValidationError([`Discount not found: ${id}`]);
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.discount.update({ where: { id }, data: { isActive } });
    await writeAudit(tx, actor, isActive ? "discount.enable" : "discount.disable", row.id, { isActive: existing.isActive }, { isActive });
    return row;
  });
  return updated;
}

/**
 * Delete a discount. Blocked while any order has used it — the usage
 * rows are the audit trail for what customers actually paid, so they
 * are never removed. Disable the discount instead (recorded in
 * DECISIONS.md). A never-used discount deletes cleanly.
 */
export async function deleteDiscount(id: string, actor: Actor) {
  const existing = await prisma.discount.findUnique({
    where: { id },
    include: { _count: { select: { usages: true } } },
  });
  if (!existing) throw new DiscountValidationError([`Discount not found: ${id}`]);
  if (existing._count.usages > 0) {
    throw new DiscountValidationError([
      `This discount has been used on ${existing._count.usages} order${existing._count.usages === 1 ? "" : "s"} — it cannot be deleted. Disable it instead.`,
    ]);
  }
  await prisma.$transaction(async (tx) => {
    await writeAudit(tx, actor, "discount.delete", id, { code: existing.code, name: existing.name }, null);
    await tx.discount.delete({ where: { id } });
  });
}

export interface DiscountUsageView {
  id: string;
  orderId: string;
  orderNumber: string | null;
  customerId: string | null;
  customerEmail: string | null;
  amountPaisa: number;
  createdAt: Date;
}

/** Usage history for one discount, newest first (admin usage view). */
export async function listDiscountUsage(discountId: string): Promise<DiscountUsageView[]> {
  const rows = await prisma.discountUsage.findMany({
    where: { discountId },
    include: { order: { select: { orderNumber: true } } },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((u) => ({
    id: u.id,
    orderId: u.orderId,
    orderNumber: u.order?.orderNumber ?? null,
    customerId: u.customerId,
    customerEmail: u.customerEmail,
    amountPaisa: u.amountPaisa,
    createdAt: u.createdAt,
  }));
}

/* ------------------------------------------------------------------ */
/* Checkout evaluation (server-side — never trust the client)          */
/* ------------------------------------------------------------------ */

export interface EvaluateLinesInput {
  variantId: string;
  productId: string;
  unitPricePaisa: number;
  quantity: number;
}

export interface EvaluateDiscountsInput {
  lines: EvaluateLinesInput[];
  shippingPaisa: number;
  customerId?: string | null;
  customerEmail?: string | null;
  customerGroup?: string | null;
  /** The code the customer entered, if any. */
  code?: string | null;
  now?: Date;
}

export interface EvaluateDiscountsResult {
  result: ApplyDiscountsResult;
  /** The code rule, when a code was applied (for the order record). */
  codeRule: DiscountRule | null;
  isFirstOrder: boolean;
}

/** Collection ids for each product id (manual membership + automated rules). */
async function collectionIdsForProducts(productIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>(productIds.map((id) => [id, []]));
  if (productIds.length === 0) return out;
  const [products, collections] = await Promise.all([
    prisma.product.findMany({
      where: { id: { in: productIds } },
      include: { variants: { select: { pricePaisa: true, compareAtPaisa: true } } },
    }),
    prisma.collection.findMany(),
  ]);
  const snapshots = new Map<string, RuleProduct>();
  for (const p of products) {
    const prices = p.variants.map((v) => v.pricePaisa);
    snapshots.set(p.id, {
      tags: p.tags,
      minPricePaisa: prices.length ? Math.min(...prices) : 0,
      hasCompareAt: p.variants.some((v) => v.compareAtPaisa != null && v.compareAtPaisa > v.pricePaisa),
      category: p.categoryId,
      brand: p.brand,
      productType: p.productType,
      gender: p.gender,
      status: p.status,
    });
  }
  // Manual collections carry product ids; automated ones carry rules.
  // The RuleProduct category is the category id here — the rule matcher
  // compares it against the rule's category value the same way.
  for (const c of collections) {
    if (c.kind === "manual") {
      for (const pid of c.productIds) {
        if (out.has(pid)) out.get(pid)!.push(c.id);
      }
    } else {
      for (const p of products) {
        const snap = snapshots.get(p.id);
        if (snap && matchesCollectionRules(snap, c.rules as never)) out.get(p.id)!.push(c.id);
      }
    }
  }
  return out;
}

async function usageCounts(
  db: Prisma.TransactionClient | typeof prisma,
  discountId: string,
  customerId: string | null | undefined,
  customerEmail: string | null | undefined
): Promise<{ total: number; perCustomer: number }> {
  const total = await db.discountUsage.count({ where: { discountId } });
  let perCustomer = 0;
  if (customerId || customerEmail) {
    const or: Prisma.DiscountUsageWhereInput[] = [];
    if (customerId) or.push({ customerId });
    if (customerEmail) or.push({ customerEmail });
    perCustomer = await db.discountUsage.count({ where: { discountId, OR: or } });
  }
  return { total, perCustomer };
}

async function isFirstOrderFor(
  db: Prisma.TransactionClient | typeof prisma,
  customerId: string | null | undefined,
  customerEmail: string | null | undefined
): Promise<boolean> {
  if (!customerId && !customerEmail) return true;
  const or: Prisma.OrderWhereInput[] = [];
  if (customerId) or.push({ customerId });
  if (customerEmail) or.push({ customer: { email: customerEmail } });
  const count = await db.order.count({ where: { OR: or } });
  return count === 0;
}

/**
 * Evaluate a code + automatic discounts against an order snapshot.
 * Throws DiscountValidationError with the spec's exact message when
 * the code is not valid for this order — the caller surfaces that
 * message unchanged (§15: no hints).
 */
export async function evaluateDiscountsForOrder(
  input: EvaluateDiscountsInput,
  tx?: Tx
): Promise<EvaluateDiscountsResult> {
  const db: Prisma.TransactionClient | typeof prisma = tx ?? prisma;
  const now = input.now ?? new Date();
  const settings = await getDiscountSettings();

  // Snapshot lines with collection membership for scope matching.
  const productIds = [...new Set(input.lines.map((l) => l.productId))];
  const collectionMap = await collectionIdsForProducts(productIds);
  const snapshot: DiscountOrderSnapshot = {
    lines: input.lines.map((l) => ({
      variantId: l.variantId,
      productId: l.productId,
      collectionIds: collectionMap.get(l.productId) ?? [],
      unitPricePaisa: l.unitPricePaisa,
      quantity: l.quantity,
    })),
    shippingPaisa: input.shippingPaisa,
    customerId: input.customerId ?? null,
    customerEmail: input.customerEmail ?? null,
    customerGroup: input.customerGroup ?? "all",
    isFirstOrder: await isFirstOrderFor(db, input.customerId, input.customerEmail),
    now,
  };

  let codeRule: DiscountRule | null = null;
  const codeDiscounts: DiscountRule[] = [];
  const code = (input.code ?? "").trim();
  if (code !== "") {
    const checked = validateDiscountCode(code);
    if (!checked.ok) throw new DiscountValidationError([INVALID_CODE_MESSAGE]);
    const row = await findDiscountByCode(checked.normalized!);
    if (!row || row.isAutomatic) throw new DiscountValidationError([INVALID_CODE_MESSAGE]);
    codeRule = toRule(row);
    const usage = await usageCounts(db, row.id, input.customerId, input.customerEmail);
    const valid = validateDiscount(codeRule, snapshot, usage);
    if (!valid.ok) throw new DiscountValidationError([INVALID_CODE_MESSAGE]);
    codeDiscounts.push(codeRule);
  }

  // Automatic discounts: active, no code, valid for this order.
  const autoRows = await db.discount.findMany({ where: { isAutomatic: true, isActive: true } });
  const automaticDiscounts: DiscountRule[] = [];
  for (const row of autoRows) {
    const rule = toRule(row);
    const usage = await usageCounts(db, row.id, input.customerId, input.customerEmail);
    if (validateDiscount(rule, snapshot, usage).ok) automaticDiscounts.push(rule);
  }

  const result = applyDiscounts({
    codeDiscounts,
    automaticDiscounts,
    snapshot,
    maxCodesPerOrder: settings.maxCodesPerOrder,
  });
  return { result, codeRule, isFirstOrder: snapshot.isFirstOrder };
}

/**
 * Record one discount's usage inside the order transaction, under a
 * row lock on the Discount — this is the authoritative limit check.
 * Also re-checks first-order-only against orders already placed by
 * this customer (excluding the order being created, which exists by
 * now inside the same transaction).
 */
export async function recordDiscountUsage(
  tx: Tx,
  input: {
    discountId: string;
    orderId: string;
    customerId: string | null;
    customerEmail: string | null;
    amountPaisa: number;
  }
): Promise<void> {
  // Serialize all checkouts using this discount: the count + insert
  // below cannot interleave with another checkout's.
  await tx.$executeRaw`SELECT 1 FROM "discounts" WHERE "id" = ${input.discountId} FOR UPDATE`;
  const discount = await tx.discount.findUnique({ where: { id: input.discountId } });
  if (!discount) throw new DiscountLimitError(`Discount not found: ${input.discountId}`);
  const usage = await usageCounts(tx, input.discountId, input.customerId, input.customerEmail);
  if (discount.usageLimitTotal != null && usage.total >= discount.usageLimitTotal) {
    throw new DiscountLimitError(INVALID_CODE_MESSAGE);
  }
  if (discount.usageLimitPerCustomer != null && usage.perCustomer >= discount.usageLimitPerCustomer) {
    throw new DiscountLimitError(INVALID_CODE_MESSAGE);
  }
  if (discount.firstOrderOnly) {
    const prior = await tx.order.count({
      where: {
        id: { not: input.orderId },
        OR: [
          ...(input.customerId ? [{ customerId: input.customerId } as Prisma.OrderWhereInput] : []),
          ...(input.customerEmail ? [{ customer: { email: input.customerEmail } } as Prisma.OrderWhereInput] : []),
        ],
      },
    });
    if (prior > 0) throw new DiscountLimitError(INVALID_CODE_MESSAGE);
  }
  await tx.discountUsage.create({
    data: {
      discountId: input.discountId,
      orderId: input.orderId,
      customerId: input.customerId,
      customerEmail: input.customerEmail,
      amountPaisa: input.amountPaisa,
    },
  });
}
