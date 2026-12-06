/**
 * Discount engine unit tests — spec §11 + §15 (Phase 8).
 * Pure functions, integer paisa. Covers code validation, every type's
 * maths, buy-X-get-Y, never-negative clamping, stacking, date ranges
 * (Asia/Dhaka instants), scopes and conditions.
 */
import { describe, it, expect } from "vitest";
import {
  INVALID_CODE_MESSAGE,
  validateDiscountCode,
  normalizeDiscountCode,
  validateDiscount,
  computeDiscountAmount,
  applyDiscounts,
  orderSubtotal,
  type DiscountRule,
  type DiscountOrderSnapshot,
} from "../src/discounts";

function rule(over: Partial<DiscountRule> = {}): DiscountRule {
  return {
    id: "disc-1",
    code: "SAVE10",
    name: "Save 10%",
    type: "percentage",
    valueBps: 1000,
    valuePaisa: null,
    buyQty: null,
    getQty: null,
    scope: "order",
    productIds: [],
    collectionIds: [],
    variantIds: [],
    minSubtotalPaisa: 0,
    minQuantity: 0,
    customerGroup: "all",
    firstOrderOnly: false,
    usageLimitTotal: null,
    usageLimitPerCustomer: null,
    startsAt: null,
    endsAt: null,
    isAutomatic: false,
    isActive: true,
    ...over,
  };
}

function snapshot(over: Partial<DiscountOrderSnapshot> = {}): DiscountOrderSnapshot {
  return {
    lines: [
      { variantId: "v1", productId: "p1", collectionIds: ["c-sale"], unitPricePaisa: 100000, quantity: 2 },
      { variantId: "v2", productId: "p2", collectionIds: [], unitPricePaisa: 50000, quantity: 1 },
    ],
    shippingPaisa: 7000,
    isFirstOrder: true,
    now: new Date("2026-12-06T12:00:00Z"),
    ...over,
  };
}

const noUsage = { total: 0, perCustomer: 0 };

describe("discount code validation (§11)", () => {
  it("accepts 4–30 letters/digits and normalises to uppercase", () => {
    expect(validateDiscountCode("save10")).toEqual({ ok: true, normalized: "SAVE10" });
    expect(validateDiscountCode("  Ab12  ")).toEqual({ ok: true, normalized: "AB12" });
    expect(normalizeDiscountCode("  save10 ")).toBe("SAVE10");
  });

  it("rejects too short, too long, and non-alphanumeric codes", () => {
    expect(validateDiscountCode("ABC").ok).toBe(false);
    expect(validateDiscountCode("A".repeat(31)).ok).toBe(false);
    expect(validateDiscountCode("SAVE-10").ok).toBe(false);
    expect(validateDiscountCode("SAVE 10").ok).toBe(false);
    expect(validateDiscountCode("").ok).toBe(false);
  });

  it("pins the exact invalid-code message (§15)", () => {
    expect(INVALID_CODE_MESSAGE).toBe("This code is not valid for your order.");
  });
});

describe("percentage discounts", () => {
  it("takes the percentage of the eligible subtotal, rounded half-up", () => {
    const r = rule({ valueBps: 1000 }); // 10% of 250000 = 25000
    expect(computeDiscountAmount(r, snapshot()).amountPaisa).toBe(25000);
    // 33.33% of 250000 = 83325 exactly (250000 * 3333 / 10000 = 83325)
    expect(computeDiscountAmount(rule({ valueBps: 3333 }), snapshot()).amountPaisa).toBe(83325);
  });

  it("allocates the discount across lines and the shares sum exactly", () => {
    const computed = computeDiscountAmount(rule({ valueBps: 1000 }), snapshot());
    const sum = computed.lineAmounts.reduce((n, l) => n + l.amountPaisa, 0);
    expect(sum).toBe(computed.amountPaisa);
    expect(computed.lineAmounts).toHaveLength(2);
  });

  it("caps at 100% — a 150% rule can never discount more than the subtotal", () => {
    const computed = computeDiscountAmount(rule({ valueBps: 15000 }), snapshot());
    expect(computed.amountPaisa).toBe(250000);
  });
});

describe("fixed-amount discounts", () => {
  it("takes the fixed amount, capped at the eligible subtotal", () => {
    expect(computeDiscountAmount(rule({ type: "fixed", valueBps: null, valuePaisa: 30000 }), snapshot()).amountPaisa).toBe(30000);
    expect(computeDiscountAmount(rule({ type: "fixed", valueBps: null, valuePaisa: 999999 }), snapshot()).amountPaisa).toBe(250000);
  });
});

describe("free shipping", () => {
  it("zeroes shipping and discounts no merchandise", () => {
    const computed = computeDiscountAmount(rule({ type: "free_shipping", valueBps: null }), snapshot());
    expect(computed.freeShipping).toBe(true);
    expect(computed.amountPaisa).toBe(0);
  });
});

