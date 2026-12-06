/**
 * Inventory service — spec §9 (Phase 6).
 * The ONLY inventory write path besides catalogue.adjustInventory (which
 * stays for staff adjustments). Stock is reserved with ONE raw
 * conditional update, so concurrent checkouts can never oversell:
 *   UPDATE inventory_levels SET reserved = reserved + $qty
 *   WHERE variant_id = $v AND location_id = $l AND on_hand - reserved >= $qty
 * Raw SQL is parameterised (Prisma template literals) — never interpolated.
 * DB check constraints (onHand >= 0, reserved >= 0) backstop every write.
 */
import { prisma } from "../prisma/client";
import type { Prisma } from "@prisma/client";
import { getDefaultLocation } from "./catalogue";
import { triggerLowStockAlert } from "./notifications";

type Db = Prisma.TransactionClient | typeof prisma;

export interface StockLevel {
  variantId: string;
  locationId: string;
  onHand: number;
  reserved: number;
  available: number;
  lowStockThreshold: number;
  trackInventory: boolean;
  allowBackorder: boolean;
}

export type ReserveResult =
  | { ok: true; backordered?: boolean }
  | { ok: false; available: number };

async function resolveLocationId(locationId?: string, tx?: Db): Promise<string> {
  if (locationId) return locationId;
  // getDefaultLocation uses the shared client; inside a transaction the
  // default location already exists (created at seed / first catalogue
  // write), so reading it through the shared client is safe.
  void tx;
  const loc = await getDefaultLocation();
  return loc.id;
}

async function loadLevel(db: Db, variantId: string, locationId: string) {
  return db.inventoryLevel.findUnique({
    where: { variantId_locationId: { variantId, locationId } },
  });
}

export async function getAvailable(variantId: string, locationId?: string): Promise<StockLevel> {
  const locId = await resolveLocationId(locationId);
  const level = await prisma.inventoryLevel.findUnique({
    where: { variantId_locationId: { variantId, locationId: locId } },
  });
  const onHand = level?.onHand ?? 0;
  const reserved = level?.reserved ?? 0;
  return {
    variantId,
    locationId: locId,
    onHand,
    reserved,
    available: level && !level.trackInventory ? Number.MAX_SAFE_INTEGER : Math.max(0, onHand - reserved),
    lowStockThreshold: level?.lowStockThreshold ?? 0,
    trackInventory: level?.trackInventory ?? true,
    allowBackorder: level?.allowBackorder ?? false,
  };
}

/**
 * Reserve stock in one conditional update. Respects trackInventory=false
 * (unlimited — no DB change) and allowBackorder (reserves even when the
 * available quantity is short, flagged backordered). Returns the current
 * available quantity when the reservation cannot be made, so the caller
 * can say "Only N left".
 */
export async function reserveStock(
  variantId: string,
  qty: number,
  locationId?: string,
  tx?: Prisma.TransactionClient
): Promise<ReserveResult> {
  if (!Number.isInteger(qty) || qty <= 0) throw new Error("Reservation quantity must be a positive integer");
  const db: Db = tx ?? prisma;
  const locId = await resolveLocationId(locationId, db);
  const level = await loadLevel(db, variantId, locId);
  if (!level) return { ok: false, available: 0 };
  if (!level.trackInventory) return { ok: true };
  const available = Math.max(0, level.onHand - level.reserved);
  if (level.allowBackorder) {
    await db.$executeRaw`UPDATE "inventory_levels" SET "reserved" = "reserved" + ${qty} WHERE "variantId" = ${variantId} AND "locationId" = ${locId}`;
    return { ok: true, backordered: available < qty };
  }
  const updated = await db.$executeRaw`UPDATE "inventory_levels" SET "reserved" = "reserved" + ${qty} WHERE "variantId" = ${variantId} AND "locationId" = ${locId} AND "onHand" - "reserved" >= ${qty}`;
  if (updated === 0) {
    // Re-read: another checkout may have taken the stock since our read.
    const fresh = await loadLevel(db, variantId, locId);
    const freshAvailable = fresh ? Math.max(0, fresh.onHand - fresh.reserved) : 0;
    return { ok: false, available: freshAvailable };
  }
  return { ok: true };
}

