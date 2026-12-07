/**
 * MCP tokens — spec §16 Phase 9. Integration tests against a REAL
 * Postgres 16 (the local `ecommerce_test` database):
 *   npm test --workspace=@ecommerce/db
 * The suite is skipped with a clear message when TEST_DATABASE_URL is unset.
 * Covers token creation (hash-only storage, scope caps, Owner/Admin
 * gate), verification (unknown / revoked / expired refused, last-used
 * updated), revocation, and per-call audit logging.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import {
  McpTokenValidationError,
  createMcpToken,
  listMcpTokens,
  listRecentMcpCalls,
  recordMcpCall,
  revokeMcpToken,
  verifyMcpToken,
} from "../src/mcp-tokens";
import { hashMcpToken } from "@ecommerce/core/mcp";

const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const hasDb = Boolean(TEST_URL);
const describeDb = hasDb ? describe : describe.skip;

let prisma: PrismaClient;
let ownerId: string;
let readonlyId: string;

describeDb("MCP tokens", () => {
  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: TEST_URL } } });
    await prisma.mcpToken.deleteMany({});
    await prisma.auditLog.deleteMany({ where: { action: { startsWith: "mcp." } } });
    await prisma.user.deleteMany({ where: { email: { startsWith: "mcp-test-" } } });
    const owner = await prisma.user.create({
      data: { email: "mcp-test-owner@example.com", name: "MCP Owner", role: "Owner", passwordHash: "x" },
    });
    ownerId = owner.id;
    const readonly = await prisma.user.create({
      data: { email: "mcp-test-readonly@example.com", name: "MCP Reader", role: "Read_only", passwordHash: "x" },
    });
    readonlyId = readonly.id;
  });

  afterAll(async () => {
    await prisma.mcpToken.deleteMany({});
    await prisma.auditLog.deleteMany({ where: { action: { startsWith: "mcp." } } });
    await prisma.user.deleteMany({ where: { email: { startsWith: "mcp-test-" } } });
    await prisma.$disconnect();
  });

  const ownerActor = () => ({ id: ownerId, email: "mcp-test-owner@example.com", role: "Owner" });

  it("creates a token, stores only its hash, and verifies it", async () => {
    const { token, rawToken } = await createMcpToken(
      { name: "Claude stock checks", scopes: ["products:read", "inventory:read"] },
      ownerActor(),
    );
    expect(rawToken.startsWith("rh_mcp_")).toBe(true);
    expect(token.id).toBeTruthy();
    expect(token.status).toBe("active");
    // Only the hash is stored — the raw token never appears in the row.
    const row = await prisma.mcpToken.findUnique({ where: { id: token.id } });
    expect(row?.tokenHash).toBe(hashMcpToken(rawToken));
    expect(row?.tokenHash).not.toContain(rawToken);
    const verified = await verifyMcpToken(rawToken);
    expect(verified?.id).toBe(token.id);
    expect(verified?.scopes).toEqual(["products:read", "inventory:read"]);
    // Last-used is stamped on verification.
    const after = await prisma.mcpToken.findUnique({ where: { id: token.id } });
    expect(after?.lastUsedAt).not.toBeNull();
  });

  it("refuses an unknown token", async () => {
    expect(await verifyMcpToken("rh_mcp_" + "A".repeat(43))).toBeNull();
  });

  it("refuses scopes that exceed the owner's role", async () => {
    await expect(
      createMcpToken(
        { name: "Too broad", userId: readonlyId, scopes: ["products:write"] },
        ownerActor(),
      ),
    ).rejects.toBeInstanceOf(McpTokenValidationError);
    // Read-only staff CAN hold the scopes their role allows.
    const { rawToken } = await createMcpToken(
      { name: "Reader token", userId: readonlyId, scopes: ["orders:read", "inventory:read"] },
      ownerActor(),
    );
    expect((await verifyMcpToken(rawToken))?.scopes).toEqual(["orders:read", "inventory:read"]);
  });

  it("only Owner/Admin may create or revoke tokens", async () => {
    const readonlyActor = { id: readonlyId, email: "mcp-test-readonly@example.com", role: "Read_only" };
    await expect(
      createMcpToken({ name: "Nope", scopes: ["orders:read"] }, readonlyActor),
    ).rejects.toThrow(/Only the Owner or an Admin/);
  });

  it("validates name, scopes and expiry", async () => {
    await expect(createMcpToken({ name: "x", scopes: ["orders:read"] }, ownerActor())).rejects.toThrow(/at least 2/);
    await expect(createMcpToken({ name: "Bad scope", scopes: ["admin:all"] as never }, ownerActor())).rejects.toThrow(/Unknown scope/);
    await expect(
      createMcpToken({ name: "Bad expiry", scopes: ["orders:read"], expiresInDays: 7 }, ownerActor()),
    ).rejects.toThrow(/one of 30, 90, 180, 365/);
  });

  it("a revoked token is refused and revocation is idempotent", async () => {
    const { token, rawToken } = await createMcpToken({ name: "To revoke", scopes: ["orders:read"] }, ownerActor());
    expect((await verifyMcpToken(rawToken))?.id).toBe(token.id);
    const revoked = await revokeMcpToken(token.id, ownerActor());
    expect(revoked.status).toBe("revoked");
    expect(await verifyMcpToken(rawToken)).toBeNull();
    const again = await revokeMcpToken(token.id, ownerActor());
    expect(again.status).toBe("revoked");
  });

  it("an expired token is refused", async () => {
    const { token, rawToken } = await createMcpToken({ name: "Short lived", scopes: ["orders:read"], expiresInDays: 30 }, ownerActor());
    await prisma.mcpToken.update({ where: { id: token.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await verifyMcpToken(rawToken)).toBeNull();
    const listed = await listMcpTokens();
    expect(listed.find((t) => t.id === token.id)?.status).toBe("expired");
  });

  it("lists tokens without ever exposing hashes", async () => {
    const listed = await listMcpTokens();
    expect(listed.length).toBeGreaterThan(0);
    for (const t of listed) {
      expect(t).not.toHaveProperty("tokenHash");
      expect(t).not.toHaveProperty("rawToken");
    }
  });

  it("records every MCP call in the audit log", async () => {
    const { token } = await createMcpToken({ name: "Audited", scopes: ["orders:read"] }, ownerActor());
    await recordMcpCall({
      tokenId: token.id,
      userId: ownerId,
      tool: "list_orders",
      argsSummary: '{"status":"paid"}',
      success: true,
      durationMs: 42,
    });
    await recordMcpCall({
      tokenId: token.id,
      userId: ownerId,
      tool: "draft_product",
      argsSummary: "{}",
      success: false,
      error: "Forbidden: token lacks scope products:write",
      durationMs: 3,
    });
    const recent = await listRecentMcpCalls(10);
    const calls = recent.filter((e) => e.entityId === token.id);
    expect(calls.length).toBe(2);
    expect(calls[0]?.action).toBe("mcp.call");
    expect((calls[0]?.after as { success?: boolean })?.success).toBe(false);
  });
});
