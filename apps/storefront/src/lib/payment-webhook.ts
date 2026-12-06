/**
 * Shared webhook outcome handling (spec §15). The adapter has already
 * verified the signature and deduplicated via the Prisma-backed store;
 * this applies the outcome to the order — confirm (amount + order
 * matching enforced by confirmOrderPayment) or fail (releases the
 * reservation, order stays pending_payment so the customer can retry).
 * A duplicate outcome is a no-op: confirmOrderPayment is idempotent
 * and failOrderPayment refuses an already-paid order.
 */
import {
  confirmOrderPayment,
  failOrderPayment,
  getOrderByNumber,
  type OrderView,
} from "@ecommerce/db/orders";

export function gatewayReferenceFromPayload(payload: Record<string, unknown>): string | undefined {
  for (const key of ["val_id", "paymentID", "paymentReferenceId", "tran_id", "trxID"]) {
    const v = payload[key];
    if (typeof v === "string" && v !== "") return v;
  }
  return undefined;
}

export async function applyWebhookResult(
  gateway: string,
  result: { orderId: string; status: "initiated" | "paid" | "failed" | "pending" },
  rawPayload: Record<string, unknown>
): Promise<{ order: OrderView | null; status: string; note?: string }> {
  const order = await getOrderByNumber(result.orderId);
  if (!order) return { order: null, status: result.status, note: `No order matches ${result.orderId}` };
  const reference = gatewayReferenceFromPayload(rawPayload);
  if (result.status === "paid") {
    const confirmed = await confirmOrderPayment(order.id, {
      gateway,
      gatewayReference: reference ?? `WEBHOOK-${gateway.toUpperCase()}-${order.orderNumber}`,
      amountPaisa: order.totalPaisa,
      idempotencyKey: `webhook-${gateway}-${order.orderNumber}-${reference ?? "noref"}`,
      rawPayload,
    });
    return { order: confirmed, status: "paid" };
  }
  if (result.status === "failed") {
    const failed = await failOrderPayment(order.id, {
      reason: `Payment failed via ${gateway}`,
      idempotencyKey: `webhook-fail-${gateway}-${order.orderNumber}-${reference ?? "noref"}`,
    });
    return { order: failed, status: "failed" };
  }
  return { order, status: result.status, note: "Payment still pending — no order change" };
}
