/**
 * Orders service — spec §9, §10, §12, §15 (Phase 6).
 * The ONLY order write path. Every function:
 *  - validates with Zod / core validators (never trusts the caller),
 *  - reserves stock with the conditional update (spec §9) inside the
 *    same transaction as the order, so a failed reservation fails the
 *    whole order with "Only N left",
 *  - writes OrderStatusHistory + audit entries for every status change,
 *  - is idempotent where the spec demands it (createOrder by
 *    idempotencyKey, confirmOrderPayment by idempotencyKey /
 *    gatewayReference, webhooks by transaction key).
 * Money is integer paisa throughout. Times are UTC in the DB,
 * Asia/Dhaka in the OrderView display fields.
 *
 * COD note: a COD order is confirmed at placement, so it gets NO
 * reservation expiry (the 15-minute expiry is for online payment only)
 * and may move pending_payment -> preparing. The reservation converts
 * to a sale when the cash is collected (confirmOrderPayment, gateway
 * "cod") or is released if the order is cancelled.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../prisma/client";
import type { Prisma, OrderStatus, PaymentStatus, Shipment, ReturnRequest } from "@prisma/client";
import {
  checkoutInputSchema,
  calcTotals,
  shippingQuote,
  formatOrderNumber,
  type ShippingRateInput,
} from "@ecommerce/core/checkout";
import { formatDhaka, dhakaLocalToUtc } from "@ecommerce/core/time";
import {
  getCheckoutSettings,
  getTaxSettings,
  getPaymentSettings,
  getZoneForDistrict,
  getStoreDetails,
} from "./settings";
import { getDefaultLocation } from "./catalogue";
import {
  reserveStock,
  releaseReservation,
  convertReservationToSale,
  restock as restockStock,
  checkLowStock,
} from "./inventory";
import { triggerNotification, type NotificationOrderContext } from "./notifications";
import { moveStoreCreditTx } from "./store-credit";
import { ensureInvoice } from "./invoice";
import { applyScheduledPublishes, type Actor } from "./catalogue";
import {
  evaluateDiscountsForOrder,
  recordDiscountUsage,
  DiscountValidationError,
  DiscountLimitError,
  type EvaluateDiscountsResult,
} from "./discounts";
import { INVALID_CODE_MESSAGE } from "@ecommerce/core/discounts";

export class OrderValidationError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(errors.join(" "));
    this.name = "OrderValidationError";
    this.errors = errors;
  }
}

export interface CheckoutLineInput {
  variantId: string;
  quantity: number;
}

export interface CheckoutAddressInput {
  fullName: string;
  phone: string;
  addressLine1: string;
  upazila?: string;
  landmark?: string;
  district: string;
  division: string;
  postalCode?: string;
  notes?: string;
}

export interface CheckoutInput {
  lines: CheckoutLineInput[];
  customer: { email: string; firstName?: string; lastName?: string; phone?: string };
  shippingAddress: CheckoutAddressInput;
  billingAddress?: CheckoutAddressInput;
  shippingMethod: string;
  paymentMethod: string;
  orderNote?: string;
  customerId?: string;
  /** Discount code the customer entered (validated server-side). */
  discountCode?: string;
  idempotencyKey: string;
}

const orderInclude = {
  lines: true,
  statusHistory: { orderBy: { createdAt: "asc" as const } },
  shipments: true,
  transactions: true,
  returns: true,
  invoice: true,
  customer: { select: { id: true, email: true, firstName: true, lastName: true, phone: true } },
} as const;

export type OrderRecord = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;
export type OrderView = Omit<OrderRecord, "statusHistory"> & {
  createdAtDhaka: string;
  updatedAtDhaka: string;
  statusHistory: Array<OrderRecord["statusHistory"][number] & { createdAtDhaka: string }>;
};

type Tx = Prisma.TransactionClient;

function toOrderView(order: OrderRecord): OrderView {
  return {
    ...order,
    createdAtDhaka: formatDhaka(order.createdAt),
    updatedAtDhaka: formatDhaka(order.updatedAt),
    statusHistory: order.statusHistory.map((h) => ({ ...h, createdAtDhaka: formatDhaka(h.createdAt) })),
  };
}

async function loadOrderView(id: string, tx?: Tx): Promise<OrderRecord | null> {
  const db = tx ?? prisma;
  return db.order.findUnique({ where: { id }, include: orderInclude });
}

async function writeAudit(
  tx: Tx,
  actor: Actor | undefined,
  action: string,
  entity: string,
  entityId: string,
  before: unknown,
  after: unknown
) {
  if (!actor) return;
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

async function writeHistory(
  tx: Tx,
  orderId: string,
  fromStatus: OrderStatus | null,
  toStatus: OrderStatus,
  actor: Actor | undefined,
  note?: string
) {
  await tx.orderStatusHistory.create({
    data: {
      orderId,
      fromStatus,
      toStatus,
      note: note ?? null,
      actorId: actor?.id ?? null,
      actorRole: actor?.role ?? null,
    },
  });
}

function notificationContext(order: OrderView, extra?: Partial<NotificationOrderContext>): NotificationOrderContext {
  const shipping = (order.shippingAddress ?? {}) as Record<string, unknown>;
  return {
    orderNumber: order.orderNumber,
    customerFirstName:
      order.customer?.firstName ?? (typeof shipping.fullName === "string" ? shipping.fullName.split(" ")[0] : undefined),
    customerEmail: order.customer?.email,
    customerPhone: order.customer?.phone ?? (typeof shipping.phone === "string" ? shipping.phone : undefined),
    totalPaisa: order.totalPaisa,
    orderId: order.id,
    ...extra,
  };
}

async function notify(order: OrderView, key: "order_placed" | "payment_confirmed" | "shipped" | "delivered" | "cancelled" | "refunded", extra?: Partial<NotificationOrderContext> & { refundPaisa?: number }) {
  const ctx = notificationContext(order, extra);
  const payload = { ...ctx, refundPaisa: extra?.refundPaisa };
  await triggerNotification(`${key}_email` as never, payload).catch(() => undefined);
  if (ctx.customerPhone) {
    await triggerNotification(`${key}_sms` as never, payload).catch(() => undefined);
  }
}

function isNotFound(e: unknown): boolean {
  return e instanceof Error && "code" in e && (e as { code?: string }).code === "P2025";
}
function isUniqueViolation(e: unknown): boolean {
  return e instanceof Error && "code" in e && (e as { code?: string }).code === "P2002";
}

/* ------------------------------------------------------------------ */
/* Order / invoice numbers (atomic counters, spec §10)                 */
/* ------------------------------------------------------------------ */

async function reserveNumber(prefix: string, firstNumber: number): Promise<number> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const row = await prisma.orderNumberCounter.update({
        where: { prefix },
        data: { nextNumber: { increment: 1 } },
        select: { nextNumber: true },
      });
      return row.nextNumber - 1;
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
    try {
      await prisma.orderNumberCounter.create({ data: { prefix, nextNumber: firstNumber + 1 } });
      return firstNumber;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
  }
  throw new Error(`Could not reserve an order number for prefix "${prefix}". Please try again.`);
}

