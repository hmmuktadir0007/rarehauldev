/**
 * Roles and permissions — spec §4.2. Every permission check happens on the
 * server, not only in the UI. Custom roles can be created in settings
 * (Phase 8); the built-in roles below are the Phase 1 set.
 */

export const ROLES = ["Owner", "Admin", "Catalogue Manager", "Order Manager", "Support", "Read-only"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "products.create", "products.edit", "products.publish", "products.delete",
  "inventory.adjust", "inventory.view",
  "orders.view", "orders.edit", "orders.refund", "orders.cancel", "orders.export",
  "customers.view", "customers.edit",
  "discounts.manage",
  "size_charts.manage",
  "imports.run", "imports.review",
  "collections.manage",
  "themes.edit_content", "themes.edit_code", "themes.publish",
  "settings.view", "settings.edit", "settings.payments",
  "staff.manage",
  "audit.view",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL: Permission[] = [...PERMISSIONS];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  Owner: ALL,
  Admin: ALL.filter((p) => p !== "settings.payments" && p !== "staff.manage"),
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

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function requirePermission(role: Role, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw new Error(`Forbidden: role "${role}" does not have permission "${permission}"`);
  }
}

/** Admin-area access: any staff role may enter; customers may not. */
export function canAccessAdmin(role: Role | null | undefined): boolean {
  return role != null && (ROLES as readonly string[]).includes(role);
}
