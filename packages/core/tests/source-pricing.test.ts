/**
 * Source-import pricing — spec §8.4. Pins the exact rounding rule:
 * nearest-10-ending-9 means the smallest 9-ending BDT value >= the
 * input, so ৳1,250 → ৳1,259 (NOT ৳1,249 as core/pricing's
 * roundUpToNearest10("9") gives at exact multiples — see the header of
 * source-pricing.ts for why the two differ).
 */
import { describe, it, expect } from "vitest";
import {
  convertToBdtPaisa,
  applyMarkup,
  roundPrice,
  priceImportedVariant,
  UnknownCurrencyError,
} from "../src/source-pricing";

describe("convertToBdtPaisa", () => {
  it("converts minor units with the manual rate (round to integer paisa)", () => {
    // USD 12.50 → 1250 minor units × 121.5 BDT/USD = 151875 paisa.
    expect(convertToBdtPaisa(1250, "USD", { USD: { rate: 121.5, date: "2026-12-06" } })).toEqual({
      paisa: 151875,
      rate: 121.5,
      rateDate: "2026-12-06",
    });
  });

  it("rounds a fractional result half-up", () => {
    // 333 minor × 0.5 = 166.5 → 167 paisa.
    expect(convertToBdtPaisa(333, "XXX", { XXX: { rate: 0.5, date: "2026-12-01" } }).paisa).toBe(167);
  });

  it("BDT converts at rate 1 without a rate entry", () => {
    expect(convertToBdtPaisa(125000, "BDT", {}).paisa).toBe(125000);
    expect(convertToBdtPaisa(125000, "bdt", {}).rate).toBe(1);
  });

  it("throws a typed error for an unknown currency", () => {
    let caught: unknown;
    try {
      convertToBdtPaisa(1000, "USD", {});
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UnknownCurrencyError);
    expect((caught as Error).message).toBe("No exchange rate set for USD");
    expect((caught as UnknownCurrencyError).currency).toBe("USD");
  });

  it("rejects a non-positive or missing rate entry", () => {
    expect(() => convertToBdtPaisa(100, "USD", { USD: { rate: 0, date: "2026-12-06" } })).toThrow(
      "No exchange rate set for USD",
    );
  });
});

describe("applyMarkup", () => {
  it("applies percent markup plus a fixed fee in integer paisa", () => {
    expect(applyMarkup(100000, 10, 5000)).toBe(115000);
    expect(applyMarkup(100000, 0, 0)).toBe(100000);
  });

  it("rounds the markup share half-up", () => {
    // 333 × 10% = 33.3 → 33.
    expect(applyMarkup(333, 10, 0)).toBe(366);
    // 335 × 10% = 33.5 → 34.
    expect(applyMarkup(335, 10, 0)).toBe(369);
  });

  it("rejects negative markup or fee", () => {
    expect(() => applyMarkup(1000, -1, 0)).toThrow("markupPct must be a number >= 0");
    expect(() => applyMarkup(1000, 0, -1)).toThrow("fixedFeePaisa must be a non-negative integer");
  });
});

describe("roundPrice", () => {
  it("nearest10-end9: ৳1,250 → ৳1,259 (pinned by the task)", () => {
    expect(roundPrice(125000, { mode: "nearest10-end9" })).toBe(125900);
  });

  it("nearest10-end9: values already ending in 9 stay put", () => {
    expect(roundPrice(124900, { mode: "nearest10-end9" })).toBe(124900);
    expect(roundPrice(125900, { mode: "nearest10-end9" })).toBe(125900);
  });

  it("nearest10-end9: non-multiples round up to the next 9-ending value", () => {
    expect(roundPrice(125100, { mode: "nearest10-end9" })).toBe(125900);
    // ৳1,259.50 is already past ৳1,259, so the next 9-ending value is ৳1,269.
    expect(roundPrice(125950, { mode: "nearest10-end9" })).toBe(126900);
    expect(roundPrice(125901, { mode: "nearest10-end9" })).toBe(126900);
    expect(roundPrice(0, { mode: "nearest10-end9" })).toBe(900); // smallest 9-ending price is ৳9
  });

  it("nearest10-end0: ceil to the next multiple of 1000 paisa", () => {
    expect(roundPrice(125000, { mode: "nearest10-end0" })).toBe(125000);
    expect(roundPrice(125100, { mode: "nearest10-end0" })).toBe(126000);
    expect(roundPrice(125001, { mode: "nearest10-end0" })).toBe(126000);
  });

  it("none: no rounding", () => {
    expect(roundPrice(125123, { mode: "none" })).toBe(125123);
  });
});

describe("priceImportedVariant", () => {
  it("returns the full breakdown for the review screen", () => {
    const out = priceImportedVariant({
      sourcePriceMinor: 1000, // USD 10.00
      sourceCurrency: "USD",
      rates: { USD: { rate: 120, date: "2026-12-06" } },
      markupPct: 10,
      fixedFeePaisa: 5000,
      rounding: "nearest10-end9",
    });
    // converted 1000 × 120 = 120000; +10% = 132000; +5000 = 137000 → ৳1,379.
    expect(out).toEqual({
      sourcePriceMinor: 1000,
      sourceCurrency: "USD",
      rate: 120,
      rateDate: "2026-12-06",
      convertedPaisa: 120000,
      markupPct: 10,
      fixedFeePaisa: 5000,
      finalPaisa: 137900,
      shippingWarning: true,
    });
  });

  it("defaults (no markup, no fee) still apply the 9-ending rounding", () => {
    const out = priceImportedVariant({
      sourcePriceMinor: 125000,
      sourceCurrency: "BDT",
      rates: {},
      markupPct: 0,
      fixedFeePaisa: 0,
      rounding: "nearest10-end9",
    });
    expect(out.finalPaisa).toBe(125900);
    expect(out.shippingWarning).toBe(true);
  });

  it("throws the typed unknown-currency error", () => {
    expect(() =>
      priceImportedVariant({
        sourcePriceMinor: 5000,
        sourceCurrency: "CNY",
        rates: {},
        markupPct: 0,
        fixedFeePaisa: 0,
        rounding: "nearest10-end9",
      }),
    ).toThrow("No exchange rate set for CNY");
  });
});
