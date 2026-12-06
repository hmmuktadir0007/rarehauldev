/**
 * Prisma-backed WebhookIdempotencyStore (Phase 6, spec §15).
 *
 * The adapter-level in-memory store is not safe across restarts, so
 * webhook results are persisted in `PaymentTransaction` rows — the same
 * table `confirmOrderPayment` uses as the authoritative idempotency
 * record. To avoid colliding with the confirm flow, webhook records
 * are stored under a namespaced key (`webhook-store:<adapter key>`);
 * the confirm/fail routes use their own keys and never see these rows
 * as payment confirmations (their `status` is "received", their
 * amount is 0, and their `rawPayload` says so).
 *
 * `orderId` in StoredWebhookResult is the ORDER NUMBER (that is what
 * the adapters return — tran_id / merchantInvoiceNumber). It is
 * resolved to the real order UUID for the FK; when the order cannot
 * be resolved yet (webhook ahead of the order row — should not happen
 * for Rarehaul-issued orders, but a gateway retry could race), the
 * result is kept in a process-local fallback map so a duplicate call
 * in the same process still returns the stored result instead of
 * re-processing.
 *
 * The persisted row is deliberately NOT a payment: its status is
 * "received" (the gateway said so, the order update is separate) and
 * the true outcome lives in `rawPayload.webhookStatus`. A row stored
 * as status "paid" with the gateway's reference would collide with
 * `confirmOrderPayment`'s by-reference dedup — the confirm would
 * short-circuit on the idempotency record and never apply the
 * payment — and it would show up in the order's transaction list as
 * a second, ৳0 "paid" payment. The confirm/fail routes use their own
 * idempotency keys and references, so the two layers never see each
 * other's rows as payments.
 */
import { prisma } from "@ecommerce/db/client";
import type {
  StoredWebhookResult,
  WebhookIdempotencyStore,
} from "@ecommerce/payments";

const PREFIX = "webhook-store:";

const memoryFallback = new Map<string, StoredWebhookResult>();
const memoryByRef = new Map<string, StoredWebhookResult>();

function namespaced(key: string): string {
  return key.startsWith(PREFIX) ? key : `${PREFIX}${key}`;
}

function toResult(tx: {
  order: { orderNumber: string };
  status: string;
  rawPayload?: unknown;
}): StoredWebhookResult {
  // Webhook-store rows carry the outcome in rawPayload.webhookStatus;
  // a plain transaction row maps its own status.
  const payload = (tx.rawPayload ?? {}) as Record<string, unknown>;
  const webhookStatus =
    payload.webhookIdempotency === true && typeof payload.webhookStatus === "string"
      ? payload.webhookStatus
      : null;
  const status = webhookStatus ?? tx.status;
  return {
    orderId: tx.order.orderNumber,
    status: (status === "paid" ? "paid" : status === "failed" ? "failed" : "pending") as StoredWebhookResult["status"],
  };
}

export class PrismaWebhookStore implements WebhookIdempotencyStore {
  async findByIdempotencyKey(key: string): Promise<StoredWebhookResult | null> {
    const mem = memoryFallback.get(key);
    if (mem) return mem;
    const row = await prisma.paymentTransaction.findUnique({
      where: { idempotencyKey: namespaced(key) },
      include: { order: { select: { orderNumber: true } } },
    });
    return row ? toResult(row) : null;
  }

  async findByGatewayReference(gateway: string, reference: string): Promise<StoredWebhookResult | null> {
    const mem = memoryByRef.get(`${gateway}:${reference}`);
    if (mem) return mem;
    const row = await prisma.paymentTransaction.findFirst({
      where: { gateway, gatewayReference: reference, idempotencyKey: { startsWith: PREFIX } },
      include: { order: { select: { orderNumber: true } } },
    });
    return row ? toResult(row) : null;
  }

  async record(
    key: string,
    gateway: string,
    reference: string | undefined,
    result: StoredWebhookResult
  ): Promise<void> {
    memoryFallback.set(key, result);
    if (reference) memoryByRef.set(`${gateway}:${reference}`, result);
    const order = await prisma.order.findUnique({
      where: { orderNumber: result.orderId },
      select: { id: true },
    });
    if (!order) return; // order row not visible yet — memory fallback covers this process
    await prisma.paymentTransaction.upsert({
      where: { idempotencyKey: namespaced(key) },
      update: {
        // Keep the row "received" on update too — see the header note.
        gatewayReference: reference ?? undefined,
        rawPayload: {
          webhookIdempotency: true,
          webhookKey: key,
          webhookStatus: result.status,
        },
      },
      create: {
        orderId: order.id,
        gateway,
        gatewayReference: reference ?? null,
        status: "received",
        amountPaisa: 0,
        idempotencyKey: namespaced(key),
        rawPayload: {
          webhookIdempotency: true,
          webhookKey: key,
          webhookStatus: result.status,
        },
      },
    });
  }
}

/** One shared instance for the route handlers. */
export const webhookStore = new PrismaWebhookStore();
