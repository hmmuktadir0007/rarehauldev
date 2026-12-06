import { describe, expect, it } from "vitest";
import { applyMarkup, parsePriceInput, roundUpToNearest10, roundUpToStep, validateCompareAt, validatePrice } from "../src/pricing.js";

describe("roundUpToNearest10 (BDT rounding, spec §8.4)", () => {
  it("rounds up to the next ৳10", () => {
    expect(roundUpToNearest10(125001)).toBe(126000); // ৳1,250.01 -> ৳1,260
    expect(roundUpToNearest10(125000)).toBe(125000); // already on a 10
    expect(roundUpToNearest10(1)).toBe(1000);        // ৳0.01 -> ৳10
    expect(roundUpToNearest10(0)).toBe(0);
  });
  it("ending in 9 gives a 9-ending price", () => {
    expect(roundUpToNearest10(125001, "9")).toBe(125900); // ৳1,259
    expect(roundUpToNearest10(125000, "9")).toBe(124900); // ৳1,250 -> ৳1,249
  });
  it("roundUpToStep honours a custom step", () => {
    expect(roundUpToStep(12345, 500)).toBe(12500);
    expect(roundUpToStep(12500, 500)).toBe(12500);
  });
});

describe("applyMarkup (spec §8.4)", () => {
  it("computes converted x (1 + markup%) + fee, then rounds", () => {
    const r = applyMarkup({ convertedPaisa: 100000, markupPercent: 25, fixedFeePaisa: 5000 });
    expect(r.markupPaisa).toBe(25000);
    expect(r.beforeRoundingPaisa).toBe(130000);
    expect(r.finalPaisa).toBe(130000);
  });
  it("rounds the final price up to the nearest 10", () => {
    const r = applyMarkup({ convertedPaisa: 100001, markupPercent: 10 });
    expect(r.beforeRoundingPaisa).toBe(110001);
    expect(r.finalPaisa).toBe(111000);
  });
  it("rejects out-of-range markup", () => {
    expect(() => applyMarkup({ convertedPaisa: 100, markupPercent: 1001 })).toThrow();
  });
});

describe("price validation (spec §6.1)", () => {
  it("accepts a comma-typed price", () => { expect(parsePriceInput("1,250")).toBe(125000); });
  it("price must be > 0 and <= 10,000,000 BDT", () => {
    expect(validatePrice(1)).toBeNull();
    expect(validatePrice(0)).toMatch(/greater than 0/);
    expect(validatePrice(10_000_000 * 100 + 1)).toMatch(/at most/);
    expect(validatePrice(10.5)).toMatch(/whole number/);
  });
  it("compare-at must be >= price", () => {
    expect(validateCompareAt(100000, 150000)).toBeNull();
    expect(validateCompareAt(100000, 99999)).toMatch(/greater than or equal/);
    expect(validateCompareAt(100000, null)).toBeNull();
  });
});
