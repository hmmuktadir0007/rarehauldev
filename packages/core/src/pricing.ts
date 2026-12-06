/**
 * Pricing rules — spec §8.4 and §6.1.
 * Rounding default: round UP to the nearest 10 BDT (1000 paisa).
 */
import { assertPaisa, toPaisa } from "./money";

/** Round paisa UP to the nearest step (default step = 1000 paisa = ৳10). */
export function roundUpToStep(paisa: number, stepPaisa = 1000): number {
  assertPaisa(paisa);
  if (!Number.isInteger(stepPaisa) || stepPaisa <= 0) throw new Error("Step must be a positive integer");
  return Math.ceil(paisa / stepPaisa) * stepPaisa;
}

/** Spec §8.4: round up to nearest 10 BDT, ending in 9 or 0 as configured. */
export function roundUpToNearest10(paisa: number, ending: "0" | "9" = "0"): number {
  const rounded = roundUpToStep(paisa, 1000);
  if (ending === "9") {
    // ৳1,250 -> ৳1,249 (nearest 10 ending in 9, rounding up means next 9-ending value >= price)
    if (rounded === 0) return 900; // smallest 9-ending price is ৳9
    return rounded - 100;
  }
  return rounded;
}

export interface MarkupInput {
  /** Converted price in paisa (after FX conversion). */
  convertedPaisa: number;
  /** Markup percent, integer 0-1000. */
  markupPercent: number;
  /** Fixed fee in paisa. */
  fixedFeePaisa?: number;
  ending?: "0" | "9";
}

/**
 * Spec §8.4: final price = converted price x (1 + markup%) + fixed fee,
 * then rounded by the rounding rule. The calculation is shown on the
 * review screen, so the breakdown is returned alongside the final price.
 */
export function applyMarkup(input: MarkupInput): {
  convertedPaisa: number;
  markupPaisa: number;
  fixedFeePaisa: number;
  beforeRoundingPaisa: number;
  finalPaisa: number;
} {
  const { convertedPaisa, markupPercent, fixedFeePaisa = 0, ending = "0" } = input;
  assertPaisa(convertedPaisa);
  assertPaisa(fixedFeePaisa);
  if (!Number.isInteger(markupPercent) || markupPercent < 0 || markupPercent > 1000) {
    throw new Error("Markup percent must be an integer between 0 and 1000");
  }
  // Integer-only: markup = converted * pct / 100, rounded half-up.
  const markupPaisa = Math.floor((convertedPaisa * markupPercent + 50) / 100);
  const beforeRoundingPaisa = convertedPaisa + markupPaisa + fixedFeePaisa;
  return {
    convertedPaisa,
    markupPaisa,
    fixedFeePaisa,
    beforeRoundingPaisa,
    finalPaisa: roundUpToNearest10(beforeRoundingPaisa, ending),
  };
}

/** Accept a price typed with a comma ("1,250") and normalise to paisa. */
export function parsePriceInput(input: string): number {
  return toPaisa(input);
}

/** Spec §6.1: price must be > 0 and <= 10,000,000 BDT (configurable max). */
export function validatePrice(paisa: number, maxBdt = 10_000_000): string | null {
  if (!Number.isInteger(paisa)) return "Price must be a whole number of paisa";
  if (paisa <= 0) return "Price must be greater than 0";
  if (paisa > maxBdt * 100) return `Price must be at most ${maxBdt.toLocaleString("en-IN")} BDT`;
  return null;
}

/** Compare-at price must be >= price when set. Returns error or null. */
export function validateCompareAt(pricePaisa: number, compareAtPaisa: number | null | undefined): string | null {
  if (compareAtPaisa == null) return null;
  if (!Number.isInteger(compareAtPaisa)) return "Compare-at price must be a whole number of paisa";
  if (compareAtPaisa < pricePaisa) return "Compare-at price must be greater than or equal to the price";
  return null;
}
