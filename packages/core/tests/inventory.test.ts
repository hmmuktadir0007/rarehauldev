import { describe, expect, it } from "vitest";
import { adjustStock, available, commitSale, isLowStock, releaseReservation, reserve, type InventoryLevel } from "../src/inventory.js";

const level = (over: Partial<InventoryLevel> = {}): InventoryLevel => ({
  variantId: "v1", locationId: "loc-main", onHand: 10, reserved: 0,
  lowStockThreshold: 2, trackInventory: true, allowBackorder: false, ...over,
});

describe("available (spec §9)", () => {
  it("available = on_hand - reserved, never negative", () => {
    expect(available(level())).toBe(10);
    expect(available(level({ onHand: 5, reserved: 3 }))).toBe(2);
    expect(available(level({ onHand: 2, reserved: 5 }))).toBe(0);
  });
  it("low-stock threshold triggers at or below the threshold", () => {
    expect(isLowStock(level({ onHand: 2, reserved: 0 }))).toBe(true);
    expect(isLowStock(level({ onHand: 3, reserved: 0 }))).toBe(false);
  });
});

describe("reserve — conditional update, no overselling (spec §9)", () => {
  it("reserves when stock is available", () => {
    const r = reserve(level(), 4);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.level.reserved).toBe(4); expect(available(r.level)).toBe(6); }
  });
  it("fails with 'Only N left' when not enough stock", () => {
    const r = reserve(level({ onHand: 3 }), 5);
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.available).toBe(3); expect(r.reason).toBe("Only 3 left"); }
  });
  it("the last unit can only be taken once — 50 orders, 10 units, exactly 10 succeed", () => {
    let stock = level({ onHand: 10 });
    let succeeded = 0;
    for (let i = 0; i < 50; i++) {
      const r = reserve(stock, 1);
      if (r.ok) { stock = r.level; succeeded++; }
    }
    expect(succeeded).toBe(10);
    expect(available(stock)).toBe(0);
    expect(stock.reserved).toBe(10);
  });
  it("untracked inventory always reserves", () => {
    expect(reserve(level({ trackInventory: false, onHand: 0 }), 5).ok).toBe(true);
  });
  it("backorder-allowed variants reserve past zero", () => {
    const r = reserve(level({ onHand: 0, allowBackorder: true }), 2);
    expect(r.ok).toBe(true);
  });
  it("rejects non-positive quantities", () => {
    expect(reserve(level(), 0).ok).toBe(false);
    expect(reserve(level(), -1).ok).toBe(false);
  });
});

describe("commit / release", () => {
  it("commitSale reduces on-hand and reserved", () => {
    const r = reserve(level(), 4);
    if (!r.ok) throw new Error("setup failed");
    const sold = commitSale(r.level, 4);
    expect(sold.onHand).toBe(6);
    expect(sold.reserved).toBe(0);
  });
  it("releaseReservation frees stock without changing on-hand", () => {
    const r = reserve(level(), 4);
    if (!r.ok) throw new Error("setup failed");
    const released = releaseReservation(r.level, 4);
    expect(released.onHand).toBe(10);
    expect(released.reserved).toBe(0);
  });
  it("cannot commit or release more than reserved", () => {
    expect(() => commitSale(level(), 1)).toThrow();
    expect(() => releaseReservation(level(), 1)).toThrow();
  });
});

describe("adjustStock", () => {
  it("adjusts with a valid reason", () => {
    const { level: next, reason } = adjustStock(level(), 5, "received");
    expect(next.onHand).toBe(15);
    expect(reason).toBe("received");
  });
  it("rejects adjustments that would go negative or below reserved", () => {
    expect(() => adjustStock(level(), -11, "correction")).toThrow(/below zero/);
    expect(() => adjustStock(level({ onHand: 5, reserved: 4 }), -2, "damaged")).toThrow(/below reserved/);
    expect(() => adjustStock(level(), 1, "bogus" as never)).toThrow(/Invalid stock adjustment reason/);
  });
});
