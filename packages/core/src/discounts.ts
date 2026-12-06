/**
 * Discounts — spec §11 + §15 (Phase 8).
 * Pure functions, integer paisa throughout, no floats on money.
 *
 * Types: percentage off, fixed amount off, free shipping, buy X get Y.
 * Scope: whole order, specific products, collections, or variants.
 * Conditions: minimum subtotal, minimum quantity, customer group, date
 * range (stored UTC — the admin enters Asia/Dhaka, converted on save),
 * usage limits (total and per customer), first order only.
 *
 * The one message a customer ever sees for a bad code is the spec's
 * exact string — no hints that would help guessing (§15):
 *   "This code is not valid for your order."
 * Internal reasons are returned for logging/tests only and must never
 * be shown to the customer.
 *
 * Buy X get Y rule (recorded in DECISIONS.md): within the scoped
 * eligible set, for every complete group of (buyQty + getQty) items
 * the cheapest getQty items in that group are free. Example: buy 2
 * get 1 on a set of 7 items frees the 2 cheapest units (two complete
 * groups of 3). The free amount is the sum of the cheapest
 * floor(totalQty / (buyQty + getQty)) * getQty unit prices.
 *
 * Stacking (recorded in DECISIONS.md): every discount is computed
 * against the pre-discount prices, then combined. The combined
 * merchandise discount is clamped at the order subtotal, so a
 * discount can never make the total negative; free shipping zeroes
 * the shipping line. One code per order plus automatic discounts is
 * the default (see the `discounts` setting); `maxCodesPerOrder`
 * raises that when the setting allows multiple codes.
 */

export const INVALID_CODE_MESSAGE = "This code is not valid for your order.";

/** Codes: 4–30 characters, letters and digits only (spec §11). */
export const DISCOUNT_CODE_RE = /^[A-Z0-9]{4,30}$/;

export function normalizeDiscountCode(code: string): string {
  return code.trim().toUpperCase();
}

export function validateDiscountCode(code: string): { ok: boolean; normalized?: string; error?: string } {
  const normalized = normalizeDiscountCode(code);
  if (!DISCOUNT_CODE_RE.test(normalized)) {
    return { ok: false, error: "Code must be 4–30 letters or digits." };
  }
  return { ok: true, normalized };
}

export type DiscountType = "percentage" | "fixed" | "free_shipping" | "buy_x_get_y";
export type DiscountScope = "order" | "products" | "collections" | "variants";

export const DISCOUNT_TYPES: DiscountType[] = ["percentage", "fixed", "free_shipping", "buy_x_get_y"];
export const DISCOUNT_SCOPES: DiscountScope[] = ["order", "products", "collections", "variants"];

export interface DiscountRule {
  id: string;
  code: string | null;
  name: string;
  type: DiscountType;
  valueBps?: number | null;
  valuePaisa?: number | null;
  buyQty?: number | null;
  getQty?: number | null;
  scope: DiscountScope;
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
}

export interface DiscountOrderLine {
  variantId: string;
  productId: string;
  /** Collection ids the product belongs to (for scope matching). */
  collectionIds: string[];
  unitPricePaisa: number;
  quantity: number;
}

export interface DiscountOrderSnapshot {
  lines: DiscountOrderLine[];
  shippingPaisa: number;
  customerId?: string | null;
  customerEmail?: string | null;
  /** Customer group, if groups exist; "all" otherwise. */
  customerGroup?: string | null;
  isFirstOrder: boolean;
  /** Defaults to now. */
  now?: Date;
}

export interface DiscountUsageCounts {
  total: number;
  perCustomer: number;
}

export type DiscountInvalidReason =
  | "inactive"
  | "not_started"
  | "expired"
  | "min_subtotal"
  | "min_quantity"
  | "first_order_only"
  | "customer_group"
  | "usage_limit_total"
  | "usage_limit_customer"
  | "no_eligible_lines"
  | "amount_zero";

