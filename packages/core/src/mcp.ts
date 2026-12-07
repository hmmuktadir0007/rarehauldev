/**
 * MCP server — spec §16 Phase 9. Token generation + hashing, per-token
 * rate limiting, and audit-safe argument summaries. Scope constants
 * live in mcp-scopes.ts (browser-safe); this module needs Node crypto
 * and is server-only.
 *
 * Design (recorded in DECISIONS.md):
 * - Tokens look like `rh_mcp_<43 base64url chars>` (32 random bytes).
 *   Only the SHA-256 hash is ever stored; the raw token is shown once
 *   at creation and never again.
 * - Rate limit: 60 tool calls per minute per token (fixed window,
 *   in-memory — one process, like the login limiter; a multi-instance
 *   deployment needs a shared store).
 * - Audit summaries never contain secrets: keys matching
 *   token/password/secret/key are redacted, values are truncated.
 */
import { createHash, randomBytes } from "node:crypto";

export * from "./mcp-scopes";

export const MCP_TOKEN_PREFIX = "rh_mcp_";
export const MCP_TOKEN_BYTES = 32;
/** Requests larger than this are rejected with 413 before parsing. */
export const MCP_MAX_REQUEST_BYTES = 1_000_000;
/** Tool calls allowed per token per minute (fixed window). */
export const MCP_RATE_LIMIT_PER_MINUTE = 60;
export const MCP_RATE_LIMIT_WINDOW_MS = 60_000;

/** Generate a new raw token (shown once at creation, never stored). */
export function generateMcpToken(): string {
  return MCP_TOKEN_PREFIX + randomBytes(MCP_TOKEN_BYTES).toString("base64url");
}

/** SHA-256 hash of the raw token — the only form ever stored. */
export function hashMcpToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function isMcpTokenFormat(rawToken: string): boolean {
  // 32 random bytes base64url-encode to 43 characters (no padding).
  return (
    typeof rawToken === "string" &&
    rawToken.startsWith(MCP_TOKEN_PREFIX) &&
    rawToken.length === MCP_TOKEN_PREFIX.length + 43 &&
    /^[A-Za-z0-9_-]+$/.test(rawToken.slice(MCP_TOKEN_PREFIX.length))
  );
}

/* ------------------------------------------------------------------ */
/* Per-token rate limiting (fixed window, in-memory, injectable clock) */
/* ------------------------------------------------------------------ */

export class McpRateLimiter {
  private readonly buckets = new Map<string, { windowStart: number; count: number }>();
  private readonly now: () => number;
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(
    now: () => number = () => Date.now(),
    limit: number = MCP_RATE_LIMIT_PER_MINUTE,
    windowMs: number = MCP_RATE_LIMIT_WINDOW_MS,
  ) {
    this.now = now;
    this.limit = limit;
    this.windowMs = windowMs;
  }

  /** True when this token has already used its whole window. */
  isLimited(tokenId: string): boolean {
    const now = this.now();
    const bucket = this.buckets.get(tokenId);
    if (!bucket || now - bucket.windowStart >= this.windowMs) return false;
    return bucket.count >= this.limit;
  }

  /** Record one call. Returns the remaining calls in the current window. */
  record(tokenId: string): number {
    const now = this.now();
    const bucket = this.buckets.get(tokenId);
    if (!bucket || now - bucket.windowStart >= this.windowMs) {
      this.buckets.set(tokenId, { windowStart: now, count: 1 });
      return this.limit - 1;
    }
    bucket.count += 1;
    return Math.max(0, this.limit - bucket.count);
  }

  remaining(tokenId: string): number {
    const now = this.now();
    const bucket = this.buckets.get(tokenId);
    if (!bucket || now - bucket.windowStart >= this.windowMs) return this.limit;
    return Math.max(0, this.limit - bucket.count);
  }
}

/* ------------------------------------------------------------------ */
/* Audit-safe argument summary                                         */
/* ------------------------------------------------------------------ */

const SENSITIVE_KEY = /token|password|secret|api[_-]?key|authorization|credential/i;
const MAX_SUMMARY_CHARS = 500;

/**
 * A short, safe summary of tool arguments for the audit log: secrets
 * redacted by key name, long values truncated, at most 500 chars.
 * Never returns the raw arguments object.
 */
export function summariseToolArgs(args: unknown): string {
  if (args === undefined || args === null) return "";
  let cleaned: unknown = args;
  if (typeof args === "object" && !Array.isArray(args)) {
    cleaned = {};
    for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
      (cleaned as Record<string, unknown>)[key] = SENSITIVE_KEY.test(key)
        ? "[redacted]"
        : typeof value === "string" && value.length > 120
          ? value.slice(0, 120) + "…"
          : value;
    }
  }
  const json = JSON.stringify(cleaned) ?? "";
  return json.length > MAX_SUMMARY_CHARS ? json.slice(0, MAX_SUMMARY_CHARS) + "…" : json;
}
