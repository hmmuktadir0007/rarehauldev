/**
 * MCP scopes — spec §16 Phase 9. Browser-safe constants only (no
 * Node imports): the six scopes, their labels, the scope → RBAC
 * permission map, the tool list, and the pure validators. Token
 * generation/hashing lives in mcp.ts (Node crypto).
 */
import { type Permission } from "./rbac";

/** Token expiry choices offered in the admin (days). */
export const MCP_TOKEN_EXPIRY_DAYS = [30, 90, 180, 365] as const;
export const MCP_TOKEN_DEFAULT_EXPIRY_DAYS = 90;

export const MCP_SCOPES = [
  "products:read",
  "orders:read",
  "stats:read",
  "inventory:read",
  "products:write",
  "inventory:write",
] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export const MCP_SCOPE_LABELS: Record<McpScope, string> = {
  "products:read": "Read products",
  "orders:read": "Read orders",
  "stats:read": "Read store stats",
  "inventory:read": "Read stock",
  "products:write": "Create draft products",
  "inventory:write": "Adjust stock",
};

export const MCP_SCOPE_DESCRIPTIONS: Record<McpScope, string> = {
  "products:read": "Search products and read product detail, including variants and prices.",
  "orders:read": "List orders and read order detail, including customer addresses on the order.",
  "stats:read": "Read store statistics: revenue, order counts, low stock and top products.",
  "inventory:read": "Check stock levels for a variant or SKU.",
  "products:write": "Create new products as Draft only — never publishes.",
  "inventory:write": "Adjust on-hand stock, with a reason recorded in the audit log.",
};

/**
 * Each scope maps to exactly one existing RBAC permission. A token may
 * only carry a scope when its owner's role (plus custom role) has that
 * permission. Note products:read maps to products.edit rather than a
 * dedicated view permission because the store has no products.view —
 * Support and Read-only staff therefore cannot hold a products:read
 * token; they can still hold orders/inventory/stats read tokens.
 */
export const SCOPE_PERMISSIONS: Record<McpScope, Permission> = {
  "products:read": "products.edit",
  "orders:read": "orders.view",
  "stats:read": "orders.view",
  "inventory:read": "inventory.view",
  "products:write": "products.create",
  "inventory:write": "inventory.adjust",
};

/** The tools the MCP server exposes, and the scope each one needs. */
export const MCP_TOOLS = [
  { name: "search_products", scope: "products:read" },
  { name: "get_product", scope: "products:read" },
  { name: "check_stock", scope: "inventory:read" },
  { name: "list_orders", scope: "orders:read" },
  { name: "get_order", scope: "orders:read" },
  { name: "store_stats", scope: "stats:read" },
  { name: "draft_product", scope: "products:write" },
  { name: "adjust_stock", scope: "inventory:write" },
] as const;
export type McpToolName = (typeof MCP_TOOLS)[number]["name"];

export function scopeForTool(tool: string): McpScope | null {
  return MCP_TOOLS.find((t) => t.name === tool)?.scope ?? null;
}

export function isMcpScope(value: unknown): value is McpScope {
  return typeof value === "string" && (MCP_SCOPES as readonly string[]).includes(value);
}

export function validateMcpTokenName(name: unknown): string | null {
  if (typeof name !== "string" || name.trim().length < 2) return "Token name must be at least 2 characters";
  if (name.trim().length > 80) return "Token name must be at most 80 characters";
  return null;
}

export function validateMcpExpiryDays(days: unknown): string | null {
  if (!MCP_TOKEN_EXPIRY_DAYS.includes(days as (typeof MCP_TOKEN_EXPIRY_DAYS)[number])) {
    return `Expiry must be one of ${MCP_TOKEN_EXPIRY_DAYS.join(", ")} days`;
  }
  return null;
}

/**
 * Scopes a token may carry, given the owner's effective permissions.
 * Returns the scopes that are NOT allowed (empty when all are fine).
 */
export function disallowedScopes(scopes: unknown, ownerPermissions: readonly Permission[]): McpScope[] {
  if (!Array.isArray(scopes)) return [];
  const bad: McpScope[] = [];
  for (const scope of scopes) {
    if (!isMcpScope(scope)) continue; // unknown scopes are rejected separately
    if (!ownerPermissions.includes(SCOPE_PERMISSIONS[scope])) bad.push(scope);
  }
  return bad;
}

export function validateMcpScopes(scopes: unknown): string | null {
  if (!Array.isArray(scopes) || scopes.length === 0) return "At least one scope is required";
  if (scopes.length > MCP_SCOPES.length) return "Too many scopes";
  for (const scope of scopes) {
    if (!isMcpScope(scope)) return `Unknown scope: ${String(scope)}`;
  }
  if (new Set(scopes).size !== scopes.length) return "Duplicate scopes are not allowed";
  return null;
}