describe("buy X get Y", () => {
  it("buy 2 get 1: every complete group of 3 frees the cheapest unit", () => {
    const r = rule({ type: "buy_x_get_y", valueBps: null, buyQty: 2, getQty: 1 });
    // 3 units total (2 × ৳1,000 + 1 × ৳500): one group of 3 → cheapest (৳500) free.
    const computed = computeDiscountAmount(r, snapshot());
    expect(computed.amountPaisa).toBe(50000);
    expect(computed.lineAmounts.find((l) => l.variantId === "v2")?.amountPaisa).toBe(50000);
    expect(computed.lineAmounts.find((l) => l.variantId === "v1")?.amountPaisa).toBe(0);
  });

  it("two complete groups free two cheapest units", () => {
    const r = rule({ type: "buy_x_get_y", valueBps: null, buyQty: 2, getQty: 1 });
    const s = snapshot({
      lines: [
        { variantId: "v1", productId: "p1", collectionIds: [], unitPricePaisa: 100000, quantity: 4 },
        { variantId: "v2", productId: "p2", collectionIds: [], unitPricePaisa: 50000, quantity: 2 },
      ],
    });
    // 6 units → 2 groups → 2 free, cheapest first: both ৳500 units.
    expect(computeDiscountAmount(r, s).amountPaisa).toBe(100000);
  });

  it("a partial group frees nothing", () => {
    const r = rule({ type: "buy_x_get_y", valueBps: null, buyQty: 2, getQty: 1 });
    const s = snapshot({ lines: [{ variantId: "v1", productId: "p1", collectionIds: [], unitPricePaisa: 100000, quantity: 2 }] });
    expect(computeDiscountAmount(r, s).amountPaisa).toBe(0);
  });

  it("buy 1 get 1 frees the cheapest half", () => {
    const r = rule({ type: "buy_x_get_y", valueBps: null, buyQty: 1, getQty: 1 });
    const s = snapshot({
      lines: [
        { variantId: "v1", productId: "p1", collectionIds: [], unitPricePaisa: 100000, quantity: 1 },
        { variantId: "v2", productId: "p2", collectionIds: [], unitPricePaisa: 50000, quantity: 1 },
      ],
    });
    expect(computeDiscountAmount(r, s).amountPaisa).toBe(50000);
  });
});

describe("scopes (§11)", () => {
  it("product scope only discounts the listed products", () => {
    const r = rule({ scope: "products", productIds: ["p2"] });
    expect(computeDiscountAmount(r, snapshot()).amountPaisa).toBe(5000); // 10% of 50000
  });

  it("collection scope matches by the product's collections", () => {
    const r = rule({ scope: "collections", collectionIds: ["c-sale"] });
    expect(computeDiscountAmount(r, snapshot()).amountPaisa).toBe(20000); // 10% of 200000
  });

  it("variant scope only discounts the listed variants", () => {
    const r = rule({ scope: "variants", variantIds: ["v1"] });
    expect(computeDiscountAmount(r, snapshot()).amountPaisa).toBe(20000);
  });

  it("a scope matching nothing makes the discount invalid", () => {
    const r = rule({ scope: "products", productIds: ["p-missing"] });
    expect(validateDiscount(r, snapshot(), noUsage)).toEqual({ ok: false, reason: "no_eligible_lines" });
  });
});

describe("conditions (§11)", () => {
  it("rejects an inactive discount", () => {
    expect(validateDiscount(rule({ isActive: false }), snapshot(), noUsage)).toEqual({ ok: false, reason: "inactive" });
  });

  it("enforces the date range", () => {
    const s = snapshot({ now: new Date("2026-12-06T12:00:00Z") });
    expect(validateDiscount(rule({ startsAt: new Date("2026-12-07T00:00:00Z") }), s, noUsage)).toEqual({
      ok: false, reason: "not_started",
    });
    expect(validateDiscount(rule({ endsAt: new Date("2026-12-05T23:59:00Z") }), s, noUsage)).toEqual({
      ok: false, reason: "expired",
    });
    // Inside the window (Asia/Dhaka instants: 2026-12-06 12:00 UTC = 18:00 Dhaka).
    expect(validateDiscount(
      rule({ startsAt: new Date("2026-12-06T00:00:00Z"), endsAt: new Date("2026-12-06T23:59:59Z") }),
      s, noUsage,
    )).toEqual({ ok: true });
  });

  it("enforces minimum subtotal and minimum quantity", () => {
    expect(validateDiscount(rule({ minSubtotalPaisa: 300000 }), snapshot(), noUsage)).toEqual({
      ok: false, reason: "min_subtotal",
    });
    expect(validateDiscount(rule({ minSubtotalPaisa: 250000 }), snapshot(), noUsage)).toEqual({ ok: true });
    expect(validateDiscount(rule({ minQuantity: 4 }), snapshot(), noUsage)).toEqual({
      ok: false, reason: "min_quantity",
    });
    expect(validateDiscount(rule({ minQuantity: 3 }), snapshot(), noUsage)).toEqual({ ok: true });
  });

  it("enforces first-order-only", () => {
    const r = rule({ firstOrderOnly: true });
    expect(validateDiscount(r, snapshot({ isFirstOrder: true }), noUsage)).toEqual({ ok: true });
    expect(validateDiscount(r, snapshot({ isFirstOrder: false }), noUsage)).toEqual({
      ok: false, reason: "first_order_only",
    });
  });

  it("enforces total and per-customer usage limits", () => {
    const r = rule({ usageLimitTotal: 2, usageLimitPerCustomer: 1 });
    expect(validateDiscount(r, snapshot(), { total: 2, perCustomer: 0 })).toEqual({
      ok: false, reason: "usage_limit_total",
    });
    expect(validateDiscount(r, snapshot(), { total: 1, perCustomer: 1 })).toEqual({
      ok: false, reason: "usage_limit_customer",
    });
    expect(validateDiscount(r, snapshot(), { total: 1, perCustomer: 0 })).toEqual({ ok: true });
  });

  it("enforces the customer group", () => {
    const r = rule({ customerGroup: "wholesale" });
    expect(validateDiscount(r, snapshot({ customerGroup: "wholesale" }), noUsage)).toEqual({ ok: true });
    expect(validateDiscount(r, snapshot({ customerGroup: "retail" }), noUsage)).toEqual({
      ok: false, reason: "customer_group",
    });
    expect(validateDiscount(r, snapshot(), noUsage)).toEqual({ ok: false, reason: "customer_group" });
  });
});

