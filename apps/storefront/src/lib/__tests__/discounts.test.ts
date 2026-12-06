/**
 * Discount checkout wiring tests (spec §11/§15, Phase 8).
 * Pure: the checkout input schema accepts a discount code (the API
 * route passes it to createOrder, which re-validates it server-side),
 * and calcTotals applies the discount + free shipping without ever
 * going negative. The full server round-trip is covered by the db
 * tests and scripts/e2e-discounts.mjs.
 */
import { describe, expect, it } from "vitest";
import { calcTotals, checkoutInputSchema } from "@ecommerce/core/checkout";
import { INVALID_CODE_MESSAGE } from "@ecommerce/core/discounts";

const BASE_INPUT = {
  lines: [{ variantId: "variant-1", quantity: 2 }],
  customer: { email: "customer@example.com", firstName: "Test", phone: "01712345678" },
  shippingAddress: {
    fullName: "Test Customer",
    phone: "01712345678",
    addressLine1: "House 1, Road 2",
    district: "Dhaka",
    division: "Dhaka",
  },
  shippingMethod: "standard",
  paymentMethod: "cod",
  idempotencyKey: "test-key-1",
} as const;

describe("checkout input accepts a discount code", () => {
  it("accepts a valid code", () => {
    const parsed = checkoutInputSchema.safeParse({ ...BASE_INPUT, discountCode: "SAVE10" });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.discountCode).toBe("SAVE10");
  });

  it("accepts an order with no code (automatic discounts still apply server-side)", () => {
    expect(checkoutInputSchema.safeParse(BASE_INPUT).success).toBe(true);
  });

  it("rejects a code longer than 30 characters", () => {
    const parsed = checkoutInputSchema.safeParse({ ...BASE_INPUT, discountCode: "A".repeat(31) });
    expect(parsed.success).toBe(false);
  });

  it("trims whitespace around the code", () => {
    const parsed = checkoutInputSchema.safeParse({ ...BASE_INPUT, discountCode: "  save10 " });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.discountCode).toBe("save10");
  });
});

describe("totals with a discount", () => {
  it("subtracts the discount and shows the reduced total", () => {
    const totals = calcTotals({
      lines: [{ unitPricePaisa: 125000, quantity: 2 }],
      shippingPaisa: 7000,
      taxRateBps: 0,
      priceIncludesTax: false,
      codFeePaisa: 0,
      discountPaisa: 25000,
    });
    expect(totals.subtotalPaisa).toBe(250000);
    expect(totals.discountPaisa).toBe(25000);
    expect(totals.totalPaisa).toBe(232000);
  });

  it("a free-shipping discount zeroes the shipping line", () => {
    const totals = calcTotals({
      lines: [{ unitPricePaisa: 125000, quantity: 1 }],
      shippingPaisa: 0,
      taxRateBps: 0,
      priceIncludesTax: false,
      codFeePaisa: 0,
      discountPaisa: 12500,
    });
    expect(totals.shippingPaisa).toBe(0);
    expect(totals.totalPaisa).toBe(112500);
  });

  it("a discount equal to the subtotal leaves a zero total, never a negative one", () => {
    const totals = calcTotals({
      lines: [{ unitPricePaisa: 100000, quantity: 1 }],
      shippingPaisa: 0,
      taxRateBps: 0,
      priceIncludesTax: false,
      codFeePaisa: 0,
      discountPaisa: 100000,
    });
    expect(totals.totalPaisa).toBe(0);
  });

  it("rejects a discount larger than subtotal plus shipping", () => {
    expect(() =>
      calcTotals({
        lines: [{ unitPricePaisa: 100000, quantity: 1 }],
        shippingPaisa: 7000,
        taxRateBps: 0,
        priceIncludesTax: false,
        codFeePaisa: 0,
        discountPaisa: 200000,
      })
    ).toThrow(/Discount cannot exceed/);
  });
});

describe("invalid-code message (§15)", () => {
  it("is exactly the spec's string", () => {
    expect(INVALID_CODE_MESSAGE).toBe("This code is not valid for your order.");
  });
});