/** Next sequential order number, e.g. ORD-10001. */
export async function nextOrderNumber(prefix = "ORD"): Promise<string> {
  return formatOrderNumber(prefix, await reserveNumber(prefix, 10001));
}

/* ------------------------------------------------------------------ */
/* Create order                                                        */
/* ------------------------------------------------------------------ */

export async function createOrder(input: CheckoutInput, actor?: Actor): Promise<OrderView> {
  const parsed = checkoutInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new OrderValidationError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const data = parsed.data;
  const idempotencyKey = data.idempotencyKey;

  // Idempotency: the same key never creates a second order (§15).
  const existing = await prisma.order.findUnique({ where: { idempotencyKey }, include: orderInclude });
  if (existing) return toOrderView(existing);

  const checkoutSettings = await getCheckoutSettings();
  if (!checkoutSettings.guestCheckout && !data.customerId) {
    throw new OrderValidationError(["Guest checkout is disabled — sign in to place an order"]);
  }
  if (data.lines.some((l) => l.quantity > checkoutSettings.maxQtyPerItem)) {
    throw new OrderValidationError([`Maximum ${checkoutSettings.maxQtyPerItem} of any one item per order`]);
  }

  // Merge duplicate lines for the same variant.
  const merged = new Map<string, number>();
  for (const line of data.lines) merged.set(line.variantId, (merged.get(line.variantId) ?? 0) + line.quantity);
  const lineInputs = [...merged.entries()].map(([variantId, quantity]) => ({ variantId, quantity }));
  if (lineInputs.some((l) => l.quantity > checkoutSettings.maxQtyPerItem)) {
    throw new OrderValidationError([`Maximum ${checkoutSettings.maxQtyPerItem} of any one item per order`]);
  }

  const paymentSettings = await getPaymentSettings();
  const gateway = paymentSettings[data.paymentMethod];
  if (!gateway) throw new OrderValidationError([`Unknown payment method: "${data.paymentMethod}"`]);
  if (!gateway.enabled) throw new OrderValidationError([`Payment method "${data.paymentMethod}" is not available`]);

  const location = await getDefaultLocation();
  const variants = await prisma.variant.findMany({
    where: { id: { in: lineInputs.map((l) => l.variantId) } },
    include: {
      product: { include: { sizeChart: { select: { version: true } } } },
      inventory: { where: { locationId: location.id } },
    },
  });
  if (variants.length !== lineInputs.length) {
    throw new OrderValidationError(["One of the items in your bag is no longer available"]);
  }
  const byId = new Map(variants.map((v) => [v.id, v]));

  const resolvedLines: Array<{
    variant: (typeof variants)[number];
    quantity: number;
    size: string | null;
    colour: string | null;
  }> = [];
  let subtotalPaisa = 0;
  let weightGrams = 0;
  for (const line of lineInputs) {
    const variant = byId.get(line.variantId)!;
    if (variant.product.isDeleted || variant.product.status !== "active") {
      throw new OrderValidationError([`"${variant.product.title}" is no longer available`]);
    }
    if (variant.status !== "active") {
      throw new OrderValidationError([`This item is no longer available (SKU ${variant.sku})`]);
    }
    const optionValues = variant.optionValues as Record<string, string>;
    const sizeAxis = variant.product.optionNames.find((n) => n.toLowerCase() === "size");
    const colourAxis = variant.product.optionNames.find((n) => n.toLowerCase() === "colour" || n.toLowerCase() === "color");
    resolvedLines.push({
      variant,
      quantity: line.quantity,
      size: sizeAxis ? (optionValues[sizeAxis] ?? null) : null,
      colour: colourAxis ? (optionValues[colourAxis] ?? null) : null,
    });
    subtotalPaisa += variant.pricePaisa * line.quantity;
    weightGrams += variant.weightGrams * line.quantity;
  }

  const zone = await getZoneForDistrict(data.shippingAddress.district);
  const quote = zone
    ? shippingQuote({
        zone: zone.rates as ShippingRateInput[],
        method: data.shippingMethod,
        subtotalPaisa,
        weightGrams,
      })
    : null;
  if (!quote) {
    throw new OrderValidationError([
      `Delivery method "${data.shippingMethod}" is not available for ${data.shippingAddress.district}`,
    ]);
  }

  const codFeePaisa = data.paymentMethod === "cod" ? (gateway.codFeePaisa ?? 0) : 0;
  const taxSettings = await getTaxSettings();

  // Discounts (spec §11, Phase 8): the code is re-validated server-side
  // here — never trust the client's total. Automatic discounts apply
  // without a code. An invalid code fails the order with the spec's
  // exact message (§15), no hints.
  let discountEval: EvaluateDiscountsResult | null = null;
  try {
    discountEval = await evaluateDiscountsForOrder({
      lines: resolvedLines.map((l) => ({
        variantId: l.variant.id,
        productId: l.variant.productId,
        unitPricePaisa: l.variant.pricePaisa,
        quantity: l.quantity,
      })),
      shippingPaisa: quote.ratePaisa,
      customerId: data.customerId ?? null,
      customerEmail: data.customer.email,
      code: data.discountCode ?? null,
    });
  } catch (e) {
    if (e instanceof DiscountValidationError) {
      throw new OrderValidationError([INVALID_CODE_MESSAGE]);
    }
    throw e;
  }
  const discountPaisa = discountEval.result.discountPaisa;
  const freeShipping = discountEval.result.freeShipping;
  const lineDiscounts = new Map(
    discountEval.result.lineAmounts.map((la) => [la.variantId, la.amountPaisa])
  );
  // The order's discount link: the code discount when one was used,
  // else the largest automatic discount (usage rows record every
  // discount applied — see DECISIONS.md).
  const primaryDiscount =
    discountEval.result.codeDiscount ??
    [...discountEval.result.applied].sort((a, b) => b.amountPaisa - a.amountPaisa)[0] ??
    null;

  const totals = calcTotals({
    lines: resolvedLines.map((l) => ({ unitPricePaisa: l.variant.pricePaisa, quantity: l.quantity })),
    shippingPaisa: freeShipping ? 0 : quote.ratePaisa,
    taxRateBps: taxSettings.vatRateBps,
    priceIncludesTax: taxSettings.priceIncludesTax,
    codFeePaisa,
    discountPaisa,
  });
  if (totals.totalPaisa < checkoutSettings.minOrderPaisa) {
    throw new OrderValidationError([`Minimum order value is ${totals.totalPaisa} paisa`]);
  }
  if (totals.totalPaisa < gateway.minPaisa) {
    throw new OrderValidationError([`"${data.paymentMethod}" needs a minimum order of ${gateway.minPaisa} paisa`]);
  }
  if (gateway.maxPaisa != null && totals.totalPaisa > gateway.maxPaisa) {
    throw new OrderValidationError([`"${data.paymentMethod}" is not available for orders over ${gateway.maxPaisa} paisa`]);
  }

  const orderNumber = await nextOrderNumber();
  const isCod = data.paymentMethod === "cod";
  const reservationExpiresAt = isCod
    ? null
    : new Date(Date.now() + checkoutSettings.reservationMinutes * 60_000);

  const created = await prisma.$transaction(async (tx) => {
    // Reserve every line first — one failed reservation fails the whole
    // order and the transaction rolls everything back (§9).
    for (const line of resolvedLines) {
      const result = await reserveStock(line.variant.id, line.quantity, location.id, tx);
      if (!result.ok) {
        const level = await tx.inventoryLevel.findUnique({
          where: { variantId_locationId: { variantId: line.variant.id, locationId: location.id } },
        });
        const available = level ? Math.max(0, level.onHand - level.reserved) : 0;
        throw new OrderValidationError([
          `Only ${available} left of "${line.variant.product.title}" (SKU ${line.variant.sku}) — update your bag and try again`,
        ]);
      }
    }

    let customerId = data.customerId ?? null;
    if (!customerId) {
      const customer = await tx.customer.upsert({
        where: { email: data.customer.email },
        update: {
          firstName: data.customer.firstName ?? undefined,
          lastName: data.customer.lastName ?? undefined,
          phone: data.customer.phone ?? undefined,
        },
        create: {
          email: data.customer.email,
          firstName: data.customer.firstName ?? null,
          lastName: data.customer.lastName ?? null,
          phone: data.customer.phone ?? null,
        },
      });
      customerId = customer.id;
    }

    const order = await tx.order.create({
      data: {
        orderNumber,
        customerId,
        status: "pending_payment",
        paymentStatus: "unpaid",
        fulfilmentStatus: "unfulfilled",
        channel: "web",
        subtotalPaisa: totals.subtotalPaisa,
        discountPaisa: totals.discountPaisa,
        discountId: primaryDiscount?.discountId ?? null,
        discountCode: discountEval.result.codeDiscount?.code ?? null,
        shippingPaisa: totals.shippingPaisa,
        taxPaisa: totals.taxPaisa,
        codFeePaisa: totals.codFeePaisa,
        totalPaisa: totals.totalPaisa,
        currency: "BDT",
        shippingAddress: data.shippingAddress as unknown as Prisma.InputJsonValue,
        billingAddress: (data.billingAddress ?? data.shippingAddress) as unknown as Prisma.InputJsonValue,
        notes: data.orderNote ?? null,
        paymentMethod: data.paymentMethod,
        idempotencyKey,
        reservationExpiresAt,
        lines: {
          create: resolvedLines.map((l) => ({
            variantId: l.variant.id,
            productTitle: l.variant.product.title,
            sku: l.variant.sku,
            size: l.size,
            colour: l.colour,
            quantity: l.quantity,
            unitPricePaisa: l.variant.pricePaisa,
            discountPaisa: lineDiscounts.get(l.variant.id) ?? 0,
            taxPaisa: 0,
            // Phase 4 handoff: the chart version at order time, so past
            // orders keep the version they were placed with.
            sizeChartVersion: l.variant.product.sizeChart?.version ?? null,
          })),
        },
      },
    });
    // Record every applied discount's usage inside this transaction, under
    // a row lock on each discount — the authoritative limit check (§11).
    // A limit hit by a concurrent checkout fails the whole order here.
    for (const applied of discountEval.result.applied) {
      await recordDiscountUsage(tx, {
        discountId: applied.discountId,
        orderId: order.id,
        customerId,
        customerEmail: data.customer.email,
        amountPaisa: applied.amountPaisa,
      });
    }
    await tx.paymentTransaction.create({
      data: {
        orderId: order.id,
        gateway: data.paymentMethod,
        status: "initiated",
        amountPaisa: totals.totalPaisa,
        idempotencyKey,
      },
    });
    await writeHistory(tx, order.id, null, "pending_payment", actor, "Order placed");
    await writeAudit(tx, actor, "order.create", "Order", order.id, null, {
      orderNumber,
      totalPaisa: totals.totalPaisa,
      paymentMethod: data.paymentMethod,
      ...(discountEval.result.codeDiscount ? { discountCode: discountEval.result.codeDiscount.code } : {}),
    });
    return order;
  }).catch((e) => {
    // A usage limit hit inside the transaction (concurrent checkout used
    // the last slot) fails the order with the spec's exact message.
    if (e instanceof DiscountLimitError) throw new OrderValidationError([INVALID_CODE_MESSAGE]);
    throw e;
  });

  const view = await loadOrderView(created.id);
  if (!view) throw new Error(`Order ${orderNumber} was created but could not be loaded`);
  const orderView = toOrderView(view);
  await notify(orderView, "order_placed");
  for (const line of resolvedLines) {
    await checkLowStock(line.variant.id, location.id);
  }
  return orderView;
}

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