describe("stacking and the never-negative rule (§11)", () => {
  it("applies one code plus an automatic discount by default", () => {
    const code = rule({ id: "c1", code: "SAVE10", valueBps: 1000 });
    const auto = rule({ id: "a1", code: null, name: "Auto 5%", type: "percentage", valueBps: 500, isAutomatic: true });
    const result = applyDiscounts({ codeDiscounts: [code], automaticDiscounts: [auto], snapshot: snapshot() });
    expect(result.discountPaisa).toBe(25000 + 12500);
    expect(result.freeShipping).toBe(false);
    expect(result.codeDiscount?.code).toBe("SAVE10");
    expect(result.applied).toHaveLength(2);
  });

  it("refuses a second code when maxCodesPerOrder is 1", () => {
    const code = rule({ id: "c1", code: "SAVE10" });
    const code2 = rule({ id: "c2", code: "EXTRA5", name: "Extra 5%", valueBps: 500 });
    expect(() => applyDiscounts({ codeDiscounts: [code, code2], automaticDiscounts: [], snapshot: snapshot() })).toThrow(
      /Only 1 discount code/
    );
  });

  it("allows two codes when the setting raises the limit", () => {
    const code = rule({ id: "c1", code: "SAVE10" });
    const code2 = rule({ id: "c2", code: "EXTRA5", name: "Extra 5%", valueBps: 500 });
    const result = applyDiscounts({ codeDiscounts: [code, code2], automaticDiscounts: [], snapshot: snapshot(), maxCodesPerOrder: 2 });
    expect(result.discountPaisa).toBe(25000 + 12500);
  });

  it("clamps the combined discount at the subtotal — the total can never go negative", () => {
    const big1 = rule({ id: "c1", code: "BIG1", type: "fixed", valueBps: null, valuePaisa: 200000 });
    const big2 = rule({ id: "a1", code: null, name: "Auto big", type: "fixed", valueBps: null, valuePaisa: 200000, isAutomatic: true });
    const result = applyDiscounts({ codeDiscounts: [big1], automaticDiscounts: [big2], snapshot: snapshot() });
    expect(result.discountPaisa).toBe(250000); // subtotal, not 400000
    const lineSum = result.lineAmounts.reduce((n, l) => n + l.amountPaisa, 0);
    expect(lineSum).toBe(250000);
    expect(orderSubtotal(snapshot()) - result.discountPaisa).toBe(0);
  });

  it("free shipping stacks with a merchandise code", () => {
    const code = rule({ id: "c1", code: "SAVE10", valueBps: 1000 });
    const ship = rule({ id: "a1", code: null, name: "Free delivery", type: "free_shipping", valueBps: null, isAutomatic: true });
    const result = applyDiscounts({ codeDiscounts: [code], automaticDiscounts: [ship], snapshot: snapshot() });
    expect(result.discountPaisa).toBe(25000);
    expect(result.freeShipping).toBe(true);
  });

  it("a discount that computes to zero is not applied", () => {
    const zero = rule({ id: "c1", code: "ZERO", type: "fixed", valueBps: null, valuePaisa: 0 });
    const result = applyDiscounts({ codeDiscounts: [zero], automaticDiscounts: [], snapshot: snapshot() });
    expect(result.applied).toHaveLength(0);
    expect(result.discountPaisa).toBe(0);
  });
});
