/**
 * Pure bulk price-change validation (Phase 5, spec §6.3). Kept out of the
 * "use server" module because server-action files may only export async
 * functions.
 */
import type { BulkOp } from "@ecommerce/db/catalogue";

/** Validate a bulk price-change op (percent 0…500, or a fixed BDT amount). */
export function validatePriceChangeOp(op: Extract<BulkOp, { type: "priceChange" }>): string | null {
  if (op.mode === "percent") {
    if (!Number.isFinite(op.value) || op.value <= 0 || op.value > 500) {
      return "Enter a percentage between 0 and 500 (e.g. 10 for +10%, 20 for −20%).";
    }
  } else {
    if (!Number.isFinite(op.value) || op.value <= 0 || op.value > 10_000_000) {
      return "Enter a fixed amount above ৳0 and at most ৳10,000,000.";
    }
  }
  return null;
}