export async function getOrder(id: string): Promise<OrderView | null> {
  const order = await loadOrderView(id);
  return order ? toOrderView(order) : null;
}

export async function getOrderByNumber(orderNumber: string): Promise<OrderView | null> {
  const order = await prisma.order.findUnique({ where: { orderNumber }, include: orderInclude });
  return order ? toOrderView(order) : null;
}

export interface ListOrdersFilters {
  status?: string;
  paymentStatus?: string;
  /** "YYYY-MM-DD" in Asia/Dhaka. */
  from?: string;
  to?: string;
  channel?: string;
  tags?: string[];
  /** District name (matched against the shipping address). */
  location?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export async function listOrders(filters: ListOrdersFilters = {}): Promise<{
  items: OrderView[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
}> {
  const { page = 1, pageSize = 25 } = filters;
  const where: Prisma.OrderWhereInput = {};
  if (filters.status) where.status = filters.status as OrderStatus;
  if (filters.paymentStatus) where.paymentStatus = filters.paymentStatus as PaymentStatus;
  if (filters.channel) where.channel = filters.channel;
  if (filters.tags?.length) where.tags = { hasSome: filters.tags };
  if (filters.location) {
    where.shippingAddress = { path: ["district"], equals: filters.location };
  }
  if (filters.from || filters.to) {
    where.createdAt = {};
    if (filters.from) where.createdAt.gte = dhakaLocalToUtc(`${filters.from}T00:00`);
    if (filters.to) where.createdAt.lte = dhakaLocalToUtc(`${filters.to}T23:59`);
  }
  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { orderNumber: { contains: q, mode: "insensitive" } },
      { customer: { email: { contains: q, mode: "insensitive" } } },
      { notes: { contains: q, mode: "insensitive" } },
    ];
  }
  const [items, total] = await Promise.all([
    prisma.order.findMany({ where, include: orderInclude, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.order.count({ where }),
  ]);
  return { items: items.map(toOrderView), total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

function csvCell(value: unknown): string {
  const s = value == null ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV export of the filtered order list (spec §10). */
export async function exportOrdersCsv(filters: ListOrdersFilters = {}): Promise<string> {
  const { items } = await listOrders({ ...filters, page: 1, pageSize: 10000 });
  const header = ["order_number", "date_dhaka", "customer_email", "status", "payment_status", "payment_method", "channel", "subtotal_paisa", "discount_paisa", "discount_code", "shipping_paisa", "tax_paisa", "cod_fee_paisa", "total_paisa"];
  const rows = items.map((o) =>
    [
      o.orderNumber,
      o.createdAtDhaka,
      o.customer?.email ?? "",
      o.status,
      o.paymentStatus,
      o.paymentMethod ?? "",
      o.channel,
      o.subtotalPaisa,
      o.discountPaisa,
      o.discountCode ?? "",
      o.shippingPaisa,
      o.taxPaisa,
      o.codFeePaisa,
      o.totalPaisa,
    ]
      .map(csvCell)
      .join(",")
  );
  return [header.join(","), ...rows].join("\n") + "\n";
}

/* ------------------------------------------------------------------ */
/* Payment confirmation / failure (§15)                                */
/* ------------------------------------------------------------------ */

export interface ConfirmPaymentInput {
  gateway: string;
  gatewayReference?: string;
  amountPaisa: number;
  idempotencyKey: string;
  rawPayload?: unknown;
  actor?: Actor;
}

/**
 * Confirm a payment. Idempotent: a duplicate call (same idempotencyKey
 * or gatewayReference) returns the existing result and never sells
 * twice. If the order update fails after the gateway succeeded, the
 * transaction row is left as "received" so a retry completes it (§15).
 */
export async function confirmOrderPayment(orderId: string, input: ConfirmPaymentInput): Promise<OrderView> {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { lines: true } });
  if (!order) throw new OrderValidationError([`Order not found: ${orderId}`]);

  const existingTx = await prisma.paymentTransaction.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (existingTx?.status === "paid") {
    const view = await getOrder(orderId);
    if (!view) throw new Error(`Order not found: ${orderId}`);
    return view;
  }
  if (input.gatewayReference) {
    const byRef = await prisma.paymentTransaction.findFirst({
      where: { gateway: input.gateway, gatewayReference: input.gatewayReference, status: "paid" },
    });
    if (byRef) {
      const view = await getOrder(orderId);
      if (!view) throw new Error(`Order not found: ${orderId}`);
      return view;
    }
  }
  if (order.paymentStatus === "paid") {
    const view = await getOrder(orderId);
    if (!view) throw new Error(`Order not found: ${orderId}`);
    return view;
  }
  if (input.amountPaisa !== order.totalPaisa) {
    throw new OrderValidationError([
      `Payment amount ${input.amountPaisa} paisa does not match the order total ${order.totalPaisa} paisa`,
    ]);
  }

  // Record the gateway's success FIRST as "received": if the sale
  // conversion below fails, a retry finds this row and completes it.
  const txRow = existingTx
    ? await prisma.paymentTransaction.update({
        where: { id: existingTx.id },
        data: { status: "received", gatewayReference: input.gatewayReference ?? existingTx.gatewayReference, amountPaisa: input.amountPaisa, rawPayload: (input.rawPayload ?? null) as Prisma.InputJsonValue },
      })
    : await prisma.paymentTransaction.create({
        data: {
          orderId: order.id,
          gateway: input.gateway,
          gatewayReference: input.gatewayReference ?? null,
          status: "received",
          amountPaisa: input.amountPaisa,
          idempotencyKey: input.idempotencyKey,
          rawPayload: (input.rawPayload ?? null) as Prisma.InputJsonValue,
        },
      });

  const location = await getDefaultLocation();
  await prisma.$transaction(async (tx) => {
    for (const line of order.lines) {
      const level = await tx.inventoryLevel.findUnique({
        where: { variantId_locationId: { variantId: line.variantId, locationId: location.id } },
      });
      if (level?.trackInventory === false) continue;
      const converted = await convertReservationToSale(line.variantId, line.quantity, location.id, tx);
      if (!converted.ok) {
        throw new OrderValidationError([
          `Reservation for SKU ${line.sku} is no longer held (it may have expired) — the payment was received and is recorded; contact support to complete or refund this order`,
        ]);
      }
    }
    const nextStatus: OrderStatus = order.status === "pending_payment" || order.status === "on_hold" ? "paid" : order.status;
    await tx.order.update({
      where: { id: order.id },
      data: { paymentStatus: "paid", status: nextStatus, reservationExpiresAt: null },
    });
    await tx.paymentTransaction.update({ where: { id: txRow.id }, data: { status: "paid" } });
    await writeHistory(tx, order.id, order.status, nextStatus, input.actor, `Payment confirmed (${input.gateway})`);
    await writeAudit(tx, input.actor, "order.payment", "Order", order.id, { paymentStatus: order.paymentStatus }, { paymentStatus: "paid", gateway: input.gateway });
  });

  const view = await getOrder(orderId);
  if (!view) throw new Error(`Order not found: ${orderId}`);
  await notify(view, "payment_confirmed");
  return view;
}

export interface FailPaymentInput {
  reason: string;
  idempotencyKey: string;
  actor?: Actor;
}

/** Payment failed: release the reservations; the order stays pending_payment so the customer can retry. No notification is sent. */
export async function failOrderPayment(orderId: string, input: FailPaymentInput): Promise<OrderView> {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { lines: true } });
  if (!order) throw new OrderValidationError([`Order not found: ${orderId}`]);
  if (order.paymentStatus === "paid") {
    throw new OrderValidationError(["This order is already paid — a failed payment cannot be recorded against it"]);
  }
  const location = await getDefaultLocation();
  await prisma.$transaction(async (tx) => {
    await tx.paymentTransaction.upsert({
      where: { idempotencyKey: input.idempotencyKey },
      update: { status: "failed", gatewayReference: null },
      create: {
        orderId: order.id,
        gateway: order.paymentMethod ?? "unknown",
        status: "failed",
        amountPaisa: order.totalPaisa,
        idempotencyKey: input.idempotencyKey,
        rawPayload: { reason: input.reason } as Prisma.InputJsonValue,
      },
    });
    for (const line of order.lines) {
      await releaseReservation(line.variantId, line.quantity, location.id, tx);
    }
    await tx.order.update({ where: { id: order.id }, data: { paymentStatus: "payment_failed" } });
    await writeHistory(tx, order.id, order.status, order.status, input.actor, `Payment failed: ${input.reason}`);
    await writeAudit(tx, input.actor, "order.payment", "Order", order.id, { paymentStatus: order.paymentStatus }, { paymentStatus: "payment_failed", reason: input.reason });
  });
  const view = await getOrder(orderId);
  if (!view) throw new Error(`Order not found: ${orderId}`);
  return view;
}

/* ------------------------------------------------------------------ */
/* Reservation expiry (background job, spec §9)                         */
/* ------------------------------------------------------------------ */

/**
 * Release reservations for pending_payment orders whose reservation has
 * expired. Safe to run concurrently: the status flip and the release
 * happen in one transaction per order, and only an order still in
 * pending_payment can be claimed.
 */
export async function releaseExpiredReservations(now: Date = new Date()): Promise<number> {
  const expired = await prisma.order.findMany({
    where: { status: "pending_payment", reservationExpiresAt: { lt: now } },
    select: { id: true, orderNumber: true },
    take: 100,
  });
  const location = await getDefaultLocation();
  let released = 0;
  for (const order of expired) {
    const claimed = await prisma.$transaction(async (tx) => {
      const flip = await tx.order.updateMany({
        where: { id: order.id, status: "pending_payment" },
        data: { status: "cancelled" },
      });
      if (flip.count === 0) return false;
      const lines = await tx.orderLine.findMany({ where: { orderId: order.id } });
      for (const line of lines) {
        await releaseReservation(line.variantId, line.quantity, location.id, tx);
      }
      await writeHistory(tx, order.id, "pending_payment", "cancelled", undefined, "Reservation expired");
      return true;
    });
    if (claimed) released++;
  }
  return released;
}

/** One-minute job: expire reservations + flip due scheduled publishes. */
export async function runPendingOrderJobs(): Promise<void> {
  await releaseExpiredReservations();
  // Scheduled publishes (Phase 2) need a real staff actor for the audit
  // log; use the first active Owner/Admin, and skip when none exists.
  const staff = await prisma.user.findFirst({
    where: { isActive: true, role: { in: ["Owner", "Admin"] } },
    orderBy: { createdAt: "asc" },
  });
  if (staff) {
    await applyScheduledPublishes({ id: staff.id, email: staff.email, role: staff.role });
  }
}

/* ------------------------------------------------------------------ */
/* Status transitions (spec §10)                                       */
/* ------------------------------------------------------------------ */

/**
 * Allowed transitions. `pending_payment -> preparing` is the COD path
 * (a COD order is confirmed at placement). `on_hold` returns to the
 * pre-fulfilment states. cancelled / refunded / returned are terminal.
 */
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending_payment: ["paid", "preparing", "cancelled", "on_hold"],
  paid: ["preparing", "cancelled", "on_hold"],
  preparing: ["shipped", "cancelled", "on_hold"],
  shipped: ["delivered", "returned"],
  delivered: ["returned", "refunded"],
  cancelled: [],
  refunded: [],
  returned: [],
  on_hold: ["pending_payment", "paid", "preparing"],
};

