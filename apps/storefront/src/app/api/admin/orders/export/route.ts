/**
 * GET /api/admin/orders/export — CSV export of the filtered order list
 * (spec §10). Staff only, `orders.export` permission. Filters come from
 * the same query parameters as the admin list page.
 */
import { NextResponse } from "next/server";
import { exportOrdersCsv, type ListOrdersFilters } from "@ecommerce/db/orders";
import { requireAdminStatus } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const gate = await requireAdminStatus("orders.export");
  if ("error" in gate) return gate.error;
  const params = new URL(req.url).searchParams;
  const tags = params.get("tags");
  const filters: ListOrdersFilters = {
    status: params.get("status") ?? undefined,
    paymentStatus: params.get("paymentStatus") ?? undefined,
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
    channel: params.get("channel") ?? undefined,
    tags: tags ? tags.split(",").map((t) => t.trim()).filter(Boolean) : undefined,
    location: params.get("location") ?? undefined,
    search: params.get("search") ?? undefined,
  };
  const csv = await exportOrdersCsv(filters);
  const stamp = new Date().toISOString().slice(0, 10);
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="rarehaul-orders-${stamp}.csv"`,
    },
  });
}
