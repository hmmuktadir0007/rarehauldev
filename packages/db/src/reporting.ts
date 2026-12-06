/**
 * Reporting + admin dashboard (Phase 8, spec §10/§13/§16).
 * Sales reports are built from real orders in Postgres — never seed
 * data. Money is integer paisa throughout; date ranges are Asia/Dhaka
 * calendar days, converted to UTC bounds for the query.
 *
 * Revenue counts orders that were not cancelled (cancelled orders
 * contribute ৳0 and are excluded from the order count). Refunded
 * amounts are NOT subtracted — a refunded order still shows its
 * original total; refunds are visible per order in the admin order
 * list. This is a reporting convention, recorded in DECISIONS.md.
 */
import { dhakaLocalToUtc, formatDhakaDate } from "@ecommerce/core/time";
import { prisma } from "../prisma/client";

export interface SalesReportInput {
  /** Inclusive Asia/Dhaka dates, YYYY-MM-DD. */
  from: string;
  to: string;
}

export interface SalesReport {
  from: string;
  to: string;
  revenuePaisa: number;
  orders: number;
  averageOrderValuePaisa: number;
  topProducts: Array<{ productTitle: string; quantity: number; revenuePaisa: number }>;
  byChannel: Array<{ channel: string; orders: number; revenuePaisa: number }>;
  byPaymentMethod: Array<{ paymentMethod: string; orders: number; revenuePaisa: number }>;
  daily: Array<{ date: string; orders: number; revenuePaisa: number }>;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function dhakaDayBounds(from: string, to: string): { fromUtc: Date; toUtc: Date } {
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    throw new Error("Report dates must be YYYY-MM-DD");
  }
  const fromUtc = dhakaLocalToUtc(`${from}T00:00`);
  // End of the "to" day in Dhaka = start of the next day, exclusive.
  const [y, m, d] = to.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d) + 24 * 60 * 60 * 1000);
  const nextStr = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
  const toUtc = dhakaLocalToUtc(`${nextStr}T00:00`);
  if (fromUtc >= toUtc) throw new Error("Report start date must be before the end date");
  return { fromUtc, toUtc };
}

