/**
 * GET /api/orders/by-number/[number] — public order summary for the
 * success page (spec §3.6). Returns only the non-sensitive fields a
 * confirmation page needs (number, status, payment status, total);
 * no name, email, address or line items — the full order is only
 * available to the owning customer, a guest with the order email, or
 * staff (see /account/orders and the admin pages).
 */
import { NextResponse } from "next/server";
import { getOrderByNumber } from "@ecommerce/db/orders";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ number: string }> }) {
  const { number } = await ctx.params;
  const order = await getOrderByNumber(number.toUpperCase());
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });
  return NextResponse.json({
    orderNumber: order.orderNumber,
    id: order.id,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    totalPaisa: order.totalPaisa,
  });
}