export type DiscountValidation =
  | { ok: true }
  | { ok: false; reason: DiscountInvalidReason };

export function lineSubtotal(line: DiscountOrderLine): number {
  return line.unitPricePaisa * line.quantity;
}

export function orderSubtotal(snapshot: DiscountOrderSnapshot): number {
  return snapshot.lines.reduce((n, l) => n + lineSubtotal(l), 0);
}

export function orderQuantity(snapshot: DiscountOrderSnapshot): number {
  return snapshot.lines.reduce((n, l) => n + l.quantity, 0);
}

/** Lines the discount's scope covers. Whole-order scope covers everything. */
export function eligibleLines(rule: DiscountRule, snapshot: DiscountOrderSnapshot): DiscountOrderLine[] {
  switch (rule.scope) {
    case "products":
      return snapshot.lines.filter((l) => rule.productIds.includes(l.productId));
    case "collections":
      return snapshot.lines.filter((l) => l.collectionIds.some((c) => rule.collectionIds.includes(c)));
    case "variants":
      return snapshot.lines.filter((l) => rule.variantIds.includes(l.variantId));
    case "order":
    default:
      return snapshot.lines;
  }
}

export function eligibleSubtotal(rule: DiscountRule, snapshot: DiscountOrderSnapshot): number {
  return eligibleLines(rule, snapshot).reduce((n, l) => n + lineSubtotal(l), 0);
}

/**
 * Is this discount usable for this order? Every failure maps to the
 * same customer-facing message; the reason is for logs/tests only.
 * Usage counts come from the caller (the service counts them inside
 * the order transaction, under a row lock — see packages/db).
 */
export function validateDiscount(
  rule: DiscountRule,
  snapshot: DiscountOrderSnapshot,
  usage: DiscountUsageCounts
): DiscountValidation {
  if (!rule.isActive) return { ok: false, reason: "inactive" };
  const now = snapshot.now ?? new Date();
  if (rule.startsAt && now < rule.startsAt) return { ok: false, reason: "not_started" };
  if (rule.endsAt && now > rule.endsAt) return { ok: false, reason: "expired" };
  if (rule.customerGroup !== "all" && (snapshot.customerGroup ?? "all") !== rule.customerGroup) {
    return { ok: false, reason: "customer_group" };
  }
  if (rule.firstOrderOnly && !snapshot.isFirstOrder) return { ok: false, reason: "first_order_only" };
  if (rule.usageLimitTotal != null && usage.total >= rule.usageLimitTotal) {
    return { ok: false, reason: "usage_limit_total" };
  }
  if (rule.usageLimitPerCustomer != null && usage.perCustomer >= rule.usageLimitPerCustomer) {
    return { ok: false, reason: "usage_limit_customer" };
  }
  const eligible = eligibleLines(rule, snapshot);
  if (eligible.length === 0) return { ok: false, reason: "no_eligible_lines" };
  if (eligibleSubtotal(rule, snapshot) < rule.minSubtotalPaisa) return { ok: false, reason: "min_subtotal" };
  if (orderQuantity(snapshot) < rule.minQuantity) return { ok: false, reason: "min_quantity" };
  const computed = computeDiscountAmount(rule, snapshot);
  if (computed.amountPaisa <= 0 && !computed.freeShipping) return { ok: false, reason: "amount_zero" };
  return { ok: true };
}

export interface ComputedDiscount {
  /** Merchandise discount, integer paisa (0 for free-shipping-only). */
  amountPaisa: number;
  freeShipping: boolean;
  /** Per-line share of amountPaisa; sums to amountPaisa. */
  lineAmounts: Array<{ variantId: string; amountPaisa: number }>;
}

