/**
 * Source-import pricing — spec §8.4 (Phase 7). Pure functions, no I/O.
 * Money is integer paisa throughout; no floating-point money math is
 * left unrounded (every step lands on an integer paisa value).
 *
 * Pipeline for one imported variant:
 *   source price (minor units of the source currency)
 *     → convertToBdtPaisa (admin-set manual exchange rate)
 *     → applyMarkup (converted × (1 + markup%) + fixed fee)
 *     → roundPrice (rounding rule from import settings)
 *
 * Shipping and customs are NOT included unless entered manually — the
 * review screen must warn about this (see `shippingWarning` on the
 * breakdown returned by `priceImportedVariant`).
 *
 * ROUNDING RULE — "nearest10-end9" (the default):
 *   The final price is the smallest BDT amount >= the input whose
 *   whole-BDT part ends in the digit 9 (paisa ≡ 900 mod 1000).
 *   Computed as: ceil to the next multiple of 1000 paisa, minus 100
 *   paisa (৳1); if that falls below the input, add 1000 paisa.
 *   Examples: ৳1,250 → ৳1,259 · ৳1,251 → ৳1,259 · ৳1,249 → ৳1,249.
 *   NOTE: this differs from `roundUpToNearest10(paisa, "9")` in
 *   core/pricing.ts, which returns ৳1,249 for ৳1,250 (it rounds DOWN at
 *   exact multiples of ৳10). The task pins ৳1,250 → ৳1,259, so this
 *   module implements "next 9-ending value >= price" and the import
 *   flow uses this module, not the core helper.
 * "nearest10-end0": ceil to the next multiple of 1000 paisa
 *   (exact multiples stay put: ৳1,250 → ৳1,250 · ৳1,251 → ৳1,260).
 * "none": no rounding at all.
 */

export type RoundingRule = "nearest10-end9" | "nearest10-end0" | "none";

export interface ExchangeRate {
  /** BDT per 1 unit of the source currency (e.g. 121.5 BDT per USD). */
  rate: number;
  /** Date the rate was set, ISO date string (shown on the review screen). */
  date: string;
}

export type ExchangeRates = Record<string, ExchangeRate>;

export class UnknownCurrencyError extends Error {
  readonly currency: string;
  constructor(currency: string) {
    super(`No exchange rate set for ${currency}`);
    this.name = "UnknownCurrencyError";
    this.currency = currency;
  }
}

function assertPaisa(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer number of paisa`);
  }
}

/**
 * Convert a source price to BDT paisa.
 * `sourceMinor` is minor units of the source currency, `rate` is BDT per
 * 1 unit of that currency, so converted paisa = round(sourceMinor × rate).
 * BDT converts at rate 1. A currency with no rate throws
 * UnknownCurrencyError — the service turns that into a `needs_review`
 * item ("No exchange rate set for USD"), never a guessed price.
 */
export function convertToBdtPaisa(
  sourceMinor: number,
  sourceCurrency: string,
  rates: ExchangeRates,
): { paisa: number; rate: number; rateDate: string } {
  if (!Number.isInteger(sourceMinor) || sourceMinor < 0) {
    throw new Error("sourceMinor must be a non-negative integer");
  }
  const currency = (sourceCurrency ?? "").trim().toUpperCase();
  if (currency === "" || currency === "BDT") {
    return { paisa: sourceMinor, rate: 1, rateDate: rates.BDT?.date ?? new Date().toISOString().slice(0, 10) };
  }
  const entry = rates[currency];
  if (!entry || typeof entry.rate !== "number" || !(entry.rate > 0)) {
    throw new UnknownCurrencyError(currency);
  }
  return { paisa: Math.round(sourceMinor * entry.rate), rate: entry.rate, rateDate: entry.date };
}

/**
 * converted × (1 + markupPct/100) + fixedFeePaisa, as integer paisa.
 * The markup share is rounded half-up to the nearest paisa.
 */
export function applyMarkup(convertedPaisa: number, markupPct: number, fixedFeePaisa: number): number {
  assertPaisa(convertedPaisa, "convertedPaisa");
  assertPaisa(fixedFeePaisa, "fixedFeePaisa");
  if (typeof markupPct !== "number" || !Number.isFinite(markupPct) || markupPct < 0) {
    throw new Error("markupPct must be a number >= 0");
  }
  const markupPaisa = Math.round((convertedPaisa * markupPct) / 100);
  return convertedPaisa + markupPaisa + fixedFeePaisa;
}

/** Round integer paisa by the import rounding rule (see header). */
export function roundPrice(paisa: number, rule: { mode: RoundingRule }): number {
  assertPaisa(paisa, "paisa");
  if (rule.mode === "none") return paisa;
  if (rule.mode === "nearest10-end0") {
    return Math.ceil(paisa / 1000) * 1000;
  }
  // nearest10-end9: smallest 9-ending BDT value >= paisa.
  let rounded = Math.ceil(paisa / 1000) * 1000 - 100;
  if (rounded < paisa) rounded += 1000;
  return rounded;
}

export interface PriceBreakdown {
  sourcePriceMinor: number;
  sourceCurrency: string;
  rate: number;
  rateDate: string;
  convertedPaisa: number;
  markupPct: number;
  fixedFeePaisa: number;
  /** Final store price in BDT paisa (after markup + rounding). */
  finalPaisa: number;
  /**
   * Always true: shipping and customs are NOT included in the price
   * unless entered manually. The review screen must show this warning.
   */
  shippingWarning: true;
}

/**
 * Full pricing breakdown for one imported variant, for the review screen.
 * Throws UnknownCurrencyError when no rate is set for the currency.
 */
export function priceImportedVariant(input: {
  sourcePriceMinor: number;
  sourceCurrency: string;
  rates: ExchangeRates;
  markupPct: number;
  fixedFeePaisa: number;
  rounding: RoundingRule;
}): PriceBreakdown {
  const { paisa: convertedPaisa, rate, rateDate } = convertToBdtPaisa(
    input.sourcePriceMinor,
    input.sourceCurrency,
    input.rates,
  );
  const beforeRounding = applyMarkup(convertedPaisa, input.markupPct, input.fixedFeePaisa);
  return {
    sourcePriceMinor: input.sourcePriceMinor,
    sourceCurrency: (input.sourceCurrency ?? "").trim().toUpperCase() || "BDT",
    rate,
    rateDate,
    convertedPaisa,
    markupPct: input.markupPct,
    fixedFeePaisa: input.fixedFeePaisa,
    finalPaisa: roundPrice(beforeRounding, { mode: input.rounding }),
    shippingWarning: true,
  };
}
