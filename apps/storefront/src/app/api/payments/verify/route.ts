/**
 * GET /api/payments/verify?order=<number>&gateway=<id> — status check
 * (spec §15). The success page polls this when the webhook has not
 * arrived yet (customer closed the browser, webhook delayed). The
 * order stays Pending until the webhook or this check confirms it.
 * For simulation gateways the check reads the Prisma-backed webhook
 * store via the adapter; for live gateways it asks the gateway.
 * A confirmed payment is applied exactly once (idempotent confirm).
 */
import { logError } from "@/lib/log";
import { NextResponse } from "next/server";
import { getOrderByNumber } from "@ecommerce/db/orders";
import { getAdapterForMethod } from "@ecommerce/payments";
import { getGatewayConfigs } from "@/lib/checkout-server";
import { webhookStore } from "@/lib/webhook-store";
import { applyWebhookResult } from "@/lib/payment-webhook";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const orderNumber = params.get("order") ?? "";
  const gateway = params.get("gateway") ?? "";
  if (!orderNumber || !gateway) {
    return NextResponse.json({ error: "order and gateway query parameters are required" }, { status: 400 });
  }
  const order = await getOrderByNumber(orderNumber);
  if (!order) return NextResponse.json({ error: `Order not found: ${orderNumber}` }, { status: 404 });
  if (order.paymentStatus === "paid") {
    return NextResponse.json({ orderNumber, status: "paid", paymentStatus: "paid", totalPaisa: order.totalPaisa });
  }
  if (order.paymentStatus === "payment_failed") {
    return NextResponse.json({ orderNumber, status: "failed", paymentStatus: "payment_failed", totalPaisa: order.totalPaisa });
  }
  let adapter;
  try {
    const configs = await getGatewayConfigs();
    adapter = getAdapterForMethod(gateway, configs, webhookStore);
  } catch {
    return NextResponse.json({ error: `Unknown payment method: "${gateway}"` }, { status: 400 });
  }
  // The reference the gateway knows this payment by: the latest
  // transaction's reference, or the simulation reference for
  // credential-less gateways.
  const latestTx = [...(order.transactions ?? [])].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  )[0];
  const reference =
    latestTx?.gatewayReference ??
    (("simulation" in adapter) && (adapter as { simulation?: boolean }).simulation
      ? `SIM-${gateway.toUpperCase()}-${orderNumber}`
      : undefined);
  if (!reference) {
    return NextResponse.json({ orderNumber, status: "pending", paymentStatus: order.paymentStatus, totalPaisa: order.totalPaisa });
  }
  let verified;
  try {
    verified = await adapter.verifyPayment(reference);
  } catch (e) {
    logError(`Verify ${gateway} for ${orderNumber} failed:`, e);
    return NextResponse.json({ orderNumber, status: "pending", paymentStatus: order.paymentStatus, totalPaisa: order.totalPaisa });
  }
  if (verified.status === "paid" || verified.status === "failed") {
    try {
      const applied = await applyWebhookResult(gateway, { orderId: orderNumber, status: verified.status }, { paymentReference: reference });
      return NextResponse.json({
        orderNumber,
        status: applied.status,
        paymentStatus: applied.order?.paymentStatus ?? order.paymentStatus,
        totalPaisa: order.totalPaisa,
      });
    } catch (e) {
      logError(`Verify ${gateway} outcome could not be applied to ${orderNumber}:`, e);
      return NextResponse.json({ orderNumber, status: verified.status, paymentStatus: order.paymentStatus, note: "Payment recorded; the order update needs staff attention." });
    }
  }
  return NextResponse.json({ orderNumber, status: "pending", paymentStatus: order.paymentStatus, totalPaisa: order.totalPaisa });
}