export async function setOrderStatus(
  orderId: string,
  toStatus: OrderStatus,
  actor: Actor,
  note?: string
): Promise<OrderView> {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new OrderValidationError([`Order not found: ${orderId}`]);
  if (order.status === toStatus) {
    const view = await getOrder(orderId);
    if (!view) throw new Error(`Order not found: ${orderId}`);
    return view;
  }
  const allowed = ORDER_TRANSITIONS[order.status] ?? [];
  if (!allowed.includes(toStatus)) {
    throw new OrderValidationError([
      `Cannot move order ${order.orderNumber} from ${order.status} to ${toStatus} (allowed: ${allowed.join(", ") || "none — this status is terminal"})`,
    ]);
  }
  await prisma.$transaction(async (tx) => {
    await tx.order.update({ where: { id: orderId }, data: { status: toStatus } });
    await writeHistory(tx, orderId, order.status, toStatus, actor, note);
    await writeAudit(tx, actor, "order.status", "Order", orderId, { status: order.status }, { status: toStatus, note: note ?? null });
  });
  const view = await getOrder(orderId);
  if (!view) throw new Error(`Order not found: ${orderId}`);
  return view;
}

export async function cancelOrder(
  orderId: string,
  actor: Actor,
  opts: { restock: boolean }
): Promise<OrderView> {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { lines: true } });
  if (!order) throw new OrderValidationError([`Order not found: ${orderId}`]);
  if (["cancelled", "refunded", "returned"].includes(order.status)) {
    throw new OrderValidationError([`Order ${order.orderNumber} is already ${order.status}`]);
  }
  if (["shipped", "delivered"].includes(order.status)) {
    throw new OrderValidationError([
      `Order ${order.orderNumber} has already shipped — use a return instead of cancelling`,
    ]);
  }
  const location = await getDefaultLocation();
  await prisma.$transaction(async (tx) => {
    for (const line of order.lines) {
      if (order.status === "pending_payment") {
        await releaseReservation(line.variantId, line.quantity, location.id, tx);
      } else if (opts.restock) {
        // Paid/preparing: the reservation was already converted to a sale.
        await restockStock(line.variantId, line.quantity, location.id, "cancelled", actor, tx);
      }
    }
    await tx.order.update({ where: { id: orderId }, data: { status: "cancelled" } });
    await writeHistory(tx, orderId, order.status, "cancelled", actor, opts.restock ? "Cancelled; stock restocked" : "Cancelled");
    await writeAudit(tx, actor, "order.cancel", "Order", orderId, { status: order.status }, { status: "cancelled", restock: opts.restock });
  });
  const view = await getOrder(orderId);
  if (!view) throw new Error(`Order not found: ${orderId}`);
  await notify(view, "cancelled");
  return view;
}

