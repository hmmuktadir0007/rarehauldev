"use client";
/**
 * Admin order actions (spec §10/§15) — one client component with a
 * form per action, each calling the matching server action in
 * lib/admin-orders.ts and showing the result inline. Destructive
 * actions (cancel, refund) confirm with the order number in the
 * dialog, per spec §4.1.
 */
import { useState } from "react";
import { formatBDT } from "@ecommerce/core/money";
import {
  cancelOrderAction,
  createShipmentAction,
  markDeliveredAction,
  receiveReturnAction,
  refundOrderAction,
  requestReturnAction,
  setOrderStatusAction,
  updateOrderNotesAction,
  type OrderView,
} from "@/lib/admin-orders";

/** Client-side copy of the service transition map (the service module
 *  imports Prisma and cannot be bundled into a client component).
 *  The server re-validates every transition, so this is display only. */
const ORDER_TRANSITIONS: Record<string, string[]> = {
  pending_payment: ["paid", "preparing", "cancelled", "on_hold"],
  paid: ["preparing", "cancelled", "on_hold"],
  preparing: ["shipped", "cancelled", "on_hold"],
  shipped: ["delivered", "returned"],
  delivered: ["returned", "refunded"],
  cancelled: [],
  refunded: [],
  returned: [],
  on_hold: ["pending_payment", "paid", "preparing"],
};

function Result({ message, error }: { message: string | null; error: string | null }) {
  if (message) return <p role="status" className="mt-2 text-sm text-[#007D48]">{message}</p>;
  if (error) return <p role="alert" className="mt-2 text-sm text-[#D30005]">{error}</p>;
  return null;
}

