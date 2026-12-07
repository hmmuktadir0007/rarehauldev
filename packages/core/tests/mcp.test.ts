/**
 * MCP tokens — spec §16 Phase 9. Pure helpers: token generation and
 * hashing, scope → RBAC mapping, per-token rate limiting, and
 * audit-safe argument summaries. Run with:
 *   npm test --workspace=@ecommerce/core
 */
import { describe, it, expect } from "vitest";
import {
  MCP_SCOPES,
  SCOPE_PERMISSIONS,
  disallowedScopes,
  generateMcpToken,
  hashMcpToken,
  isMcpScope,
  isMcpTokenFormat,
  McpRateLimiter,
  scopeForTool,
  summariseToolArgs,
  validateMcpExpiryDays,
  validateMcpScopes,
  validateMcpTokenName,
} from "../src/mcp";

describe("MCP token generation and hashing", () => {
  it("generates unique tokens in the rh_mcp_ format", () => {
    const a = generateMcpToken();
    const b = generateMcpToken();
    expect(a).not.toBe(b);
    expect(isMcpTokenFormat(a)).toBe(true);
    expect(a.startsWith("rh_mcp_")).toBe(true);
  });

  it("hashing is deterministic and never returns the raw token", () => {
    const raw = generateMcpToken();
    const hash = hashMcpToken(raw);
    expect(hash).toBe(hashMcpToken(raw));
    expect(hash).not.toContain(raw);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects malformed token strings", () => {
    expect(isMcpTokenFormat("rh_mcp_short")).toBe(false);
    expect(isMcpTokenFormat("sk_live_abc")).toBe(false);
    expect(isMcpTokenFormat("")).toBe(false);
  });
});

describe("MCP scopes", () => {
  it("every tool maps to a scope and every scope maps to a permission", () => {
    for (const scope of MCP_SCOPES) {
      expect(SCOPE_PERMISSIONS[scope]).toBeTruthy();
    }
    for (const tool of ["search_products", "get_product", "check_stock", "list_orders", "get_order", "store_stats", "draft_product", "adjust_stock"]) {
      expect(scopeForTool(tool)).not.toBeNull();
    }
    expect(scopeForTool("delete_everything")).toBeNull();
  });

  it("validates scope lists", () => {
    expect(validateMcpScopes([])).toMatch(/At least one scope/);
    expect(validateMcpScopes(["products:read", "products:read"])).toMatch(/Duplicate/);
    expect(validateMcpScopes(["admin:all"])).toMatch(/Unknown scope/);
    expect(validateMcpScopes(["products:read", "orders:read"])).toBeNull();
  });

  it("a scope is disallowed when the owner's role lacks its permission", () => {
    // Read-only staff have orders.view + inventory.view but no products.edit.
    const readonlyPerms = ["orders.view", "inventory.view", "settings.view"] as never[];
    expect(disallowedScopes(["products:read"], readonlyPerms)).toEqual(["products:read"]);
    expect(disallowedScopes(["orders:read", "inventory:read"], readonlyPerms)).toEqual([]);
    // Order Manager has inventory.adjust but not products.create.
    const orderMgr = ["orders.view", "inventory.view", "inventory.adjust"] as never[];
    expect(disallowedScopes(["inventory:write"], orderMgr)).toEqual([]);
    expect(disallowedScopes(["products:write"], orderMgr)).toEqual(["products:write"]);
  });

  it("isMcpScope recognises only the six scopes", () => {
    expect(isMcpScope("products:read")).toBe(true);
    expect(isMcpScope("products:delete")).toBe(false);
    expect(isMcpScope(42)).toBe(false);
  });
});

describe("MCP token validation", () => {
  it("validates names and expiry choices", () => {
    expect(validateMcpTokenName("")).toMatch(/at least 2/);
    expect(validateMcpTokenName("x".repeat(81))).toMatch(/at most 80/);
    expect(validateMcpTokenName("Claude — stock checks")).toBeNull();
    expect(validateMcpExpiryDays(7)).toMatch(/one of 30, 90, 180, 365/);
    expect(validateMcpExpiryDays(90)).toBeNull();
  });
});

describe("MCP rate limiter", () => {
  it("allows 60 calls per minute per token, then limits", () => {
    let now = 0;
    const limiter = new McpRateLimiter(() => now, 3, 60_000);
    expect(limiter.isLimited("t1")).toBe(false);
    limiter.record("t1");
    limiter.record("t1");
    expect(limiter.isLimited("t1")).toBe(false);
    limiter.record("t1");
    expect(limiter.isLimited("t1")).toBe(true);
    // Another token is unaffected.
    expect(limiter.isLimited("t2")).toBe(false);
    // The window rolling over clears the limit.
    now = 60_001;
    expect(limiter.isLimited("t1")).toBe(false);
    expect(limiter.remaining("t1")).toBe(3);
  });
});

describe("summariseToolArgs", () => {
  it("redacts secret-looking keys and truncates long values", () => {
    const summary = summariseToolArgs({ sku: "ABC-1", apiKey: "sk-secret", note: "x".repeat(200) });
    expect(summary).toContain('"apiKey":"[redacted]"');
    expect(summary).not.toContain("sk-secret");
    expect(summary.length).toBeLessThanOrEqual(501);
    expect(summary).toContain("ABC-1");
  });

  it("handles empty and non-object arguments", () => {
    expect(summariseToolArgs(undefined)).toBe("");
    expect(summariseToolArgs(null)).toBe("");
    expect(summariseToolArgs("plain")).toBe('"plain"');
  });
});