/* ------------------------------------------------------------------ */
/* Refunds                                                             */
/* ------------------------------------------------------------------ */

export interface RefundInput {
  lines?: Array<{ orderLineId: string; quantity: number }>;
  amountPaisa?: number;
  restock?: boolean;
}

export async function refundOrder(
  orderId: string,
  actor: Actor,
  input: RefundInput
): Promise<{ order: OrderView; refundedPaisa: number }> {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { lines: true } });
  if (!order) throw new OrderValidationError([`Order not found: ${orderId}`]);
  if (order.paymentStatus !== "paid" && order.paymentStatus !== "partially_refunded") {
    throw new OrderValidationError([`Order ${order.orderNumber} has no payment to refund (payment status: ${order.paymentStatus})`]);
  }
  const refundedSoFar = await prisma.paymentTransaction.aggregate({
    where: { orderId, status: "refunded" },
    _sum: { amountPaisa: true },
  });
  const alreadyRefunded = refundedSoFar._sum.amountPaisa ?? 0;
  const refundable = order.totalPaisa - alreadyRefunded;
  if (refundable <= 0) throw new OrderValidationError([`Order ${order.orderNumber} is already fully refunded`]);

  // Per-line refunded quantities (from the rawPayload of earlier refund
  // transactions, incl. return refunds) — so a full refund after a
  // partial one restocks only the not-yet-refunded units, never twice.
  const refundedQtyByLine = new Map<string, number>();
  const priorRefunds = await prisma.paymentTransaction.findMany({
    where: { orderId, status: "refunded" },
    select: { rawPayload: true },
  });
  for (const txRow of priorRefunds) {
    const lines = (txRow.rawPayload as { lines?: Array<{ orderLineId: string; quantity: number }> } | null)?.lines;
    for (const l of lines ?? []) {
      refundedQtyByLine.set(l.orderLineId, (refundedQtyByLine.get(l.orderLineId) ?? 0) + l.quantity);
    }
  }
  const remainingQty = (line: (typeof order.lines)[number]) =>
    line.quantity - (refundedQtyByLine.get(line.id) ?? 0);

  let refundAmount: number;
  let refundLines: Array<{ line: (typeof order.lines)[number]; quantity: number }> = [];
  if (input.lines?.length) {
    refundLines = input.lines.map((rl) => {
      const line = order.lines.find((l) => l.id === rl.orderLineId);
      if (!line) throw new OrderValidationError([`Order line not found: ${rl.orderLineId}`]);
      const remaining = remainingQty(line);
      if (!Number.isInteger(rl.quantity) || rl.quantity < 1 || rl.quantity > remaining) {
        throw new OrderValidationError([`Refund quantity for ${line.sku} must be between 1 and ${remaining} (already refunded ${line.quantity - remaining})`]);
      }
      return { line, quantity: rl.quantity };
    });
    refundAmount = refundLines.reduce((n, r) => n + r.line.unitPricePaisa * r.quantity, 0);
  } else if (input.amountPaisa != null) {
    refundAmount = input.amountPaisa;
    // An amount-only refund cannot be attributed to lines, so it never
    // restocks — restocking needs explicit lines (or a full refund).
    refundLines = [];
  } else {
    refundAmount = refundable;
    refundLines = order.lines
      .map((line) => ({ line, quantity: remainingQty(line) }))
      .filter((r) => r.quantity > 0);
  }
  if (!Number.isInteger(refundAmount) || refundAmount < 1) {
    throw new OrderValidationError(["Refund amount must be a positive integer (paisa)"]);
  }
  if (refundAmount > refundable) {
    throw new OrderValidationError([`Refund of ${refundAmount} paisa exceeds the refundable ${refundable} paisa`]);
  }

  const checkoutSettings = await getCheckoutSettings();
  const shouldRestock = input.restock ?? checkoutSettings.restockOnRefund;
  const location = await getDefaultLocation();
  const isFull = refundAmount >= refundable;
  await prisma.$transaction(async (tx) => {
    if (shouldRestock) {
      for (const r of refundLines) {
        await restockStock(r.line.variantId, r.quantity, location.id, "refund", actor, tx);
      }
    }
    await tx.paymentTransaction.create({
      data: {
        orderId: order.id,
        gateway: order.paymentMethod ?? "unknown",
        gatewayReference: `REFUND-${order.orderNumber}-${alreadyRefunded > 0 ? "2" : "1"}`,
        status: "refunded",
        amountPaisa: refundAmount,
        idempotencyKey: `refund-${randomUUID()}`,
        // Per-line detail, so later refunds know what is already refunded.
        rawPayload: { lines: refundLines.map((r) => ({ orderLineId: r.line.id, quantity: r.quantity })) } as Prisma.InputJsonValue,
      },
    });
    await tx.order.update({
      where: { id: order.id },
      data: {
        paymentStatus: isFull ? "refunded" : "partially_refunded",
        ...(isFull ? { status: "refunded" as OrderStatus } : {}),
      },
    });
    await writeHistory(tx, order.id, order.status, isFull ? "refunded" : order.status, actor, `Refunded ${refundAmount} paisa${shouldRestock ? "; stock restocked" : ""}`);
    await writeAudit(tx, actor, "order.refund", "Order", order.id, { paymentStatus: order.paymentStatus }, { paymentStatus: isFull ? "refunded" : "partially_refunded", refundedPaisa: refundAmount });
  });
  const view = await getOrder(orderId);
  if (!view) throw new Error(`Order not found: ${orderId}`);
  await notify(view, "refunded", { refundPaisa: refundAmount });
  return { order: view, refundedPaisa: refundAmount };
}

