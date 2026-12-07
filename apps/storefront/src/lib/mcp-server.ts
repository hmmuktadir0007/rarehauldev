/**
 * MCP server factory — spec §16 Phase 9. Builds one McpServer per
 * session, bound to the authenticated token's scopes. Every tool call
 * is gated by the token's scopes (never the caller's wishes) and
 * written to the audit log — including denied calls.
 *
 * Tools (8): search_products, get_product, check_stock, list_orders,
 * get_order, store_stats (read-only) and draft_product, adjust_stock
 * (write). draft_product creates a Draft only — it can never publish.
 * No other writes exist in this phase.
 *
 * Money is integer paisa in every response, with a formatted BDT
 * string alongside. Times are ISO UTC strings.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { formatBDT } from "@ecommerce/core/money";
import { scopeForTool, summariseToolArgs, type McpScope } from "@ecommerce/core/mcp";
import { STOCK_ADJUST_REASONS } from "@ecommerce/core/inventory";
import { handleize } from "@ecommerce/core/slug";
import {
  adjustInventory,
  createProduct,
  getDefaultLocation,
  getProductByHandle,
  getProductForEdit,
  listProducts,
  CatalogueValidationError,
  type Actor,
} from "@ecommerce/db/catalogue";
import { getAvailable } from "@ecommerce/db/inventory";
import { getOrder, getOrderByNumber, listOrders } from "@ecommerce/db/orders";
import { getDashboardStats, getSalesReport } from "@ecommerce/db/reporting";
import { recordMcpCall } from "@ecommerce/db/mcp-tokens";
import { prisma } from "@ecommerce/db/client";

export interface McpContext {
  tokenId: string;
  userId: string;
  userEmail: string;
  userRole: string;
  scopes: McpScope[];
}

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

function textResult(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function errorResult(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

function actorFor(ctx: McpContext): Actor {
  return { id: ctx.userId, email: ctx.userEmail, role: ctx.userRole };
}

async function audit(ctx: McpContext, tool: string, args: unknown, success: boolean, error: string | undefined, started: number): Promise<void> {
  try {
    await recordMcpCall({
      tokenId: ctx.tokenId,
      userId: ctx.userId,
      tool,
      argsSummary: summariseToolArgs(args),
      success,
      error,
      durationMs: Date.now() - started,
    });
  } catch {
    // Audit failure must never change the tool result.
  }
}

/**
 * Run one tool call: enforce the tool's scope, run it, audit the
 * outcome. A denied call is audited too, and returns an isError
 * result — the write never happens.
 */
async function callTool(
  ctx: McpContext,
  tool: string,
  args: unknown,
  fn: () => Promise<unknown>,
): Promise<ToolResult> {
  const started = Date.now();
  const scope = scopeForTool(tool);
  if (!scope || !ctx.scopes.includes(scope)) {
    const message = `Forbidden: this token does not have the ${scope ?? "required"} scope.`;
    await audit(ctx, tool, args, false, message, started);
    return errorResult(message);
  }
  try {
    const result = await fn();
    await audit(ctx, tool, args, true, undefined, started);
    return textResult(result);
  } catch (e) {
    const message = e instanceof Error ? e.message : "The tool call failed.";
    await audit(ctx, tool, args, false, message, started);
    return errorResult(message);
  }
}

function stockSummary(levels: Array<{ onHand: number; reserved: number; trackInventory: boolean; lowStockThreshold: number }>) {
  const onHand = levels.reduce((s, l) => s + l.onHand, 0);
  const reserved = levels.reduce((s, l) => s + l.reserved, 0);
  const tracked = levels.length === 0 || levels.every((l) => l.trackInventory);
  const threshold = levels.length > 0 ? Math.min(...levels.map((l) => l.lowStockThreshold)) : 0;
  return {
    onHand,
    reserved,
    available: tracked ? Math.max(0, onHand - reserved) : null,
    lowStockThreshold: threshold,
    trackInventory: tracked,
    lowStock: tracked && Math.max(0, onHand - reserved) <= threshold,
  };
}