export async function getSalesReport(input: SalesReportInput): Promise<SalesReport> {
  const { fromUtc, toUtc } = dhakaDayBounds(input.from, input.to);
  const orders = await prisma.order.findMany({
    where: { createdAt: { gte: fromUtc, lt: toUtc }, status: { not: "cancelled" } },
    select: {
      totalPaisa: true,
      channel: true,
      paymentMethod: true,
      createdAt: true,
      lines: { select: { productTitle: true, quantity: true, unitPricePaisa: true, discountPaisa: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const revenuePaisa = orders.reduce((n, o) => n + o.totalPaisa, 0);
  const byChannelMap = new Map<string, { orders: number; revenuePaisa: number }>();
  const byMethodMap = new Map<string, { orders: number; revenuePaisa: number }>();
  const dailyMap = new Map<string, { orders: number; revenuePaisa: number }>();
  const productMap = new Map<string, { quantity: number; revenuePaisa: number }>();
  for (const o of orders) {
    const ch = byChannelMap.get(o.channel) ?? { orders: 0, revenuePaisa: 0 };
    ch.orders += 1;
    ch.revenuePaisa += o.totalPaisa;
    byChannelMap.set(o.channel, ch);
    const method = o.paymentMethod ?? "unknown";
    const pm = byMethodMap.get(method) ?? { orders: 0, revenuePaisa: 0 };
    pm.orders += 1;
    pm.revenuePaisa += o.totalPaisa;
    byMethodMap.set(method, pm);
    const day = formatDhakaDate(o.createdAt);
    const d = dailyMap.get(day) ?? { orders: 0, revenuePaisa: 0 };
    d.orders += 1;
    d.revenuePaisa += o.totalPaisa;
    dailyMap.set(day, d);
    for (const line of o.lines) {
      const p = productMap.get(line.productTitle) ?? { quantity: 0, revenuePaisa: 0 };
      p.quantity += line.quantity;
      p.revenuePaisa += line.unitPricePaisa * line.quantity - line.discountPaisa;
      productMap.set(line.productTitle, p);
    }
  }

  return {
    from: input.from,
    to: input.to,
    revenuePaisa,
    orders: orders.length,
    averageOrderValuePaisa: orders.length > 0 ? Math.round(revenuePaisa / orders.length) : 0,
    topProducts: [...productMap.entries()]
      .map(([productTitle, v]) => ({ productTitle, ...v }))
      .sort((a, b) => b.revenuePaisa - a.revenuePaisa)
      .slice(0, 10),
    byChannel: [...byChannelMap.entries()]
      .map(([channel, v]) => ({ channel, ...v }))
      .sort((a, b) => b.revenuePaisa - a.revenuePaisa),
    byPaymentMethod: [...byMethodMap.entries()]
      .map(([paymentMethod, v]) => ({ paymentMethod, ...v }))
      .sort((a, b) => b.revenuePaisa - a.revenuePaisa),
    daily: [...dailyMap.entries()]
      .map(([date, v]) => ({ date, ...v }))
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}

function csvCell(value: string | number): string {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV export of a sales report (spec §10): summary + daily + top products. */
export function salesReportCsv(report: SalesReport): string {
  const lines: string[] = [];
  lines.push(["metric", "value"].join(","));
  lines.push(["from", report.from].map((v) => csvCell(v)).join(","));
  lines.push(["to", report.to].map((v) => csvCell(v)).join(","));
  lines.push(["revenue_paisa", report.revenuePaisa].map((v) => csvCell(v)).join(","));
  lines.push(["revenue_bdt", (report.revenuePaisa / 100).toFixed(2)].map((v) => csvCell(v)).join(","));
  lines.push(["orders", report.orders].map((v) => csvCell(v)).join(","));
  lines.push(["average_order_value_paisa", report.averageOrderValuePaisa].map((v) => csvCell(v)).join(","));
  lines.push("");
  lines.push(["date", "orders", "revenue_paisa"].join(","));
  for (const d of report.daily) lines.push([d.date, d.orders, d.revenuePaisa].map((v) => csvCell(v)).join(","));
  lines.push("");
  lines.push(["product", "quantity", "revenue_paisa"].join(","));
  for (const p of report.topProducts) lines.push([p.productTitle, p.quantity, p.revenuePaisa].map((v) => csvCell(v)).join(","));
  lines.push("");
  lines.push(["channel", "orders", "revenue_paisa"].join(","));
  for (const c of report.byChannel) lines.push([c.channel, c.orders, c.revenuePaisa].map((v) => csvCell(v)).join(","));
  lines.push("");
  lines.push(["payment_method", "orders", "revenue_paisa"].join(","));
  for (const p of report.byPaymentMethod) lines.push([p.paymentMethod, p.orders, p.revenuePaisa].map((v) => csvCell(v)).join(","));
  return lines.join("\n") + "\n";
}

/* ------------------------------------------------------------------ */
/* Admin dashboard stats — real DB figures, replacing the seed stats   */
/* ------------------------------------------------------------------ */

export interface DashboardStats {
  orders: number;
  revenuePaisa: number;
  activeProducts: number;
  totalVariants: number;
  lowStockVariants: number;
  soldOutVariants: number;
  customers: number;
  recentOrders: Array<{ id: string; orderNumber: string; totalPaisa: number; status: string; paymentStatus: string; createdAt: Date }>;
  recentProducts: Array<{ id: string; handle: string; title: string; variants: number; minPricePaisa: number }>;
}

export async function getDashboardStats(): Promise<DashboardStats> {
  const [ordersAgg, orderCount, activeProducts, totalVariants, customers, recentOrders, recentProducts, levels] =
    await Promise.all([
      prisma.order.aggregate({
        _sum: { totalPaisa: true },
        where: { status: { not: "cancelled" } },
      }),
      prisma.order.count({ where: { status: { not: "cancelled" } } }),
      prisma.product.count({ where: { status: "active", isDeleted: false } }),
      prisma.variant.count({ where: { product: { isDeleted: false } } }),
      prisma.customer.count(),
      prisma.order.findMany({
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, orderNumber: true, totalPaisa: true, status: true, paymentStatus: true, createdAt: true },
      }),
      prisma.product.findMany({
        where: { isDeleted: false },
        orderBy: { createdAt: "desc" },
        take: 5,
        include: { variants: { select: { pricePaisa: true } } },
      }),
      prisma.inventoryLevel.findMany({
        where: { trackInventory: true },
        select: { onHand: true, reserved: true, lowStockThreshold: true },
      }),
    ]);

  let lowStockVariants = 0;
  let soldOutVariants = 0;
  for (const l of levels) {
    const available = l.onHand - l.reserved;
    if (available <= 0) soldOutVariants += 1;
    else if (available <= l.lowStockThreshold) lowStockVariants += 1;
  }

  return {
    orders: orderCount,
    revenuePaisa: ordersAgg._sum.totalPaisa ?? 0,
    activeProducts,
    totalVariants,
    lowStockVariants,
    soldOutVariants,
    customers,
    recentOrders: recentOrders.map((o) => ({ ...o, status: String(o.status), paymentStatus: String(o.paymentStatus) })),
    recentProducts: recentProducts.map((p) => ({
      id: p.id,
      handle: p.handle,
      title: p.title,
      variants: p.variants.length,
      minPricePaisa: p.variants.length > 0 ? Math.min(...p.variants.map((v) => v.pricePaisa)) : 0,
    })),
  };
}
