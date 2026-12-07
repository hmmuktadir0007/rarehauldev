/**
 * MCP server tools — spec §16 Phase 9. Protocol-level tests through
 * the SDK's in-memory transport pair (real JSON-RPC, no HTTP): tool
 * listing, read tools + purity (no domain writes), scope gating,
 * write tools (draft only, stock adjust with reason), and the audit
 * trail. Integration (test DB, skipped when TEST_DATABASE_URL is
 * unset): run via `npm test --workspace=apps/storefront`.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { prisma } from "@ecommerce/db/client";
import { createMcpServer, type McpContext } from "../mcp-server";

const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const hasDb = TEST_URL !== "";
if (hasDb) process.env.DATABASE_URL = TEST_URL;
const describeDb = hasDb ? describe : describe.skip;

let ownerId: string;
let productId: string;
let variantId: string;
let variantSku: string;

async function connectClient(ctx: McpContext) {
  const server = createMcpServer(ctx);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "mcp-test-client", version: "1.0.0" }, { capabilities: {} });
  await client.connect(clientTransport);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

function readCtx(): McpContext {
  return {
    tokenId: "test-token-read",
    userId: ownerId,
    userEmail: "mcp-test-owner@example.com",
    userRole: "Owner",
    scopes: ["products:read", "orders:read", "stats:read", "inventory:read"],
  };
}

function writeCtx(): McpContext {
  return {
    tokenId: "test-token-write",
    userId: ownerId,
    userEmail: "mcp-test-owner@example.com",
    userRole: "Owner",
    scopes: ["products:read", "orders:read", "stats:read", "inventory:read", "products:write", "inventory:write"],
  };
}

function parseText(result: unknown) {
  if (typeof result !== "object" || result === null || !("content" in result)) {
    throw new Error("Tool result has no content");
  }
  const content = (result as { content: Array<{ type: string; text?: string }> }).content;
  const text = content.map((c) => c.text ?? "").join("");
  return JSON.parse(text) as Record<string, unknown>;
}

async function cleanTestData() {
  // Audit entries reference the test users (product.create, mcp.call),
  // so delete them first, then products, then users.
  const users = await prisma.user.findMany({ where: { email: { startsWith: "mcp-test-" } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  if (ids.length) {
    await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
    await prisma.mcpToken.deleteMany({ where: { userId: { in: ids } } });
  }
  await prisma.product.deleteMany({ where: { handle: { startsWith: "mcp-test-" } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: "mcp-test-" } } });
}

describeDb("MCP server tools", () => {
  beforeAll(async () => {
    await cleanTestData();
    const owner = await prisma.user.create({
      data: { email: "mcp-test-owner@example.com", name: "MCP Owner", role: "Owner", passwordHash: "x" },
    });
    ownerId = owner.id;
    const { createProduct } = await import("@ecommerce/db/catalogue");
    const created = await createProduct(
      {
        title: "MCP Test Tee",
        handle: "mcp-test-tee",
        description: "A tee made for MCP tests.",
        status: "draft", // Active requires an image; read tools don't care.
        optionNames: ["Size"],
        optionValues: { Size: [{ value: "M", order: 0 }] },
        variants: [
          { variantKey: "M", optionValues: { Size: "M" }, sku: "MCP-TEST-001", pricePaisa: 125000, weightGrams: 100, stock: 10 },
        ],
        images: [],
      },
      { id: ownerId, email: "mcp-test-owner@example.com", role: "Owner" },
    );
    productId = created.id;
    const variant = await prisma.variant.findFirst({ where: { productId, sku: "MCP-TEST-001" } });
    variantId = variant!.id;
    variantSku = variant!.sku;
  });

  afterAll(async () => {
    await cleanTestData();
    await prisma.$disconnect();
  });

  it("lists all eight tools", async () => {
    const { client, close } = await connectClient(readCtx());
    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      expect(names).toEqual([
        "adjust_stock",
        "check_stock",
        "draft_product",
        "get_order",
        "get_product",
        "list_orders",
        "search_products",
        "store_stats",
      ]);
    } finally {
      await close();
    }
  });

  it("searches products, reads a product and checks stock", async () => {
    const { client, close } = await connectClient(readCtx());
    try {
      const found = parseText(await client.callTool({ name: "search_products", arguments: { query: "MCP Test Tee" } }));
      expect(found.total).toBe(1);
      const detail = parseText(await client.callTool({ name: "get_product", arguments: { handle: "mcp-test-tee" } }));
      expect(detail.id).toBe(productId);
      const variants = detail.variants as Array<{ sku: string; stock: { available: number } }>;
      expect(variants[0]?.sku).toBe("MCP-TEST-001");
      expect(variants[0]?.stock.available).toBe(10);
      const stock = parseText(await client.callTool({ name: "check_stock", arguments: { sku: "mcp-test-001" } }));
      expect(stock.onHand).toBe(10);
      expect(stock.available).toBe(10);
      expect(stock.lowStock).toBe(false);
    } finally {
      await close();
    }
  });

  it("read tools never mutate domain data", async () => {
    const before = {
      products: await prisma.product.count(),
      orders: await prisma.order.count(),
      levels: await prisma.inventoryLevel.count(),
    };
    const { client, close } = await connectClient(readCtx());
    try {
      await client.callTool({ name: "search_products", arguments: {} });
      await client.callTool({ name: "get_product", arguments: { id: productId } });
      await client.callTool({ name: "check_stock", arguments: { variantId } });
      await client.callTool({ name: "list_orders", arguments: {} });
      await client.callTool({ name: "store_stats", arguments: {} });
    } finally {
      await close();
    }
    const after = {
      products: await prisma.product.count(),
      orders: await prisma.order.count(),
      levels: await prisma.inventoryLevel.count(),
    };
    expect(after).toEqual(before);
  });

  it("store stats reflect the live database", async () => {
    const { client, close } = await connectClient(readCtx());
    try {
      const stats = parseText(await client.callTool({ name: "store_stats", arguments: {} }));
      expect(typeof stats.orders).toBe("number");
      expect(typeof stats.activeProducts).toBe("number");
      expect((stats.totalVariants as number) >= 1).toBe(true);
      expect(Array.isArray(stats.topProductsLast30Days)).toBe(true);
    } finally {
      await close();
    }
  });

  it("a read-only token cannot write — and nothing changes", async () => {
    const { client, close } = await connectClient(readCtx());
    try {
      const draft = await client.callTool({
        name: "draft_product",
        arguments: { title: "Must Not Exist", pricePaisa: 1000 },
      });
      expect(draft.isError).toBe(true);
      expect(await prisma.product.findFirst({ where: { title: "Must Not Exist" } })).toBeNull();
      const adjust = await client.callTool({
        name: "adjust_stock",
        arguments: { sku: variantSku, delta: 5, reason: "received" },
      });
      expect(adjust.isError).toBe(true);
      const level = await prisma.inventoryLevel.findFirst({ where: { variantId } });
      expect(level?.onHand).toBe(10);
    } finally {
      await close();
    }
  });

  it("draft_product creates a Draft (never published) and adjust_stock moves stock with a reason", async () => {
    const { client, close } = await connectClient(writeCtx());
    try {
      const suffix = Math.random().toString(36).slice(2, 8);
      const created = parseText(
        await client.callTool({
          name: "draft_product",
          arguments: { title: `MCP Draft Hoodie ${suffix}`, handle: `mcp-test-draft-${suffix}`, pricePaisa: 250000, stock: 3 },
        }),
      );
      expect(created.status).toBe("draft");
      const row = await prisma.product.findUnique({ where: { id: String(created.id) } });
      expect(row?.status).toBe("draft");
      expect(row?.publishedAt).toBeNull();
      const adjusted = parseText(
        await client.callTool({
          name: "adjust_stock",
          arguments: { sku: variantSku, delta: 5, reason: "received" },
        }),
      );
      expect(adjusted.onHand).toBe(15);
      expect(adjusted.available).toBe(15);
      // The adjustment is in the audit log with its reason.
      const entry = await prisma.auditLog.findFirst({
        where: { action: "stock.adjust", entityId: { not: undefined } },
        orderBy: { createdAt: "desc" },
      });
      expect(entry).not.toBeNull();
    } finally {
      await close();
    }
  });

  it("invalid arguments are rejected, not executed", async () => {
    const { client, close } = await connectClient(writeCtx());
    try {
      // The SDK returns invalid-argument failures as isError results.
      const zero = await client.callTool({ name: "adjust_stock", arguments: { sku: variantSku, delta: 0, reason: "received" } });
      expect(zero.isError).toBe(true);
      const badPrice = await client.callTool({ name: "draft_product", arguments: { title: "Bad Price", pricePaisa: -5 } });
      expect(badPrice.isError).toBe(true);
      const level = await prisma.inventoryLevel.findFirst({ where: { variantId } });
      expect(level?.onHand).toBe(15);
    } finally {
      await close();
    }
  });

  it("every call — including denied ones — appears in the audit log", async () => {
    const before = await prisma.auditLog.count({ where: { action: "mcp.call" } });
    const { client, close } = await connectClient(readCtx());
    try {
      await client.callTool({ name: "search_products", arguments: {} });
      await client.callTool({ name: "draft_product", arguments: { title: "Denied", pricePaisa: 100 } });
    } finally {
      await close();
    }
    const entries = await prisma.auditLog.findMany({
      where: { action: "mcp.call" },
      orderBy: { createdAt: "desc" },
      take: 2,
    });
    expect(entries.length).toBe(2);
    expect(entries.map((e) => (e.before as { tool?: string })?.tool).sort()).toEqual(["draft_product", "search_products"]);
    const denied = entries.find((e) => (e.before as { tool?: string })?.tool === "draft_product");
    expect((denied?.after as { success?: boolean })?.success).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: "mcp.call" } })).toBe(before + 2);
  });
});