function money(paisa: number) {
  return { paisa, formatted: formatBDT(paisa) };
}

/** "YYYY-MM-DD" for a date in Asia/Dhaka (getSalesReport takes Dhaka dates). */
function dhakaDateString(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

const pageSchema = { page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(50).default(10) };

export function createMcpServer(ctx: McpContext): McpServer {
  const server = new McpServer({ name: "rarehaul", version: "0.10.0" });

  server.tool(
    "search_products",
    "Search products by text (title, handle, brand or SKU), with optional status filter. Returns product summaries with variant prices and stock.",
    {
      query: z.string().trim().max(200).optional().describe("Free-text search across title, handle, brand and SKU"),
      status: z.enum(["draft", "active", "archived"]).optional(),
      ...pageSchema,
    },
    async (args) =>
      callTool(ctx, "search_products", args, async () => {
        const { items, total, pages } = await listProducts({
          search: args.query ?? "",
          status: args.status ?? "",
          page: args.page,
          pageSize: args.pageSize,
        });
        return {
          total,
          page: args.page,
          pages,
          products: items.map((p) => ({
            id: p.id,
            handle: p.handle,
            title: p.title,
            status: p.status,
            brand: p.brand,
            category: p.category?.name ?? null,
            variantCount: p.variants.length,
            priceFrom: money(Math.min(...p.variants.map((v) => v.pricePaisa))),
            priceTo: money(Math.max(...p.variants.map((v) => v.pricePaisa))),
            variants: p.variants.map((v) => ({
              id: v.id,
              sku: v.sku,
              price: money(v.pricePaisa),
              stock: stockSummary(v.inventory),
            })),
          })),
        };
      }),
  );

  server.tool(
    "get_product",
    "Get full product detail by id or handle, including variants, per-variant stock, images, category and size chart.",
    {
      id: z.string().trim().min(1).optional(),
      handle: z.string().trim().min(1).optional(),
    },
    async (args) =>
      callTool(ctx, "get_product", args, async () => {
        if (!args.id && !args.handle) throw new Error("Provide id or handle.");
        const product = args.id ? await getProductForEdit(args.id) : await getProductByHandle(args.handle as string);
        if (!product || product.isDeleted) throw new Error("Product not found.");
        return {
          id: product.id,
          handle: product.handle,
          title: product.title,
          description: product.description,
          status: product.status,
          brand: product.brand,
          vendor: product.vendor,
          category: product.category?.name ?? null,
          sizeChart: product.sizeChart?.name ?? null,
          tags: product.tags,
          images: product.images.map((i) => ({ url: i.url, altText: i.altText })),
          variants: product.variants.map((v) => ({
            id: v.id,
            sku: v.sku,
            optionValues: v.optionValues,
            price: money(v.pricePaisa),
            compareAt: v.compareAtPaisa != null ? money(v.compareAtPaisa) : null,
            barcode: v.barcode,
            weightGrams: v.weightGrams,
            stock: stockSummary(v.inventory),
          })),
          createdAt: product.createdAt.toISOString(),
          updatedAt: product.updatedAt.toISOString(),
        };
      }),
  );

  server.tool(
    "check_stock",
    "Check stock for one variant, by variant id or SKU. Returns on-hand, reserved and available quantities.",
    {
      variantId: z.string().trim().min(1).optional(),
      sku: z.string().trim().min(1).optional(),
    },
    async (args) =>
      callTool(ctx, "check_stock", args, async () => {
        if (!args.variantId && !args.sku) throw new Error("Provide variantId or sku.");
        const variant = await prisma.variant.findFirst({
          where: args.variantId
            ? { id: args.variantId }
            : { sku: { equals: args.sku as string, mode: "insensitive" } },
          include: { product: { select: { id: true, title: true, handle: true } } },
        });
        if (!variant) throw new Error("Variant not found.");
        const level = await getAvailable(variant.id);
        return {
          variantId: variant.id,
          sku: variant.sku,
          product: { id: variant.product.id, title: variant.product.title, handle: variant.product.handle },
          onHand: level.onHand,
          reserved: level.reserved,
          available: level.trackInventory ? level.available : null,
          lowStockThreshold: level.lowStockThreshold,
          trackInventory: level.trackInventory,
          allowBackorder: level.allowBackorder,
          lowStock: level.trackInventory && level.available <= level.lowStockThreshold,
        };
      }),
  );

  server.tool(
    "list_orders",
    "List orders with optional status, payment-status and date filters. Dates are YYYY-MM-DD in Asia/Dhaka. Returns order summaries.",
    {
      status: z.string().trim().max(40).optional(),
      paymentStatus: z.string().trim().max(40).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "from must be YYYY-MM-DD").optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "to must be YYYY-MM-DD").optional(),
      ...pageSchema,
    },
    async (args) =>
      callTool(ctx, "list_orders", args, async () => {
        const { items, total, pages } = await listOrders({
          status: args.status,
          paymentStatus: args.paymentStatus,
          from: args.from,
          to: args.to,
          page: args.page,
          pageSize: args.pageSize,
        });
        return {
          total,
          page: args.page,
          pages,
          orders: items.map((o) => ({
            id: o.id,
            orderNumber: o.orderNumber,
            status: o.status,
            paymentStatus: o.paymentStatus,
            fulfilmentStatus: o.fulfilmentStatus,
            channel: o.channel,
            total: money(o.totalPaisa),
            customerEmail: o.customer?.email ?? null,
            customerName: o.customer ? [o.customer.firstName, o.customer.lastName].filter(Boolean).join(" ") || null : null,
            itemCount: o.lines.length,
            createdAt: o.createdAt.toISOString(),
          })),
        };
      }),
  );

  server.tool(
    "get_order",
    "Get full order detail by id or order number, including lines, totals and addresses.",
    {
      id: z.string().trim().min(1).optional(),
      orderNumber: z.string().trim().min(1).optional(),
    },
    async (args) =>
      callTool(ctx, "get_order", args, async () => {
        if (!args.id && !args.orderNumber) throw new Error("Provide id or orderNumber.");
        const order = args.id ? await getOrder(args.id) : await getOrderByNumber(args.orderNumber as string);
        if (!order) throw new Error("Order not found.");
        return {
          id: order.id,
          orderNumber: order.orderNumber,
          status: order.status,
          paymentStatus: order.paymentStatus,
          fulfilmentStatus: order.fulfilmentStatus,
          channel: order.channel,
          subtotal: money(order.subtotalPaisa),
          shipping: money(order.shippingPaisa),
          tax: money(order.taxPaisa),
          discount: money(order.discountPaisa),
          total: money(order.totalPaisa),
          currency: order.currency,
          customerEmail: order.customer?.email ?? null,
          customerName: order.customer ? [order.customer.firstName, order.customer.lastName].filter(Boolean).join(" ") || null : null,
          lines: order.lines.map((l) => ({
            sku: l.sku,
            title: l.productTitle,
            size: l.size,
            colour: l.colour,
            quantity: l.quantity,
            unitPrice: money(l.unitPricePaisa),
            discount: money(l.discountPaisa),
            total: money(l.unitPricePaisa * l.quantity - l.discountPaisa),
            sizeChartVersion: l.sizeChartVersion,
          })),
          shippingAddress: order.shippingAddress,
          billingAddress: order.billingAddress,
          createdAt: order.createdAt.toISOString(),
        };
      }),
  );

  server.tool(
    "store_stats",
    "Store statistics from the live database: order counts, revenue, product and stock counts, and the top-selling products of the last 30 days.",
    {},
    async (args) =>
      callTool(ctx, "store_stats", args, async () => {
        const stats = await getDashboardStats();
        const today = dhakaDateString(new Date());
        const from = dhakaDateString(new Date(Date.now() - 29 * 24 * 60 * 60 * 1000));
        const report = await getSalesReport({ from, to: today });
        return {
          orders: stats.orders,
          revenue: money(stats.revenuePaisa),
          activeProducts: stats.activeProducts,
          totalVariants: stats.totalVariants,
          lowStockVariants: stats.lowStockVariants,
          soldOutVariants: stats.soldOutVariants,
          customers: stats.customers,
          topProductsLast30Days: report.topProducts.map((p) => ({
            title: p.productTitle,
            quantity: p.quantity,
            revenue: money(p.revenuePaisa),
          })),
          recentOrders: stats.recentOrders.map((o) => ({
            orderNumber: o.orderNumber,
            total: money(o.totalPaisa),
            status: o.status,
            paymentStatus: o.paymentStatus,
            createdAt: o.createdAt.toISOString(),
          })),
        };
      }),
  );

  server.tool(
    "draft_product",
    "Create a new product as a Draft with a single variant. It is never published — an admin must review and publish it. Prices are integer paisa (100 paisa = 1 BDT).",
    {
      title: z.string().trim().min(1).max(200),
      handle: z.string().trim().min(1).max(120).optional(),
      description: z.string().max(20000).optional(),
      pricePaisa: z.number().int().min(0).max(100_000_000),
      compareAtPaisa: z.number().int().min(0).max(100_000_000).optional(),
      sku: z.string().trim().min(1).max(64).optional(),
      stock: z.number().int().min(0).max(1_000_000).default(0),
      brand: z.string().trim().max(100).optional(),
      categoryId: z.string().trim().min(1).optional(),
      tags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
    },
    async (args) =>
      callTool(ctx, "draft_product", args, async () => {
        const sku = args.sku ?? `MCP-${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
        const handle = args.handle ?? handleize(args.title);
        try {
          const created = await createProduct(
            {
              title: args.title,
              handle,
              description: args.description ?? "",
              status: "draft",
              brand: args.brand,
              categoryId: args.categoryId ?? null,
              tags: args.tags ?? [],
              optionNames: [],
              optionValues: {},
              variants: [
                {
                  variantKey: "default",
                  optionValues: {},
                  sku,
                  pricePaisa: args.pricePaisa,
                  compareAtPaisa: args.compareAtPaisa ?? null,
                  weightGrams: 100,
                  stock: args.stock,
                },
              ],
              images: [],
            },
            actorFor(ctx),
          );
          return {
            id: created.id,
            handle: created.handle,
            title: created.title,
            status: "draft",
            sku,
            price: money(args.pricePaisa),
            note: "Created as a Draft. It is not visible on the storefront until an admin publishes it.",
          };
        } catch (e) {
          if (e instanceof CatalogueValidationError) throw new Error(e.errors.join(" "));
          throw e;
        }
      }),
  );

  server.tool(
    "adjust_stock",
    "Adjust on-hand stock for one variant by id or SKU. Delta is a non-zero whole number: positive adds stock, negative removes it. A reason is required and the adjustment is written to the audit log.",
    {
      variantId: z.string().trim().min(1).optional(),
      sku: z.string().trim().min(1).optional(),
      delta: z.number().int().refine((n) => n !== 0, "Delta must be a non-zero whole number."),
      reason: z.enum(STOCK_ADJUST_REASONS),
    },
    async (args) =>
      callTool(ctx, "adjust_stock", args, async () => {
        if (!args.variantId && !args.sku) throw new Error("Provide variantId or sku.");
        const variant = await prisma.variant.findFirst({
          where: args.variantId
            ? { id: args.variantId }
            : { sku: { equals: args.sku as string, mode: "insensitive" } },
          select: { id: true, sku: true },
        });
        if (!variant) throw new Error("Variant not found.");
        const location = await getDefaultLocation();
        try {
          const updated = await adjustInventory({
            variantId: variant.id,
            locationId: location.id,
            delta: args.delta,
            reason: args.reason,
            actor: actorFor(ctx),
          });
          const level = await getAvailable(variant.id);
          return {
            variantId: variant.id,
            sku: variant.sku,
            delta: args.delta,
            reason: args.reason,
            onHand: updated.onHand,
            reserved: level.reserved,
            available: level.trackInventory ? level.available : null,
          };
        } catch (e) {
          if (e instanceof CatalogueValidationError) throw new Error(e.errors.join(" "));
          throw e;
        }
      }),
  );

  return server;
}
