/**
 * GET /api/orders/[id]/shipping-label/[shipmentId] — shipping-label
 * PDF for one shipment (spec §10). Same access rule as the invoice:
 * staff or the owning customer. The shipment must belong to the order.
 */
import { NextResponse } from "next/server";
import { getOrder, getOrderByNumber } from "@ecommerce/db/orders";
import { generateShippingLabelPdf } from "@ecommerce/db/invoice";
import { auth } from "@/lib/auth";
import { canAccessOrderPdf } from "@/lib/checkout-server";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; shipmentId: string }> }) {
  const { id, shipmentId } = await ctx.params;
  const order = (await getOrder(id)) ?? (await getOrderByNumber(id.toUpperCase()));
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });
  const session = await auth();
  if (!(await canAccessOrderPdf(order, session))) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }
  const shipment = order.shipments.find((s) => s.id === shipmentId);
  if (!shipment) return NextResponse.json({ error: "Shipment not found" }, { status: 404 });
  const pdf = await generateShippingLabelPdf(order, {
    carrier: shipment.carrier,
    trackingNumber: shipment.trackingNumber,
  });
  return new NextResponse(pdf as unknown as BodyInit, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="shipping-label-${order.orderNumber}-${shipment.trackingNumber}.pdf"`,
    },
  });
}
