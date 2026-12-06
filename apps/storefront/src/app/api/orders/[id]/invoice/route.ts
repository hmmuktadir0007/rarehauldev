/**
 * GET /api/orders/[id]/invoice — invoice PDF (spec §12).
 * The id may be the order UUID or the order number. Staff (any role)
 * or the owning customer may download it; everyone else gets 404
 * (no existence leak). The invoice number is idempotent — the same
 * order always returns the same INV number.
 */
import { NextResponse } from "next/server";
import { getOrder, getOrderByNumber } from "@ecommerce/db/orders";
import { getInvoicePdf } from "@ecommerce/db/invoice";
import { auth } from "@/lib/auth";
import { canAccessOrderPdf } from "@/lib/checkout-server";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const order = (await getOrder(id)) ?? (await getOrderByNumber(id.toUpperCase()));
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });
  const session = await auth();
  if (!(await canAccessOrderPdf(order, session))) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }
  const pdf = await getInvoicePdf(order.id);
  return new NextResponse(pdf as unknown as BodyInit, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="invoice-${order.orderNumber}.pdf"`,
    },
  });
}
