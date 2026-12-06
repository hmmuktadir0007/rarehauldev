/**
 * Checkout core tests — spec §3.6, §9, §10, §12, §15 (Phase 6).
 * Totals (tax incl/excl), shipping kinds, BD address validation,
 * phone normalisation reuse, order numbers.
 */
import { describe, it, expect } from "vitest";
import {
  BD_DIVISIONS,
  BD_DISTRICTS,
  normalizeDistrict,
  divisionForDistrict,
  checkoutAddressSchema,
  checkoutInputSchema,
  calcTotals,
  shippingQuote,
  ORDER_NUMBER_RE,
  formatOrderNumber,
  type ShippingRateInput,
} from "../src/checkout";

const RATES: ShippingRateInput[] = [
  { method: "standard", kind: "free_above", flatPaisa: 7000, freeAbovePaisa: 200000, estimatedDaysMin: 2, estimatedDaysMax: 3, isActive: true },
  { method: "express", kind: "flat", flatPaisa: 15000, estimatedDaysMin: 1, estimatedDaysMax: 1, isActive: true },
  { method: "pickup", kind: "flat", flatPaisa: 0, estimatedDaysMin: 0, estimatedDaysMax: 0, isActive: true },
  { method: "weighty", kind: "weight", perKgPaisa: 5000, estimatedDaysMin: 2, estimatedDaysMax: 4, isActive: true },
  { method: "old", kind: "flat", flatPaisa: 9999, estimatedDaysMin: 9, estimatedDaysMax: 9, isActive: false },
];

describe("BD divisions and districts", () => {
  it("has 8 divisions and 64 districts", () => {
    expect(BD_DIVISIONS).toHaveLength(8);
    expect(Object.keys(BD_DISTRICTS)).toHaveLength(64);
    for (const d of Object.values(BD_DISTRICTS)) expect(BD_DIVISIONS).toContain(d);
  });

  it("maps every district to its division", () => {
    expect(divisionForDistrict("Dhaka")).toBe("Dhaka");
    expect(divisionForDistrict("Cox's Bazar")).toBe("Chattogram");
    expect(divisionForDistrict("Jashore")).toBe("Khulna");
    expect(divisionForDistrict("Bogura")).toBe("Rajshahi");
    expect(divisionForDistrict("Panchagarh")).toBe("Rangpur");
    expect(divisionForDistrict("Sunamganj")).toBe("Sylhet");
    expect(divisionForDistrict("Sherpur")).toBe("Mymensingh");
    expect(divisionForDistrict("Bhola")).toBe("Barishal");
    expect(divisionForDistrict("Nowhere")).toBeNull();
  });

  it("accepts alias spellings", () => {
    expect(normalizeDistrict("Jessore")).toBe("Jashore");
    expect(normalizeDistrict("Bogra")).toBe("Bogura");
    expect(normalizeDistrict("Chittagong")).toBe("Chattogram");
    expect(normalizeDistrict("comilla")).toBe("Cumilla");
    expect(normalizeDistrict("Nope")).toBeNull();
  });
});

describe("checkoutAddressSchema", () => {
  const base = {
    fullName: "Ayesha Rahman",
    phone: "01712 345678",
    addressLine1: "House 12, Road 5, Dhanmondi",
    district: "Dhaka",
    division: "Dhaka",
    postalCode: "1205",
  };

  it("accepts a valid Dhaka address and normalises the phone", () => {
    const r = checkoutAddressSchema.safeParse(base);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.phone).toBe("+8801712345678");
      expect(r.data.district).toBe("Dhaka");
    }
  });

  it("accepts +880 and hyphenated phones, and district aliases", () => {
    const r = checkoutAddressSchema.safeParse({
      ...base,
      phone: "+880-1712-345-678",
      district: "Jessore",
      division: "Khulna",
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.phone).toBe("+8801712345678");
      expect(r.data.district).toBe("Jashore");
    }
  });

  it("rejects a bad phone, an unknown district, and a division mismatch", () => {
    expect(checkoutAddressSchema.safeParse({ ...base, phone: "12345" }).success).toBe(false);
    expect(checkoutAddressSchema.safeParse({ ...base, district: "Gotham" }).success).toBe(false);
    const mismatch = checkoutAddressSchema.safeParse({ ...base, division: "Sylhet" });
    expect(mismatch.success).toBe(false);
    if (!mismatch.success) {
      expect(mismatch.error.issues.some((i) => i.message.includes("Dhaka division"))).toBe(true);
    }
  });

  it("rejects a bad postcode but allows it to be omitted", () => {
    expect(checkoutAddressSchema.safeParse({ ...base, postalCode: "120" }).success).toBe(false);
    const { postalCode: _omit, ...noPostcode } = base;
    expect(checkoutAddressSchema.safeParse(noPostcode).success).toBe(true);
  });
});