/* ------------------------------------------------------------------ */
/* Shipments + delivery                                                */
/* ------------------------------------------------------------------ */

export async function createShipment(
  orderId: string,
  input: { carrier: string; trackingNumber: string; lineIds?: string[] },
  actor: Actor
): Promise<{ shipment: Shipment; order: OrderView }> {
  const carrier = input.carrier.trim();
  const trackingNumber = input.trackingNumber.trim();
  if (!carrier) throw new OrderValidationError(["Carrier is required"]);
  if (!trackingNumber) throw new OrderValidationError(["Tracking number is required"]);
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { lines: true } });
  if (!order) throw new OrderValidationError([`Order not found: ${orderId}`]);
  if (!["paid", "preparing", "shipped"].includes(order.status)) {
    throw new OrderValidationError([`Cannot ship order ${order.orderNumber} while it is ${order.status}`]);
  }
  const lineIds = input.lineIds ?? [];
  for (const id of lineIds) {
    if (!order.lines.some((l) => l.id === id)) throw new OrderValidationError([`Order line not found: ${id}`]);
  }
  const coversAll = lineIds.length === 0 || order.lines.every((l) => lineIds.includes(l.id));
  const shipment = await prisma.$transaction(async (tx) => {
    const created = await tx.shipment.create({
      data: {
        orderId,
        carrier,
        trackingNumber,
        status: "shipped",
        lineIds: lineIds as unknown as Prisma.InputJsonValue,
        shippedAt: new Date(),
      },
    });
    await tx.order.update({
      where: { id: orderId },
      data: { status: "shipped", fulfilmentStatus: coversAll ? "fulfilled" : "partially_fulfilled" },
    });
    await writeHistory(tx, orderId, order.status, "shipped", actor, `Shipped via ${carrier} — ${trackingNumber}`);
    await writeAudit(tx, actor, "order.ship", "Order", orderId, { status: order.status }, { status: "shipped", carrier, trackingNumber });
    return created;
  });
  const view = await getOrder(orderId);
  if (!view) throw new Error(`Order not found: ${orderId}`);
  await notify(view, "shipped", { trackingNumber, carrier });
  return { shipment, order: view };
}

