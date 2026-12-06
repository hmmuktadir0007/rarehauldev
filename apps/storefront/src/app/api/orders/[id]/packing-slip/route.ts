/**
 * GET /api/orders/[id]/packing-slip — packing-slip PDF (spec §10).
 * Same access rule as the invoice: staff or the owning customer.
 */
import { NextResponse } from "next/server";
import { getOrder, getOrderByNumber } from "@ecommerce/db/orders";
import { generatePackingSlipPdf } from "@ecommerce/db/invoice";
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
  const pdf = await generatePackingSlipPdf(order);
  return new NextResponse(pdf as unknown as BodyInit, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="packing-slip-${order.orderNumber}.pdf"`,
    },
  });
}