describe("checkoutInputSchema", () => {
  it("rejects empty lines and quantities over 10", () => {
    const good = {
      lines: [{ variantId: "v1", quantity: 2 }],
      customer: { email: "a@example.com" },
      shippingAddress: {
        fullName: "Ayesha Rahman",
        phone: "01712345678",
        addressLine1: "House 12, Road 5",
        district: "Dhaka",
        division: "Dhaka",
      },
      shippingMethod: "standard" as const,
      paymentMethod: "cod",
      idempotencyKey: "key-1",
    };
    expect(checkoutInputSchema.safeParse(good).success).toBe(true);
    expect(checkoutInputSchema.safeParse({ ...good, lines: [] }).success).toBe(false);
    expect(checkoutInputSchema.safeParse({ ...good, lines: [{ variantId: "v1", quantity: 11 }] }).success).toBe(false);
    expect(checkoutInputSchema.safeParse({ ...good, shippingMethod: "rocket" }).success).toBe(false);
  });
});

describe("calcTotals", () => {
  const lines = [
    { unitPricePaisa: 125000, quantity: 2 },
    { unitPricePaisa: 50000, quantity: 1 },
  ]; // subtotal 300000

  it("adds subtotal + shipping + COD fee with zero tax by default", () => {
    const t = calcTotals({ lines, shippingPaisa: 7000, taxRateBps: 0, priceIncludesTax: false, codFeePaisa: 5000 });
    expect(t).toEqual({ subtotalPaisa: 300000, discountPaisa: 0, shippingPaisa: 7000, taxPaisa: 0, codFeePaisa: 5000, totalPaisa: 312000 });
  });

  it("computes tax on (subtotal + shipping) when prices exclude tax", () => {
    // 5% of 307000 = 15350
    const t = calcTotals({ lines, shippingPaisa: 7000, taxRateBps: 500, priceIncludesTax: false, codFeePaisa: 0 });
    expect(t.taxPaisa).toBe(15350);
    expect(t.totalPaisa).toBe(300000 + 7000 + 15350);
  });

  it("extracts tax when prices include tax (total does not grow)", () => {
    // 5% extracted from 307000 = round(307000*500/10500) = 14619
    const t = calcTotals({ lines, shippingPaisa: 7000, taxRateBps: 500, priceIncludesTax: true, codFeePaisa: 0 });
    expect(t.taxPaisa).toBe(14619);
    expect(t.totalPaisa).toBe(307000);
  });

  it("keeps the discount field for Phase 8 and applies it to the tax base", () => {
    const t = calcTotals({ lines, shippingPaisa: 0, taxRateBps: 1000, priceIncludesTax: false, codFeePaisa: 0, discountPaisa: 50000 });
    expect(t.discountPaisa).toBe(50000);
    expect(t.taxPaisa).toBe(25000); // 10% of (300000 - 50000)
    expect(t.totalPaisa).toBe(275000);
  });

  it("rejects non-integer money and a discount larger than the base", () => {
    expect(() => calcTotals({ lines, shippingPaisa: 1.5, taxRateBps: 0, priceIncludesTax: false, codFeePaisa: 0 })).toThrow();
    expect(() =>
      calcTotals({ lines, shippingPaisa: 0, taxRateBps: 0, priceIncludesTax: false, codFeePaisa: 0, discountPaisa: 400000 })
    ).toThrow(/Discount cannot exceed/);
  });
});

describe("shippingQuote", () => {
  it("applies flat, free-above and pickup rates", () => {
    expect(shippingQuote({ zone: RATES, method: "standard", subtotalPaisa: 100000, weightGrams: 500 })).toEqual({
      ratePaisa: 7000,
      estimatedDaysMin: 2,
      estimatedDaysMax: 3,
    });
    expect(shippingQuote({ zone: RATES, method: "standard", subtotalPaisa: 200000, weightGrams: 500 })?.ratePaisa).toBe(0);
    expect(shippingQuote({ zone: RATES, method: "express", subtotalPaisa: 0, weightGrams: 0 })?.ratePaisa).toBe(15000);
    expect(shippingQuote({ zone: RATES, method: "pickup", subtotalPaisa: 0, weightGrams: 0 })?.ratePaisa).toBe(0);
  });

  it("charges weight per started kilogram", () => {
    expect(shippingQuote({ zone: RATES, method: "weighty", subtotalPaisa: 0, weightGrams: 1 })?.ratePaisa).toBe(5000);
    expect(shippingQuote({ zone: RATES, method: "weighty", subtotalPaisa: 0, weightGrams: 1001 })?.ratePaisa).toBe(10000);
  });

  it("returns null for unknown or inactive methods, and accepts a zone object", () => {
    expect(shippingQuote({ zone: RATES, method: "old", subtotalPaisa: 0, weightGrams: 0 })).toBeNull();
    expect(shippingQuote({ zone: RATES, method: "rocket", subtotalPaisa: 0, weightGrams: 0 })).toBeNull();
    expect(shippingQuote({ zone: { rates: RATES }, method: "express", subtotalPaisa: 0, weightGrams: 0 })?.ratePaisa).toBe(15000);
  });
});

describe("order numbers", () => {
  it("formats and validates order numbers", () => {
    expect(formatOrderNumber("ORD", 10001)).toBe("ORD-10001");
    expect(formatOrderNumber("INV", 42)).toBe("INV-42");
    expect(ORDER_NUMBER_RE.test("ORD-10001")).toBe(true);
    expect(ORDER_NUMBER_RE.test("ORD10001")).toBe(false);
    expect(ORDER_NUMBER_RE.test("ord-10001")).toBe(false);
    expect(() => formatOrderNumber("ord", 1)).toThrow();
    expect(() => formatOrderNumber("ORD", 0)).toThrow();
  });
});