export async function markShipmentDelivered(shipmentId: string, actor: Actor): Promise<OrderView> {
  const shipment = await prisma.shipment.findUnique({ where: { id: shipmentId }, include: { order: { include: { shipments: true } } } });
  if (!shipment) throw new OrderValidationError([`Shipment not found: ${shipmentId}`]);
  if (shipment.status === "delivered") {
    const view = await getOrder(shipment.orderId);
    if (!view) throw new Error(`Order not found: ${shipment.orderId}`);
    return view;
  }
  await prisma.$transaction(async (tx) => {
    await tx.shipment.update({ where: { id: shipmentId }, data: { status: "delivered", deliveredAt: new Date() } });
    const siblings = await tx.shipment.findMany({ where: { orderId: shipment.orderId } });
    const allDelivered = siblings.every((s) => s.id === shipmentId || s.status === "delivered");
    if (allDelivered && shipment.order.status === "shipped") {
      await tx.order.update({ where: { id: shipment.orderId }, data: { status: "delivered", fulfilmentStatus: "fulfilled" } });
      await writeHistory(tx, shipment.orderId, "shipped", "delivered", actor, "All shipments delivered");
    }
  });
  const view = await getOrder(shipment.orderId);
  if (!view) throw new Error(`Order not found: ${shipment.orderId}`);
  if (view.status === "delivered") await notify(view, "delivered");
  return view;
}