/** Release a reservation (payment failed / expired / cancelled). Never drops reserved below 0. */
export async function releaseReservation(
  variantId: string,
  qty: number,
  locationId?: string,
  tx?: Prisma.TransactionClient
): Promise<{ ok: boolean; available: number }> {
  if (!Number.isInteger(qty) || qty <= 0) throw new Error("Release quantity must be a positive integer");
  const db: Db = tx ?? prisma;
  const locId = await resolveLocationId(locationId, db);
  const level = await loadLevel(db, variantId, locId);
  if (!level) return { ok: false, available: 0 };
  if (!level.trackInventory) return { ok: true, available: Number.MAX_SAFE_INTEGER };
  const releasable = Math.min(qty, level.reserved);
  if (releasable <= 0) return { ok: true, available: Math.max(0, level.onHand - level.reserved) };
  await db.$executeRaw`UPDATE "inventory_levels" SET "reserved" = "reserved" - ${releasable} WHERE "variantId" = ${variantId} AND "locationId" = ${locId} AND "reserved" >= ${releasable}`;
  const fresh = await loadLevel(db, variantId, locId);
  return { ok: true, available: fresh ? Math.max(0, fresh.onHand - fresh.reserved) : 0 };
}

/**
 * Payment confirmed: convert the reservation into a sale — onHand and
 * reserved both drop by qty in ONE conditional update. Both stay >= 0
 * by the DB constraints; the update fails closed if the reservation is
 * already gone (e.g. it expired first).
 */
export async function convertReservationToSale(
  variantId: string,
  qty: number,
  locationId?: string,
  tx?: Prisma.TransactionClient
): Promise<{ ok: boolean; available: number }> {
  if (!Number.isInteger(qty) || qty <= 0) throw new Error("Sale quantity must be a positive integer");
  const db: Db = tx ?? prisma;
  const locId = await resolveLocationId(locationId, db);
  const level = await loadLevel(db, variantId, locId);
  if (!level) return { ok: false, available: 0 };
  if (!level.trackInventory) return { ok: true, available: Number.MAX_SAFE_INTEGER };
  const updated = await db.$executeRaw`UPDATE "inventory_levels" SET "onHand" = "onHand" - ${qty}, "reserved" = "reserved" - ${qty} WHERE "variantId" = ${variantId} AND "locationId" = ${locId} AND "reserved" >= ${qty} AND "onHand" >= ${qty}`;
  if (updated === 0) {
    const fresh = await loadLevel(db, variantId, locId);
    return { ok: false, available: fresh ? Math.max(0, fresh.onHand - fresh.reserved) : 0 };
  }
  return { ok: true, available: Math.max(0, level.onHand - qty - (level.reserved - qty)) };
}

/** Add stock back (refund / return / manual restock). Reason is recorded in the audit log when an actor is given. */
export async function restock(
  variantId: string,
  qty: number,
  locationId?: string,
  reason: string = "return",
  actor?: { id: string },
  tx?: Prisma.TransactionClient
): Promise<StockLevel> {
  if (!Number.isInteger(qty) || qty <= 0) throw new Error("Restock quantity must be a positive integer");
  const db: Db = tx ?? prisma;
  const locId = await resolveLocationId(locationId, db);
  const level = await db.inventoryLevel.upsert({
    where: { variantId_locationId: { variantId, locationId: locId } },
    update: { onHand: { increment: qty } },
    create: { variantId, locationId: locId, onHand: qty, reserved: 0, lowStockThreshold: 0, trackInventory: true, allowBackorder: false },
  });
  if (actor) {
    const variant = await db.variant.findUnique({ where: { id: variantId }, select: { sku: true } });
    const user = await db.user.findUnique({ where: { id: actor.id }, select: { id: true } }).catch(() => null);
    if (user) {
      await db.auditLog.create({
        data: {
          userId: actor.id,
          action: "stock.adjust",
          entity: "InventoryLevel",
          entityId: level.id,
          before: { onHand: level.onHand - qty, sku: variant?.sku },
          after: { onHand: level.onHand, reason },
        },
      });
    }
  }
  return {
    variantId,
    locationId: locId,
    onHand: level.onHand,
    reserved: level.reserved,
    available: Math.max(0, level.onHand - level.reserved),
    lowStockThreshold: level.lowStockThreshold,
    trackInventory: level.trackInventory,
    allowBackorder: level.allowBackorder,
  };
}

/**
 * True when the available quantity is at or below the low-stock
 * threshold. Called after every stock change; when low, a low-stock
 * alert is recorded (template only — sending is not connected).
 */
export async function checkLowStock(variantId: string, locationId?: string): Promise<boolean> {
  const level = await getAvailable(variantId, locationId);
  if (!level.trackInventory) return false;
  const isLow = level.available <= level.lowStockThreshold;
  if (isLow) {
    const variant = await prisma.variant.findUnique({ where: { id: variantId }, select: { sku: true } });
    await triggerLowStockAlert({
      variantId,
      sku: variant?.sku ?? variantId,
      available: level.available,
      threshold: level.lowStockThreshold,
    }).catch(() => undefined); // a failed alert record never blocks the sale
  }
  return isLow;
}
