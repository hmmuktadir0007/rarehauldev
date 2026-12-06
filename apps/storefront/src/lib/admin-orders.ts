"use server";
/**
 * Admin order actions (Phase 6, spec §10/§15). Thin auth + RBAC
 * wrappers around the orders service in @ecommerce/db — every write
 * is audit-logged by the service. Errors are returned as data so the
 * form can show them inline and keep the staff member's input.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  cancelOrder,
  createShipment,
  markShipmentDelivered,
  OrderValidationError,
  receiveReturn,
  refundOrder,
  requestReturn,
  setOrderStatus,
  type OrderView,
} from "@ecommerce/db/orders";
import { actor, type ActionResult } from "./admin-actions";
import type { OrderStatus } from "@prisma/client";

function toResult(e: unknown): ActionResult {
  if (e instanceof OrderValidationError) return { ok: false, errors: e.errors };
  return { ok: false, errors: [e instanceof Error ? e.message : "Something went wrong. Please try again."] };
}

function revalidateOrder(orderId: string) {
  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${orderId}`);
}

const ORDER_STATUSES = [
  "pending_payment", "paid", "preparing", "shipped", "delivered",
  "cancelled", "refunded", "returned", "on_hold",
] as const;

export async function setOrderStatusAction(orderId: string, toStatus: string, note?: string): Promise<ActionResult> {
  const gate = await actor("orders.edit");
  if ("error" in gate) return gate.error;
  if (!(ORDER_STATUSES as readonly string[]).includes(toStatus)) {
    return { ok: false, errors: [`Unknown order status: "${toStatus}"`] };
  }
  try {
    await setOrderStatus(orderId, toStatus as OrderStatus, gate.actor, note?.trim() || undefined);
    revalidateOrder(orderId);
    return { ok: true, message: `Order moved to ${toStatus}` };
  } catch (e) {
    return toResult(e);
  }
}

export async function cancelOrderAction(orderId: string, restock: boolean): Promise<ActionResult> {
  const gate = await actor("orders.cancel");
  if ("error" in gate) return gate.error;
  try {
    await cancelOrder(orderId, gate.actor, { restock });
    revalidateOrder(orderId);
    return { ok: true, message: "Order cancelled" };
  } catch (e) {
    return toResult(e);
  }
}

const shipmentSchema = z.object({
  carrier: z.string().trim().min(1, "Carrier is required").max(100),
  trackingNumber: z.string().trim().min(1, "Tracking number is required").max(100),
  lineIds: z.array(z.string()).optional(),
});

export async function createShipmentAction(
  orderId: string,
  input: { carrier: string; trackingNumber: string; lineIds?: string[] }
): Promise<ActionResult> {
  const gate = await actor("orders.edit");
  if ("error" in gate) return gate.error;
  const parsed = shipmentSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => i.message) };
  }
  try {
    await createShipment(orderId, parsed.data, gate.actor);
    revalidateOrder(orderId);
    return { ok: true, message: `Shipped via ${parsed.data.carrier} — ${parsed.data.trackingNumber}` };
  } catch (e) {
    return toResult(e);
  }
}

export async function markDeliveredAction(orderId: string, shipmentId: string): Promise<ActionResult> {
  const gate = await actor("orders.edit");
  if ("error" in gate) return gate.error;
  try {
    await markShipmentDelivered(shipmentId, gate.actor);
    revalidateOrder(orderId);
    return { ok: true, message: "Shipment marked delivered" };
  } catch (e) {
    return toResult(e);
  }
}

const refundSchema = z.object({
  lines: z.array(z.object({ orderLineId: z.string().min(1), quantity: z.number().int().min(1) })).optional(),
  amountPaisa: z.number().int().min(1).optional(),
  restock: z.boolean().optional(),
});

export async function refundOrderAction(
  orderId: string,
  input: { lines?: Array<{ orderLineId: string; quantity: number }>; amountPaisa?: number; restock?: boolean }
): Promise<{ ok: boolean; errors?: string[]; message?: string; refundedPaisa?: number }> {
  const gate = await actor("orders.refund");
  if ("error" in gate) return gate.error;
  const parsed = refundSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => i.message) };
  }
  if (!parsed.data.lines?.length && parsed.data.amountPaisa == null) {
    // No lines and no amount = full refund of the remaining balance.
  }
  try {
    const { order, refundedPaisa } = await refundOrder(orderId, gate.actor, parsed.data);
    revalidateOrder(orderId);
    return {
      ok: true,
      refundedPaisa,
      message: `Refunded ${refundedPaisa} paisa for order ${order.orderNumber}`,
    };
  } catch (e) {
    return toResult(e);
  }
}

const returnRequestSchema = z.object({
  lines: z.array(z.object({ orderLineId: z.string().min(1), quantity: z.number().int().min(1) })).min(1, "Select at least one item to return"),
  reason: z.string().trim().min(1, "A return reason is required").max(500),
});

export async function requestReturnAction(
  orderId: string,
  input: { lines: Array<{ orderLineId: string; quantity: number }>; reason: string }
): Promise<ActionResult> {
  const gate = await actor("orders.edit");
  if ("error" in gate) return gate.error;
  const parsed = returnRequestSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => i.message) };
  }
  try {
    await requestReturn(orderId, parsed.data, gate.actor);
    revalidateOrder(orderId);
    return { ok: true, message: "Return requested" };
  } catch (e) {
    return toResult(e);
  }
}

const receiveReturnSchema = z.object({
  restock: z.boolean(),
  refundPaisa: z.number().int().min(0).optional(),
  storeCreditPaisa: z.number().int().min(0).optional(),
});

export async function receiveReturnAction(
  orderId: string,
  returnId: string,
  input: { restock: boolean; refundPaisa?: number; storeCreditPaisa?: number }
): Promise<ActionResult> {
  const gate = await actor("orders.edit");
  if ("error" in gate) return gate.error;
  const parsed = receiveReturnSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => i.message) };
  }
  try {
    await receiveReturn(returnId, gate.actor, parsed.data);
    revalidateOrder(orderId);
    return { ok: true, message: "Return received" };
  } catch (e) {
    return toResult(e);
  }
}

/** Notes + tags editing (spec §10): order contents include notes and tags. */
export async function updateOrderNotesAction(
  orderId: string,
  input: { notes?: string; tags?: string[] }
): Promise<ActionResult> {
  const gate = await actor("orders.edit");
  if ("error" in gate) return gate.error;
  const notes = (input.notes ?? "").trim().slice(0, 1000);
  const tags = (input.tags ?? [])
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 50);
  if (tags.some((t) => t.length > 40)) {
    return { ok: false, errors: ["Each tag must be at most 40 characters"] };
  }
  try {
    const { prisma } = await import("@ecommerce/db/client");
    const before = await prisma.order.findUnique({ where: { id: orderId }, select: { notes: true, tags: true } });
    if (!before) return { ok: false, errors: [`Order not found: ${orderId}`] };
    await prisma.order.update({ where: { id: orderId }, data: { notes: notes || null, tags } });
    await prisma.auditLog.create({
      data: {
        userId: gate.actor.id,
        action: "order.update",
        entity: "Order",
        entityId: orderId,
        before: before as never,
        after: { notes: notes || null, tags } as never,
      },
    });
    revalidateOrder(orderId);
    return { ok: true, message: "Notes and tags saved" };
  } catch (e) {
    return toResult(e);
  }
}

export type { OrderView };
