/**
 * POST /api/checkout/simulate — simulation-only payment outcome
 * (spec §15). Called by the /checkout/payment-simulate page after the
 * customer picks "Simulate successful payment" or "Simulate failed
 * payment". The HMAC token (issued by the adapter at order time) is
 * verified, the adapter's simulation webhook runs (idempotent via the
 * Prisma-backed store), and the order is confirmed or failed.
 * Any call that is not a genuine simulation — bad token, unknown
 * gateway, a gateway with real credentials, COD — is rejected.
 */
import { logError } from "@/lib/log";
import { NextResponse } from "next/server";
import {
  confirmOrderPayment,
  failOrderPayment,
  getOrderByNumber,
  OrderValidationError,
} from "@ecommerce/db/orders";
import {
  getAdapterForMethod,
  verifySimulationToken,
} from "@ecommerce/payments";
import { getGatewayConfigs } from "@/lib/checkout-server";
import { webhookStore } from "@/lib/webhook-store";

export const runtime = "nodejs";

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Request body is not valid JSON" }, { status: 400 });
  }
  const gateway = typeof body.gateway === "string" ? body.gateway : "";
  const orderNumber = typeof body.order === "string" ? body.order : "";
  const token = typeof body.token === "string" ? body.token : "";
  const outcome = body.outcome === "failed" ? "failed" : body.outcome === "paid" ? "paid" : "";

  if (!gateway || !orderNumber || !token || !outcome) {
    return NextResponse.json(
      { error: "gateway, order, token and outcome (paid|failed) are required" },
      { status: 400 }
    );
  }
  if (!verifySimulationToken(gateway, orderNumber, token)) {
    return NextResponse.json(
      { error: "Invalid simulation token — this payment-simulate link was not issued by Rarehaul" },
      { status: 403 }
    );
  }
  const order = await getOrderByNumber(orderNumber);
  if (!order) return NextResponse.json({ error: `Order not found: ${orderNumber}` }, { status: 404 });

  let adapter;
  try {
    const configs = await getGatewayConfigs();
    adapter = getAdapterForMethod(gateway, configs, webhookStore);
  } catch {
    return NextResponse.json({ error: `Unknown payment method: "${gateway}"` }, { status: 400 });
  }
  if (gateway === "cod" || !("simulation" in adapter) || !(adapter as { simulation?: boolean }).simulation) {
    return NextResponse.json(
      { error: `Gateway "${gateway}" is not in simulation mode — simulation is only for gateways without credentials` },
      { status: 400 }
    );
  }

  try {
    const result = await adapter.handleWebhook(
      { simulated: true, outcome, orderNumber, token },
      ""
    );
    if (result.status === "paid") {
      const confirmed = await confirmOrderPayment(order.id, {
        gateway,
        gatewayReference: `SIM-${gateway.toUpperCase()}-${orderNumber}`,
        amountPaisa: order.totalPaisa,
        idempotencyKey: `sim-${gateway}-${orderNumber}`,
      });
      return NextResponse.json({ ok: true, status: "paid", orderNumber, paymentStatus: confirmed.paymentStatus });
    }
    const failed = await failOrderPayment(order.id, {
      reason: `Simulated ${gateway} payment failed`,
      idempotencyKey: `sim-fail-${gateway}-${orderNumber}`,
    });
    return NextResponse.json({ ok: true, status: "failed", orderNumber, paymentStatus: failed.paymentStatus });
  } catch (e) {
    if (e instanceof OrderValidationError) {
      return NextResponse.json({ error: e.errors.join(" ") }, { status: 400 });
    }
    logError("POST /api/checkout/simulate failed:", e);
    return NextResponse.json({ error: "Simulation failed. Please try again." }, { status: 500 });
  }
}
