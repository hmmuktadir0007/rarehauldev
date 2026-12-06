/**
 * POST /api/payments/webhook/[gateway] — gateway callbacks / IPN
 * (spec §15). The adapter verifies the gateway signature and
 * deduplicates via the Prisma-backed WebhookIdempotencyStore; the
 * outcome is then applied to the order (confirm = amount + order
 * matching enforced by confirmOrderPayment; fail = reservation
 * released). Always answers 200 quickly for a recognised duplicate
 * or an unknown order — the route never throws, so a gateway retry
 * cannot create a second confirmation.
 */
import { NextResponse } from "next/server";
import { getAdapterForMethod } from "@ecommerce/payments";
import { getGatewayConfigs } from "@/lib/checkout-server";
import { webhookStore } from "@/lib/webhook-store";
import { applyWebhookResult } from "@/lib/payment-webhook";

export const runtime = "nodejs";

async function readPayload(req: Request): Promise<Record<string, unknown>> {
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const text = await req.text();
    return Object.fromEntries(new URLSearchParams(text).entries());
  }
  try {
    const json = (await req.json()) as unknown;
    return json && typeof json === "object" && !Array.isArray(json)
      ? (json as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ gateway: string }> }) {
  const { gateway } = await ctx.params;
  if (!["sslcommerz", "bkash", "nagad"].includes(gateway)) {
    return NextResponse.json({ error: `Unknown payment gateway: "${gateway}"` }, { status: 400 });
  }
  const payload = await readPayload(req);
  const signature =
    req.headers.get("x-gateway-signature") ??
    (typeof payload.verify_sign === "string" ? payload.verify_sign : "") ??
    "";
  let adapter;
  try {
    const configs = await getGatewayConfigs();
    adapter = getAdapterForMethod(gateway, configs, webhookStore);
  } catch {
    return NextResponse.json({ error: `Unknown payment method: "${gateway}"` }, { status: 400 });
  }
  let result;
  try {
    result = await adapter.handleWebhook(payload, signature);
  } catch (e) {
    // Signature failure / malformed payload: tell the gateway, do not
    // touch the order. (A duplicate is handled inside the adapter and
    // returns the stored result instead of throwing.)
    console.error(`Webhook ${gateway} rejected:`, e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Webhook verification failed" },
      { status: 400 }
    );
  }
  try {
    const applied = await applyWebhookResult(gateway, result, payload);
    return NextResponse.json({
      ok: true,
      status: applied.status,
      orderNumber: applied.order?.orderNumber ?? result.orderId,
      ...(applied.note ? { note: applied.note } : {}),
    });
  } catch (e) {
    // Payment succeeded at the gateway but the order update failed
    // (§15): the transaction row is recorded as received and staff
    // complete or refund it manually — never create a second order.
    console.error(`Webhook ${gateway} outcome could not be applied to order ${result.orderId}:`, e);
    return NextResponse.json(
      {
        ok: false,
        status: result.status,
        orderNumber: result.orderId,
        note: "Payment recorded at the gateway; the order update needs staff attention.",
      },
      { status: 200 }
    );
  }
}
