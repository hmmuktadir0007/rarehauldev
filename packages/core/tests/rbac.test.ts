import { describe, expect, it } from "vitest";
import { PERMISSIONS, ROLES, canAccessAdmin, hasPermission, requirePermission, ROLE_PERMISSIONS } from "../src/rbac.js";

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

  it("full role × permission matrix is pinned (spec §14(b): a test per role per protected surface)", () => {
    // Explicit expectation per role — any change here must be deliberate,
    // because every admin API route and server action enforces this table.
    const EXPECTED: Record<string, string[]> = {
      Owner: [...PERMISSIONS],
      Admin: [...PERMISSIONS].filter((p) => p !== "settings.payments" && p !== "staff.manage"),
      "Catalogue Manager": [
        "products.create", "products.edit", "products.publish",
        "inventory.view", "collections.manage", "size_charts.manage",
        "imports.run", "imports.review", "themes.edit_content",
        "orders.view", "customers.view", "settings.view", "audit.view",
      ],
      "Order Manager": [
        "orders.view", "orders.edit", "orders.refund", "orders.cancel", "orders.export",
        "inventory.view", "inventory.adjust", "customers.view", "customers.edit",
        "settings.view", "audit.view",
      ],
      Support: ["orders.view", "customers.view", "customers.edit", "inventory.view", "settings.view"],
      "Read-only": ["orders.view", "customers.view", "inventory.view", "settings.view", "audit.view"],
    };
    for (const role of ROLES) {
      for (const permission of PERMISSIONS) {
        expect(hasPermission(role, permission), `${role} / ${permission}`).toBe(
          EXPECTED[role]!.includes(permission),
        );
      }
    }
    // Every role exists in the table and every permission is held by at least one role.
    expect(Object.keys(EXPECTED).sort()).toEqual([...ROLES].sort());
    for (const permission of PERMISSIONS) {
      expect(Object.values(EXPECTED).some((perms) => perms.includes(permission))).toBe(true);
    }
  });
});
