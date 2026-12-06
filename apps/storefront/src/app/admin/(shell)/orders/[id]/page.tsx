import Link from "next/link";
import { formatBDT } from "@ecommerce/core/money";
import { hasPermission } from "@ecommerce/core/rbac";
import { getOrder } from "@ecommerce/db/orders";
import { formatDhakaDateTime } from "@/lib/format-dhaka";
import { auth } from "@/lib/auth";
import { actor } from "@/lib/admin-actions";
import OrderActions from "./OrderActions";

/** Admin order detail (spec §10): lines, addresses, totals, payments, timeline, shipments, returns. */
export default async function AdminOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const gate = await actor("orders.view");
  if ("error" in gate) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Order</h1>
        <p role="alert" className="mt-4 text-[#D30005]">{gate.error.errors?.join(" ") ?? "You do not have permission to view orders."}</p>
      </div>
    );
  }
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "orders.edit");
  const canRefund = hasPermission(role, "orders.refund");
  const canCancel = hasPermission(role, "orders.cancel");

  const order = await getOrder(id);
  if (!order) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Order not found</h1>
        <Link href="/admin/orders" className="btn btn--secondary mt-4">Back to orders</Link>
      </div>
    );
  }
  const shipping = (order.shippingAddress ?? {}) as Record<string, unknown>;
  const billing = (order.billingAddress ?? {}) as Record<string, unknown>;
  const addressLines = (a: Record<string, unknown>) =>
    [a.fullName, a.addressLine1, a.upazila, [a.district, a.division, a.postalCode].filter(Boolean).join(", "), a.phone]
      .filter(Boolean)
      .map(String);

  return (
    <div>
      <Link href="/admin/orders" className="text-sm underline">← All orders</Link>
      <div className="flex flex-wrap items-center justify-between gap-3 mt-2">
        <h1 className="text-2xl font-extrabold">{order.orderNumber}</h1>
        <span className="text-sm text-[var(--color-text-muted)]">Placed {order.createdAtDhaka} · Channel: {order.channel}</span>
      </div>
      <dl className="mt-4 grid sm:grid-cols-4 gap-3 text-sm">
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-4"><dt className="text-[var(--color-text-muted)]">Status</dt><dd className="font-bold mt-1">{order.status}</dd></div>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-4"><dt className="text-[var(--color-text-muted)]">Payment</dt><dd className="font-bold mt-1">{order.paymentStatus}</dd><dd className="text-[var(--color-text-muted)]">{order.paymentMethod ?? "—"}</dd></div>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-4"><dt className="text-[var(--color-text-muted)]">Fulfilment</dt><dd className="font-bold mt-1">{order.fulfilmentStatus}</dd></div>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-4"><dt className="text-[var(--color-text-muted)]">Total</dt><dd className="font-bold mt-1">{formatBDT(order.totalPaisa)}</dd></div>
      </dl>

      <div className="grid lg:grid-cols-2 gap-6 mt-6">
        <section className="bg-white border border-[#E5E5E5] rounded-lg p-5">
          <h2 className="font-bold">Items</h2>
          <ul className="mt-3 space-y-3 text-sm">
            {order.lines.map((line) => (
              <li key={line.id} className="border-b border-[#E5E5E5] pb-3 last:border-0">
                <p className="font-semibold">{line.productTitle}</p>
                <p className="text-[var(--color-text-muted)]">
                  SKU {line.sku}
                  {[line.size, line.colour].filter(Boolean).join(" · ")}
                  {line.sizeChartVersion != null && ` · Size chart v${line.sizeChartVersion}`}
                </p>
                <p>{line.quantity} × {formatBDT(line.unitPricePaisa)} = <span className="font-semibold">{formatBDT(line.unitPricePaisa * line.quantity)}</span></p>
              </li>
            ))}
          </ul>
          <dl className="mt-4 space-y-1 border-t border-[#E5E5E5] pt-3">
            <div className="flex justify-between"><dt>Subtotal</dt><dd>{formatBDT(order.subtotalPaisa)}</dd></div>
            {order.discountPaisa > 0 && <div className="flex justify-between"><dt>Discount{order.discountCode ? ` (${order.discountCode})` : ""}</dt><dd>−{formatBDT(order.discountPaisa)}</dd></div>}
            <div className="flex justify-between"><dt>Shipping</dt><dd>{formatBDT(order.shippingPaisa)}</dd></div>
            <div className="flex justify-between"><dt>Tax</dt><dd>{formatBDT(order.taxPaisa)}</dd></div>
            {order.codFeePaisa > 0 && <div className="flex justify-between"><dt>COD fee</dt><dd>{formatBDT(order.codFeePaisa)}</dd></div>}
            <div className="flex justify-between border-t border-[#E5E5E5] pt-2"><dt className="font-bold">Total</dt><dd className="font-bold">{formatBDT(order.totalPaisa)}</dd></div>
          </dl>
          {order.notes && <p className="mt-3 text-sm"><span className="font-semibold">Order note: </span>{order.notes}</p>}
          {order.tags.length > 0 && <p className="mt-1 text-sm"><span className="font-semibold">Tags: </span>{order.tags.join(", ")}</p>}
          {order.customer && (
            <p className="mt-3 text-sm">
              Customer: {order.customer.email}
              {[order.customer.firstName, order.customer.lastName].filter(Boolean).join(" ") || ""}
              {order.customer.phone ? ` · ${order.customer.phone}` : ""}
            </p>
          )}
        </section>

        <div className="space-y-6">
          <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 text-sm">
            <h2 className="font-bold">Addresses</h2>
            <div className="grid sm:grid-cols-2 gap-4 mt-3">
              <div>
                <p className="font-semibold">Shipping</p>
                {addressLines(shipping).map((l, i) => <p key={i}>{l}</p>)}
              </div>
              <div>
                <p className="font-semibold">Billing</p>
                {addressLines(billing).map((l, i) => <p key={i}>{l}</p>)}
              </div>
            </div>
            {order.reservationExpiresAt && order.status === "pending_payment" && (
              <p className="mt-3">Reservation expires {formatDhakaDateTime(order.reservationExpiresAt)} (Dhaka).</p>
            )}
          </section>

          <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 text-sm">
            <h2 className="font-bold">Payment transactions</h2>
            {order.transactions.length === 0 ? (
              <p className="mt-2 text-[var(--color-text-muted)]">No transactions yet.</p>
            ) : (
              <ul className="mt-2 space-y-1">
                {order.transactions.map((tx) => (
                  <li key={tx.id} className="flex justify-between gap-4 border-b border-[#E5E5E5] pb-1">
                    <span>{tx.gateway}{tx.gatewayReference ? ` — ${tx.gatewayReference}` : ""}</span>
                    <span>{tx.status} · {formatBDT(tx.amountPaisa)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 text-sm">
            <h2 className="font-bold">Shipments</h2>
            {order.shipments.length === 0 ? (
              <p className="mt-2 text-[var(--color-text-muted)]">Nothing shipped yet.</p>
            ) : (
              <ul className="mt-2 space-y-1">
                {order.shipments.map((s) => (
                  <li key={s.id} className="border-b border-[#E5E5E5] pb-1">
                    {s.carrier} — {s.trackingNumber} · {s.status}
                    {s.shippedAt ? ` · shipped ${formatDhakaDateTime(s.shippedAt)}` : ""}
                    {s.deliveredAt ? ` · delivered ${formatDhakaDateTime(s.deliveredAt)}` : ""}
                  </li>
                ))}
              </ul>
            )}
            {order.returns.length > 0 && (
              <>
                <h2 className="font-bold mt-4">Returns</h2>
                <ul className="mt-2 space-y-1">
                  {order.returns.map((r) => (
                    <li key={r.id} className="border-b border-[#E5E5E5] pb-1">
                      {r.status} — {r.reason}
                      {r.refundPaisa ? ` · Refunded ${formatBDT(r.refundPaisa)}` : ""}
                      {r.storeCreditPaisa > 0 ? ` · Store credit ${formatBDT(r.storeCreditPaisa)} (note only)` : ""}
                      {r.restocked ? " · Restocked" : ""}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 text-sm">
            <h2 className="font-bold">Status history</h2>
            <ul className="mt-2 space-y-1">
              {order.statusHistory.map((h) => (
                <li key={h.id} className="border-b border-[#E5E5E5] pb-1">
                  {h.createdAtDhaka} — {h.fromStatus ?? "—"} → {h.toStatus}
                  {h.note ? ` · ${h.note}` : ""}
                  {h.actorRole ? ` · ${h.actorRole}` : ""}
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>

      <OrderActions order={order} canEdit={canEdit} canRefund={canRefund} canCancel={canCancel} />
    </div>
  );
}
