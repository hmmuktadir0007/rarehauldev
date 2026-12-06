/**
 * Inventory — spec §5.1 and §9.
 * available = on_hand - reserved (computed, never negative).
 * Reservation uses a conditional update: it only succeeds when
 * on_hand - reserved >= qty, so concurrent checkouts can never oversell.
 * The DB enforces on_hand >= 0 AND reserved >= 0 (see Prisma schema).
 */

export interface InventoryLevel {
  variantId: string;
  locationId: string;
  onHand: number;
  reserved: number;
  lowStockThreshold: number;
  trackInventory: boolean;
  allowBackorder: boolean;
}

export function available(level: Pick<InventoryLevel, "onHand" | "reserved">): number {
  return Math.max(0, level.onHand - level.reserved);
}

export function isLowStock(level: InventoryLevel): boolean {
  return available(level) <= level.lowStockThreshold;
}

export type ReserveResult =
  | { ok: true; level: InventoryLevel }
  | { ok: false; available: number; reason: string };

/**
 * Pure-function mirror of the conditional SQL update in §9:
 *   UPDATE inventory SET reserved = reserved + $qty
 *   WHERE variant_id = $id AND location_id = $loc AND on_hand - reserved >= $qty
 * Zero rows updated => the order fails with "Only N left".
 */
export function reserve(level: InventoryLevel, qty: number): ReserveResult {
  if (!Number.isInteger(qty) || qty <= 0) {
    return { ok: false, available: available(level), reason: "Quantity must be a positive integer" };
  }
  if (!level.trackInventory) {
    // Untouched stock: reservation is a no-op that always succeeds.
    return { ok: true, level };
  }
  const avail = available(level);
  if (avail < qty && !level.allowBackorder) {
    return { ok: false, available: avail, reason: `Only ${avail} left` };
  }
  return { ok: true, level: { ...level, reserved: level.reserved + qty } };
}

/** Payment confirmed: convert the reservation into a sale. */
export function commitSale(level: InventoryLevel, qty: number): InventoryLevel {
  if (qty > level.reserved) throw new Error("Cannot commit more than reserved");
  if (qty > level.onHand) throw new Error("Cannot commit more than on hand");
  return { ...level, onHand: level.onHand - qty, reserved: level.reserved - qty };
}

/** Payment failed / expired / cancelled: release the reservation. */
export function releaseReservation(level: InventoryLevel, qty: number): InventoryLevel {
  if (qty > level.reserved) throw new Error("Cannot release more than reserved");
  return { ...level, reserved: level.reserved - qty };
}

/** Staff stock adjustment — a reason is required (spec §9) and logged. */
export const STOCK_ADJUST_REASONS = ["received", "damaged", "correction", "transfer", "other"] as const;
export type StockAdjustReason = (typeof STOCK_ADJUST_REASONS)[number];

export function adjustStock(
  level: InventoryLevel,
  delta: number,
  reason: StockAdjustReason
): { level: InventoryLevel; reason: StockAdjustReason } {
  if (!STOCK_ADJUST_REASONS.includes(reason)) throw new Error(`Invalid stock adjustment reason: ${reason}`);
  if (!Number.isInteger(delta)) throw new Error("Stock adjustment must be a whole number");
  const next = level.onHand + delta;
  if (next < 0) throw new Error("Stock adjustment would take on-hand below zero");
  if (next < level.reserved) throw new Error("Stock adjustment would take on-hand below reserved");
  return { level: { ...level, onHand: next }, reason };
}