/** Allocate `total` across lines in proportion to line value (integer paisa, exact sum). */
function allocateProportional(lines: DiscountOrderLine[], total: number): Array<{ variantId: string; amountPaisa: number }> {
  const base = lines.reduce((n, l) => n + lineSubtotal(l), 0);
  if (base <= 0 || total <= 0) return lines.map((l) => ({ variantId: l.variantId, amountPaisa: 0 }));
  const amounts = lines.map((l) => Math.floor((total * lineSubtotal(l)) / base));
  let remainder = total - amounts.reduce((n, a) => n + a, 0);
  // Hand the leftover paisa to the largest lines first (deterministic order).
  const order = lines.map((_, i) => i).sort((a, b) => lineSubtotal(lines[b]) - lineSubtotal(lines[a]));
  let i = 0;
  while (remainder > 0) {
    amounts[order[i % order.length]] += 1;
    remainder -= 1;
    i += 1;
  }
  return lines.map((l, idx) => ({ variantId: l.variantId, amountPaisa: amounts[idx] }));
}

/** Buy X get Y: the cheapest freeCount units across the eligible set are free. */
function computeBuyXGetY(rule: DiscountRule, eligible: DiscountOrderLine[]): ComputedDiscount {
  const buyQty = rule.buyQty ?? 0;
  const getQty = rule.getQty ?? 0;
  if (buyQty < 1 || getQty < 1) return { amountPaisa: 0, freeShipping: false, lineAmounts: [] };
  const totalQty = eligible.reduce((n, l) => n + l.quantity, 0);
  const groups = Math.floor(totalQty / (buyQty + getQty));
  const freeCount = groups * getQty;
  if (freeCount <= 0) return { amountPaisa: 0, freeShipping: false, lineAmounts: [] };
  // Walk the eligible lines cheapest-first, taking whole units.
  const byPrice = [...eligible].sort((a, b) => a.unitPricePaisa - b.unitPricePaisa || a.variantId.localeCompare(b.variantId));
  const freeByVariant = new Map<string, number>();
  let remaining = freeCount;
  let amountPaisa = 0;
  for (const line of byPrice) {
    if (remaining <= 0) break;
    const take = Math.min(line.quantity, remaining);
    freeByVariant.set(line.variantId, (freeByVariant.get(line.variantId) ?? 0) + take * line.unitPricePaisa);
    amountPaisa += take * line.unitPricePaisa;
    remaining -= take;
  }
  const lineAmounts = eligible.map((l) => ({ variantId: l.variantId, amountPaisa: freeByVariant.get(l.variantId) ?? 0 }));
  return { amountPaisa, freeShipping: false, lineAmounts };
}

/** The discount amount for one rule against the snapshot (no condition checks). */
export function computeDiscountAmount(rule: DiscountRule, snapshot: DiscountOrderSnapshot): ComputedDiscount {
  const eligible = eligibleLines(rule, snapshot);
  const eligibleTotal = eligible.reduce((n, l) => n + lineSubtotal(l), 0);
  switch (rule.type) {
    case "free_shipping":
      return { amountPaisa: 0, freeShipping: true, lineAmounts: eligible.map((l) => ({ variantId: l.variantId, amountPaisa: 0 })) };
    case "percentage": {
      const bps = rule.valueBps ?? 0;
      if (bps <= 0 || eligibleTotal <= 0) return { amountPaisa: 0, freeShipping: false, lineAmounts: [] };
      // Round half-up in integers; never more than the eligible subtotal.
      const amountPaisa = Math.min(eligibleTotal, Math.floor((eligibleTotal * bps + 5000) / 10000));
      return { amountPaisa, freeShipping: false, lineAmounts: allocateProportional(eligible, amountPaisa) };
    }
    case "fixed": {
      const value = rule.valuePaisa ?? 0;
      if (value <= 0 || eligibleTotal <= 0) return { amountPaisa: 0, freeShipping: false, lineAmounts: [] };
      const amountPaisa = Math.min(value, eligibleTotal);
      return { amountPaisa, freeShipping: false, lineAmounts: allocateProportional(eligible, amountPaisa) };
    }
    case "buy_x_get_y":
      return computeBuyXGetY(rule, eligible);
    default:
      return { amountPaisa: 0, freeShipping: false, lineAmounts: [] };
  }
}