export default function OrderActions({
  order,
  canEdit,
  canRefund,
  canCancel,
}: {
  order: OrderView;
  canEdit: boolean;
  canRefund: boolean;
  canCancel: boolean;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const allowed = ORDER_TRANSITIONS[order.status] ?? [];
  const [toStatus, setToStatus] = useState(allowed[0] ?? "");
  const [statusNote, setStatusNote] = useState("");

  const [carrier, setCarrier] = useState("");
  const [tracking, setTracking] = useState("");
  const [shipLineIds, setShipLineIds] = useState<string[]>([]);

  const [refundLines, setRefundLines] = useState<Record<string, number>>({});
  const [refundAmount, setRefundAmount] = useState("");
  const [refundRestock, setRefundRestock] = useState(true);

  const [returnLines, setReturnLines] = useState<Record<string, number>>({});
  const [returnReason, setReturnReason] = useState("");

  const [receiveRestock, setReceiveRestock] = useState(true);
  const [receiveRefund, setReceiveRefund] = useState("");
  const [receiveCredit, setReceiveCredit] = useState("");

  const [notes, setNotes] = useState(order.notes ?? "");
  const [tags, setTags] = useState((order.tags ?? []).join(", "));

  const [cancelRestock, setCancelRestock] = useState(true);

  async function run(fn: () => Promise<{ ok: boolean; errors?: string[]; message?: string }>) {
    setBusy(true);
    setMessage(null);
    setError(null);
    const result = await fn();
    setBusy(false);
    if (result.ok) setMessage(result.message ?? "Done");
    else setError(result.errors?.join(" ") ?? "Something went wrong.");
  }

  const refundedQty = (lineId: string) => {
    let n = 0;
    for (const tx of order.transactions) {
      if (tx.status !== "refunded") continue;
      const lines = (tx.rawPayload as { lines?: Array<{ orderLineId: string; quantity: number }> } | null)?.lines;
      for (const l of lines ?? []) if (l.orderLineId === lineId) n += l.quantity;
    }
    return n;
  };

  return (
    <div className="space-y-6 mt-6">
      {canEdit && allowed.length > 0 && (
        <section className="bg-white border border-[#E5E5E5] rounded-lg p-5">
          <h2 className="font-bold">Change status</h2>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">From {order.status}, allowed: {allowed.join(", ")}.</p>
          <div className="flex flex-wrap gap-2 mt-3">
            <select value={toStatus} onChange={(e) => setToStatus(e.target.value)} className="border border-[#E5E5E5] rounded px-2 py-1.5 bg-white text-sm">
              {allowed.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <input value={statusNote} onChange={(e) => setStatusNote(e.target.value)} placeholder="Note (optional)" className="border border-[#E5E5E5] rounded px-2 py-1.5 text-sm flex-1 min-w-[200px]" />
            <button type="button" className="btn btn--secondary" disabled={busy || !toStatus} onClick={() => void run(() => setOrderStatusAction(order.id, toStatus, statusNote))}>
              Move to {toStatus || "…"}
            </button>
          </div>
        </section>
      )}

      {canEdit && ["paid", "preparing", "shipped"].includes(order.status) && (
        <section className="bg-white border border-[#E5E5E5] rounded-lg p-5">
          <h2 className="font-bold">Create shipment</h2>
          <div className="flex flex-wrap gap-2 mt-3">
            <input value={carrier} onChange={(e) => setCarrier(e.target.value)} placeholder="Carrier (e.g. Pathao)" className="border border-[#E5E5E5] rounded px-2 py-1.5 text-sm" />
            <input value={tracking} onChange={(e) => setTracking(e.target.value)} placeholder="Tracking number" className="border border-[#E5E5E5] rounded px-2 py-1.5 text-sm" />
            <button
              type="button"
              className="btn btn--secondary"
              disabled={busy || !carrier.trim() || !tracking.trim()}
              onClick={() => void run(() => createShipmentAction(order.id, { carrier, trackingNumber: tracking, lineIds: shipLineIds.length ? shipLineIds : undefined }))}
            >
              Ship order
            </button>
          </div>
          <p className="text-sm text-[var(--color-text-muted)] mt-2">
            Leave all lines unchecked to ship the whole order; tick lines to ship only part of it (partial fulfilment).
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {order.lines.map((line) => (
              <li key={line.id}>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={shipLineIds.includes(line.id)} onChange={(e) => setShipLineIds((ids) => (e.target.checked ? [...ids, line.id] : ids.filter((x) => x !== line.id)))} />
                  {line.productTitle} — {line.sku} × {line.quantity}
                </label>
              </li>
            ))}
          </ul>
          {order.shipments.filter((s) => s.status === "shipped").map((s) => (
            <p key={s.id} className="mt-2 text-sm">
              Shipped via {s.carrier} — {s.trackingNumber}{" "}
              <button type="button" className="underline" disabled={busy} onClick={() => void run(() => markDeliveredAction(order.id, s.id))}>
                Mark delivered
              </button>
            </p>
          ))}
        </section>
      )}

      {canRefund && (order.paymentStatus === "paid" || order.paymentStatus === "partially_refunded") && (
        <section className="bg-white border border-[#E5E5E5] rounded-lg p-5">
          <h2 className="font-bold">Refund</h2>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">
            Refund per line (restocks only the not-yet-refunded units — a second refund never double-restocks), or enter an amount for an amount-only refund (never restocks).
          </p>
          <ul className="mt-3 space-y-2 text-sm">
            {order.lines.map((line) => {
              const remaining = line.quantity - refundedQty(line.id);
              return (
                <li key={line.id} className="flex items-center gap-3">
                  <span className="flex-1">{line.productTitle} — {line.sku} ({remaining} of {line.quantity} refundable)</span>
                  <input
                    type="number"
                    min={0}
                    max={remaining}
                    value={refundLines[line.id] ?? ""}
                    placeholder="0"
                    onChange={(e) => {
                      const v = Math.max(0, Math.min(remaining, Number(e.target.value) || 0));
                      setRefundLines((r) => ({ ...r, [line.id]: v }));
                    }}
                    className="w-20 border border-[#E5E5E5] rounded px-2 py-1"
                  />
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap gap-2 mt-3 items-center text-sm">
            <label className="flex items-center gap-2">
              Amount-only refund (paisa)
              <input type="number" min={1} value={refundAmount} onChange={(e) => setRefundAmount(e.target.value)} className="w-32 border border-[#E5E5E5] rounded px-2 py-1" />
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={refundRestock} onChange={(e) => setRefundRestock(e.target.checked)} />
              Restock refunded items
            </label>
            <button
              type="button"
              className="btn btn--secondary"
              disabled={busy}
              onClick={() => {
                const lines = Object.entries(refundLines)
                  .filter(([, q]) => q > 0)
                  .map(([orderLineId, quantity]) => ({ orderLineId, quantity }));
                const amount = refundAmount ? Number(refundAmount) : undefined;
                if (lines.length === 0 && amount == null) {
                  if (!window.confirm(`Refund the full remaining balance of order ${order.orderNumber}?`)) return;
                } else if (!window.confirm(`Refund order ${order.orderNumber}?`)) {
                  return;
                }
                void run(() => refundOrderAction(order.id, { lines: lines.length ? lines : undefined, amountPaisa: amount, restock: refundRestock }));
              }}
            >
              Refund
            </button>
          </div>
          <p className="text-xs text-[var(--color-text-muted)] mt-2">No lines and no amount refunds the full remaining balance.</p>
        </section>
      )}

      {canEdit && order.status === "delivered" && (
        <section className="bg-white border border-[#E5E5E5] rounded-lg p-5">
          <h2 className="font-bold">Request a return</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {order.lines.map((line) => (
              <li key={line.id} className="flex items-center gap-3">
                <span className="flex-1">{line.productTitle} — {line.sku} × {line.quantity}</span>
                <input
                  type="number"
                  min={0}
                  max={line.quantity}
                  value={returnLines[line.id] ?? ""}
                  placeholder="0"
                  onChange={(e) => {
                    const v = Math.max(0, Math.min(line.quantity, Number(e.target.value) || 0));
                    setReturnLines((r) => ({ ...r, [line.id]: v }));
                  }}
                  className="w-20 border border-[#E5E5E5] rounded px-2 py-1"
                />
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2 mt-3">
            <input value={returnReason} onChange={(e) => setReturnReason(e.target.value)} placeholder="Return reason" className="border border-[#E5E5E5] rounded px-2 py-1.5 text-sm flex-1 min-w-[200px]" />
            <button
              type="button"
              className="btn btn--secondary"
              disabled={busy}
              onClick={() => {
                const lines = Object.entries(returnLines)
                  .filter(([, q]) => q > 0)
                  .map(([orderLineId, quantity]) => ({ orderLineId, quantity }));
                void run(() => requestReturnAction(order.id, { lines, reason: returnReason }));
              }}
            >
              Request return
            </button>
          </div>
        </section>
      )}

      {canEdit &&
        order.returns
          .filter((r) => r.status === "requested")
          .map((ret) => (
            <section key={ret.id} className="bg-white border border-[#E5E5E5] rounded-lg p-5">
              <h2 className="font-bold">Receive return — {ret.reason}</h2>
              <p className="text-sm text-[var(--color-text-muted)] mt-1">
                Lines: {(ret.lines as Array<{ orderLineId: string; quantity: number }>).map((l) => {
                  const line = order.lines.find((x) => x.id === l.orderLineId);
                  return `${line?.sku ?? l.orderLineId} × ${l.quantity}`;
                }).join(", ")}
              </p>
              <div className="flex flex-wrap gap-2 mt-3 items-center text-sm">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={receiveRestock} onChange={(e) => setReceiveRestock(e.target.checked)} />
                  Restock on receipt
                </label>
                <label className="flex items-center gap-2">
                  Refund (paisa, to original method)
                  <input type="number" min={0} value={receiveRefund} onChange={(e) => setReceiveRefund(e.target.value)} className="w-32 border border-[#E5E5E5] rounded px-2 py-1" />
                </label>
                <label className="flex items-center gap-2">
                  Store credit (paisa, note only)
                  <input type="number" min={0} value={receiveCredit} onChange={(e) => setReceiveCredit(e.target.value)} className="w-32 border border-[#E5E5E5] rounded px-2 py-1" />
                </label>
                <button
                  type="button"
                  className="btn btn--secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      receiveReturnAction(order.id, ret.id, {
                        restock: receiveRestock,
                        refundPaisa: receiveRefund ? Number(receiveRefund) : undefined,
                        storeCreditPaisa: receiveCredit ? Number(receiveCredit) : undefined,
                      })
                    )
                  }
                >
                  Receive return
                </button>
              </div>
              <p className="text-xs text-[var(--color-text-muted)] mt-2">Refunds always go to the original payment method. Store credit is recorded as a note — there is no credit ledger to spend from yet (Phase 8).</p>
            </section>
          ))}

      {canEdit && (
        <section className="bg-white border border-[#E5E5E5] rounded-lg p-5">
          <h2 className="font-bold">Notes &amp; tags</h2>
          <div className="mt-3 space-y-2">
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={2} placeholder="Internal order note" className="w-full border border-[#E5E5E5] rounded px-2 py-1.5 text-sm" />
            <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Tags, comma-separated" className="w-full border border-[#E5E5E5] rounded px-2 py-1.5 text-sm" />
            <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => void run(() => updateOrderNotesAction(order.id, { notes, tags: tags.split(",") }))}>
              Save notes &amp; tags
            </button>
          </div>
        </section>
      )}

      {canCancel && !["cancelled", "refunded", "returned", "shipped", "delivered"].includes(order.status) && (
        <section className="bg-white border border-[#E5E5E5] rounded-lg p-5">
          <h2 className="font-bold">Cancel order</h2>
          <div className="flex flex-wrap gap-2 mt-3 items-center text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={cancelRestock} onChange={(e) => setCancelRestock(e.target.checked)} />
              Restock items
            </label>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(`Cancel order ${order.orderNumber}? This cannot be undone.`)) return;
                void run(() => cancelOrderAction(order.id, cancelRestock));
              }}
            >
              Cancel order
            </button>
          </div>
        </section>
      )}

      <Result message={message} error={error} />
      <p className="text-sm text-[var(--color-text-muted)]">
        Every action above is validated by the orders service and written to the audit log with who did it and when.
      </p>
      <p className="text-sm">Download: <a className="underline" href={`/api/orders/${order.id}/invoice`}>Invoice (PDF)</a>{" · "}<a className="underline" href={`/api/orders/${order.id}/packing-slip`}>Packing slip (PDF)</a>
        {order.shipments.map((s) => (
          <span key={s.id}>{" · "}<a className="underline" href={`/api/orders/${order.id}/shipping-label/${s.id}`}>Label {s.trackingNumber} (PDF)</a></span>
        ))}
      </p>
    </div>
  );
}
