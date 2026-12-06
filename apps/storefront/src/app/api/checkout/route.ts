/**
 * POST /api/checkout — place an order (spec §3.6/§9/§10/§15).
 * Server-side validation is the enforcement: the body is passed to
 * `createOrder`, whose Zod schema rejects bad addresses, bad phones,
 * over-limit quantities and unavailable methods. The client keeps its
 * own idempotency key in localStorage and resends it on retry, so a
 * network drop can never create a second order (§15).
 * On success the payment is initiated via the gateway adapter; a
 * gateway failure leaves the order pending_payment (reservation held
 * for 15 minutes) and the client shows the alternatives — the cart
 * and form data are never lost.
 */
import { logError } from "@/lib/log";
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import {
  createOrder,
  OrderValidationError,
  runPendingOrderJobs,
} from "@ecommerce/db/orders";
import { getAdapterForMethod } from "@ecommerce/payments";
import { auth } from "@/lib/auth";
import { getGatewayConfigs } from "@/lib/checkout-server";

export const runtime = "nodejs";

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Request body is not valid JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Expected a JSON object body" }, { status: 400 });
  }
  const input = body as Record<string, unknown>;

  // Signed-in customers place the order on their account; guests get a
  // customer row keyed by email inside createOrder.
  const session = await auth().catch(() => null);
  const sessionUser = session?.user as unknown as { id?: string; accountType?: string } | undefined;
  const customerId =
    sessionUser?.accountType === "customer" && typeof sessionUser.id === "string"
      ? sessionUser.id
      : undefined;

  const idempotencyKey =
    typeof input.idempotencyKey === "string" && input.idempotencyKey.trim() !== ""
      ? input.idempotencyKey.trim().slice(0, 200)
      : randomUUID();

  // Opportunistic expiry run (§9): a checkout should never be blocked
  // by another customer's expired reservation.
  await runPendingOrderJobs().catch(() => undefined);

  let order;
  try {
    order = await createOrder(
      { ...(input as object), customerId, idempotencyKey } as never,
      undefined
    );
  } catch (e) {
    if (e instanceof OrderValidationError) {
      return NextResponse.json({ error: e.errors.join(" ") , errors: e.errors }, { status: 400 });
    }
    logError("POST /api/checkout createOrder failed:", e);
    return NextResponse.json({ error: "Could not place the order. Please try again." }, { status: 500 });
  }

  // COD: confirmed at placement; the customer pays cash on delivery.
  if (order.paymentMethod === "cod") {
    return NextResponse.json({
      orderNumber: order.orderNumber,
      orderId: order.id,
      payment: {
        status: "pending",
        message: "Pay in cash when your order arrives.",
        ...(order.codFeePaisa > 0 ? { feePaisa: order.codFeePaisa } : {}),
      },
      totalPaisa: order.totalPaisa,
    });
  }

  // Online payment: initiate via the adapter (simulation redirect when
  // the gateway has no credentials — clearly labelled, no real charge).
  try {
    const configs = await getGatewayConfigs();
    const adapter = getAdapterForMethod(order.paymentMethod ?? "", configs);
    const shipping = order.shippingAddress as Record<string, unknown> | null;
    const result = await adapter.initiatePayment({
      orderId: order.id,
      orderNumber: order.orderNumber,
      amountPaisa: order.totalPaisa,
      currency: order.currency,
      customerEmail: order.customer?.email,
      customerPhone: typeof shipping?.phone === "string" ? shipping.phone : undefined,
      idempotencyKey,
    });
    return NextResponse.json({
      orderNumber: order.orderNumber,
      orderId: order.id,
      payment: {
        status: result.status,
        redirectUrl: result.redirectUrl,
        message: result.message,
        gatewayReference: result.gatewayReference,
        ...(result.feePaisa ? { feePaisa: result.feePaisa } : {}),
      },
      totalPaisa: order.totalPaisa,
    });
  } catch (e) {
    // Gateway down (§15): the order exists and the reservation is held,
    // so the customer can retry or pick another method — nothing is lost.
    logError(`POST /api/checkout initiatePayment failed (${order.paymentMethod}):`, e);
    return NextResponse.json(
      {
        orderNumber: order.orderNumber,
        orderId: order.id,
        payment: {
          status: "failed",
          message: `We could not reach ${order.paymentMethod}. Your order ${order.orderNumber} is placed and held for 15 minutes — please try another payment method or try again.`,
        },
        totalPaisa: order.totalPaisa,
      },
      { status: 502 }
    );
  }
}