export interface AppliedDiscount {
  discountId: string;
  code: string | null;
  name: string;
  type: DiscountType;
  amountPaisa: number;
  freeShipping: boolean;
  lineAmounts: Array<{ variantId: string; amountPaisa: number }>;
}

export interface ApplyDiscountsResult {
  /** Applied discounts (code + automatic), in application order. */
  applied: AppliedDiscount[];
  /** Combined merchandise discount, clamped at the order subtotal. */
  discountPaisa: number;
  freeShipping: boolean;
  /** Per-line merchandise discount; sums to discountPaisa. */
  lineAmounts: Array<{ variantId: string; amountPaisa: number }>;
  /** The code discount, if one was applied (for the order record). */
  codeDiscount: AppliedDiscount | null;
}

export interface ApplyDiscountsInput {
  /** Validated code discounts (already passed validateDiscount). */
  codeDiscounts: DiscountRule[];
  /** Validated automatic discounts. */
  automaticDiscounts: DiscountRule[];
  snapshot: DiscountOrderSnapshot;
  /** Default 1: one code per order, plus automatic discounts (spec §11). */
  maxCodesPerOrder?: number;
}

/**
 * Combine code + automatic discounts. Each is computed against the
 * pre-discount prices; the combined merchandise discount is clamped
 * at the order subtotal so the total can never go negative.
 */
export function applyDiscounts(input: ApplyDiscountsInput): ApplyDiscountsResult {
  const maxCodes = input.maxCodesPerOrder ?? 1;
  if (input.codeDiscounts.length > maxCodes) {
    throw new Error(`Only ${maxCodes} discount code${maxCodes === 1 ? "" : "s"} can be used per order`);
  }
  const subtotal = orderSubtotal(input.snapshot);
  const applied: AppliedDiscount[] = [];
  for (const rule of [...input.codeDiscounts, ...input.automaticDiscounts]) {
    const computed = computeDiscountAmount(rule, input.snapshot);
    if (computed.amountPaisa <= 0 && !computed.freeShipping) continue;
    applied.push({
      discountId: rule.id,
      code: rule.code,
      name: rule.name,
      type: rule.type,
      amountPaisa: computed.amountPaisa,
      freeShipping: computed.freeShipping,
      lineAmounts: computed.lineAmounts,
    });
  }
  const rawDiscount = applied.reduce((n, a) => n + a.amountPaisa, 0);
  const discountPaisa = Math.min(rawDiscount, subtotal);
  // Clamp the per-line amounts to the same total (scale down proportionally
  // when the combined discount exceeded the subtotal).
  const rawLine = new Map<string, number>();
  for (const a of applied) {
    for (const la of a.lineAmounts) rawLine.set(la.variantId, (rawLine.get(la.variantId) ?? 0) + la.amountPaisa);
  }
  let lineAmounts: Array<{ variantId: string; amountPaisa: number }>;
  if (rawDiscount > 0 && discountPaisa < rawDiscount) {
    const scaleLines: DiscountOrderLine[] = input.snapshot.lines.map((l) => ({
      ...l,
      unitPricePaisa: rawLine.get(l.variantId) ?? 0,
      quantity: 1,
    }));
    lineAmounts = allocateProportional(scaleLines, discountPaisa);
  } else {
    lineAmounts = input.snapshot.lines.map((l) => ({ variantId: l.variantId, amountPaisa: rawLine.get(l.variantId) ?? 0 }));
  }
  const codeDiscount = applied.find((a) => a.code != null) ?? null;
  return {
    applied,
    discountPaisa,
    freeShipping: applied.some((a) => a.freeShipping),
    lineAmounts,
    codeDiscount,
  };
}
