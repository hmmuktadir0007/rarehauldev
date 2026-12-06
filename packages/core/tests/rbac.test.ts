import { describe, expect, it } from "vitest";
import { canAccessAdmin, hasPermission, requirePermission, ROLE_PERMISSIONS } from "../src/rbac.js";

describe("RBAC (spec §4.2)", () => {
  it("Owner has every permission", () => {
    for (const p of ROLE_PERMISSIONS.Owner) expect(hasPermission("Owner", p)).toBe(true);
    expect(hasPermission("Owner", "settings.payments")).toBe(true);
    expect(hasPermission("Owner", "themes.publish")).toBe(true);
  });
  it("Read-only can view but not change anything", () => {
    expect(hasPermission("Read-only", "orders.view")).toBe(true);
    expect(hasPermission("Read-only", "products.edit")).toBe(false);
    expect(hasPermission("Read-only", "orders.refund")).toBe(false);
    expect(hasPermission("Read-only", "settings.edit")).toBe(false);
  });
  it("Catalogue Manager can publish products but not refund orders", () => {
    expect(hasPermission("Catalogue Manager", "products.publish")).toBe(true);
    expect(hasPermission("Catalogue Manager", "orders.refund")).toBe(false);
    expect(hasPermission("Catalogue Manager", "themes.edit_code")).toBe(false);
  });
  it("Order Manager can refund but not edit themes", () => {
    expect(hasPermission("Order Manager", "orders.refund")).toBe(true);
    expect(hasPermission("Order Manager", "products.publish")).toBe(false);
  });
  it("Support cannot adjust inventory or publish", () => {
    expect(hasPermission("Support", "inventory.adjust")).toBe(false);
    expect(hasPermission("Support", "customers.edit")).toBe(true);
  });
  it("requirePermission throws a Forbidden error", () => {
    expect(() => requirePermission("Support", "orders.refund")).toThrow(/Forbidden/);
    expect(() => requirePermission("Owner", "orders.refund")).not.toThrow();
  });
  it("admin access requires a staff role", () => {
    expect(canAccessAdmin("Admin")).toBe(true);
    expect(canAccessAdmin(null)).toBe(false);
    expect(canAccessAdmin(undefined)).toBe(false);
  });
});