/* ------------------------------------------------------------------ */
/* Returns                                                             */
/* ------------------------------------------------------------------ */

export interface ReturnLineInput {
  orderLineId: string;
  quantity: number;
}

export async function requestReturn(
  orderId: string,
  input: { lines: ReturnLineInput[]; reason: string },
  actor: Actor
) {
  const reason = input.reason.trim();
  if (!reason) throw new OrderValidationError(["A return reason is required"]);
  if (!input.lines.length) throw new OrderValidationError(["Select at least one item to return"]);
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { lines: true } });
  if (!order) throw new OrderValidationError([`Order not found: ${orderId}`]);
  if (order.status !== "delivered") {
    throw new OrderValidationError([`Returns can only be requested for delivered orders (this order is ${order.status})`]);
  }
  for (const rl of input.lines) {
    const line = order.lines.find((l) => l.id === rl.orderLineId);
    if (!line) throw new OrderValidationError([`Order line not found: ${rl.orderLineId}`]);
    if (!Number.isInteger(rl.quantity) || rl.quantity < 1 || rl.quantity > line.quantity) {
      throw new OrderValidationError([`Return quantity for ${line.sku} must be between 1 and ${line.quantity}`]);
    }
  }
  const created = await prisma.returnRequest.create({
    data: {
      orderId,
      lines: input.lines as unknown as Prisma.InputJsonValue,
      reason,
      status: "requested",
      createdById: actor.id,
    },
  });
  await writeAudit(prisma, actor, "order.return", "ReturnRequest", created.id, null, { orderId, reason });
  return created;
}

export async function receiveReturn(
  returnId: string,
  actor: Actor,
  opts: { restock: boolean; refundPaisa?: number; storeCreditPaisa?: number }
): Promise<{ returnRequest: ReturnRequest; order: OrderView }> {
  const ret = await prisma.returnRequest.findUnique({ where: { id: returnId }, include: { order: { include: { lines: true } } } });
  if (!ret) throw new OrderValidationError([`Return request not found: ${returnId}`]);
  if (ret.status !== "requested") {
    throw new OrderValidationError([`Return request is already ${ret.status}`]);
  }
  const refundPaisa = opts.refundPaisa ?? 0;
  const storeCreditPaisa = opts.storeCreditPaisa ?? 0;
  if (refundPaisa < 0 || storeCreditPaisa < 0) {
    throw new OrderValidationError(["Refund and store-credit amounts cannot be negative"]);
  }
  const location = await getDefaultLocation();
  const lines = ret.lines as unknown as ReturnLineInput[];
  const updated = await prisma.$transaction(async (tx) => {
    if (opts.restock) {
      for (const rl of lines) {
        const line = ret.order.lines.find((l) => l.id === rl.orderLineId);
        if (line) await restockStock(line.variantId, rl.quantity, location.id, "return", actor, tx);
      }
    }
    const updatedReturn = await tx.returnRequest.update({
      where: { id: returnId },
      data: {
        status: refundPaisa > 0 ? "refunded" : "received",
        restocked: opts.restock,
        refundPaisa: refundPaisa > 0 ? refundPaisa : null,
        storeCreditPaisa,
      },
    });
    // Phase 8: store credit is a real ledger now (store-credit.ts).
    // The credit lands in the same transaction as the return, so the
    // return and the ledger can never disagree. Guest orders have no
    // customer record, so credit for them is not issuable.
    if (storeCreditPaisa > 0 && ret.order.customerId) {
      await moveStoreCreditTx(tx, ret.order.customerId, "issue", storeCreditPaisa, {
        orderId: ret.orderId,
        returnId,
        note: `Store credit from return on order ${ret.order.orderNumber}`,
        actor,
      });
    }
    if (refundPaisa > 0) {
      await tx.paymentTransaction.create({
        data: {
          orderId: ret.orderId,
          gateway: ret.order.paymentMethod ?? "unknown",
          gatewayReference: `REFUND-${ret.order.orderNumber}-RETURN`,
          status: "refunded",
          amountPaisa: refundPaisa,
          idempotencyKey: `refund-return-${randomUUID()}`,
          rawPayload: { lines, returnId } as unknown as Prisma.InputJsonValue,
        },
      });
      const refundedSoFar = await tx.paymentTransaction.aggregate({
        where: { orderId: ret.orderId, status: "refunded" },
        _sum: { amountPaisa: true },
      });
      const totalRefunded = refundedSoFar._sum.amountPaisa ?? 0;
      await tx.order.update({
        where: { id: ret.orderId },
        data: { paymentStatus: totalRefunded >= ret.order.totalPaisa ? "refunded" : "partially_refunded" },
      });
    }
    await tx.order.update({ where: { id: ret.orderId }, data: { status: "returned" } });
    await writeHistory(tx, ret.orderId, ret.order.status, "returned", actor, `Return received${opts.restock ? "; stock restocked" : ""}${storeCreditPaisa > 0 ? `; store credit ৳${(storeCreditPaisa / 100).toFixed(0)} issued to the customer's credit ledger` : ""}`);
    await writeAudit(tx, actor, "order.return", "ReturnRequest", returnId, { status: "requested" }, { status: refundPaisa > 0 ? "refunded" : "received", restocked: opts.restock });
    return updatedReturn;
  });
  const view = await getOrder(ret.orderId);
  if (!view) throw new Error(`Order not found: ${ret.orderId}`);
  return { returnRequest: updated, order: view };
}

/* ------------------------------------------------------------------ */
/* Invoice data                                                        */
/* ------------------------------------------------------------------ */

export async function getOrderInvoiceData(orderId: string): Promise<{
  invoiceNumber: string;
  issuedAt: Date;
  store: Awaited<ReturnType<typeof getStoreDetails>>;
  order: OrderView;
}> {
  const order = await getOrder(orderId);
  if (!order) throw new OrderValidationError([`Order not found: ${orderId}`]);
  const invoice = await ensureInvoice(orderId);
  const store = await getStoreDetails();
  return { invoiceNumber: invoice.invoiceNumber, issuedAt: invoice.issuedAt, store, order };
}
