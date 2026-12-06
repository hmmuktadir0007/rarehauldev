import Link from "next/link";
import { formatBDT } from "@ecommerce/core/money";
import { getGuestOrder } from "@/lib/checkout-server";
import { formatDhakaDate } from "@/lib/account-guard";
import { getLocale } from "@/lib/theme";

/**
 * Guest order lookup (spec §3.7) — read-only. The order is shown only
 * when the order number AND the email it was placed with both match.
 */
export default async function GuestOrderPage({
  searchParams,
}: {
  searchParams: Promise<{ number?: string; email?: string }>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const number = (params.number ?? "").trim();
  const email = (params.email ?? "").trim();
  const order = number && email ? await getGuestOrder(number, email) : null;

  return (
    <div>
      <h1 className="text-3xl font-extrabold uppercase">Guest order lookup</h1>
      <form action="/account/orders/guest" method="get" className="mt-6 border border-[#E5E5E5] rounded p-5 max-w-3xl">
        <div className="grid sm:grid-cols-2 gap-4">
          <label className="block text-sm">
            Order number
            <input required name="number" defaultValue={number} placeholder="ORD-10001" className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
          </label>
          <label className="block text-sm">
            Email address
            <input required type="email" name="email" defaultValue={email} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
          </label>
        </div>
        <button type="submit" className="btn btn--secondary mt-4">Look up order</button>
      </form>

      {number && email && !order && (
        <p role="alert" className="mt-6 text-[#D30005]">
          No order matches that number and email. Check both and try again.
        </p>
      )}

      {order && (
        <div className="mt-6 max-w-3xl">
          <h2 className="text-xl font-bold">Order {order.orderNumber}</h2>
          <p className="mt-1 text-[var(--color-text-muted)]">
            {formatDhakaDate(order.createdAt, locale)} · Status: {order.status} · Payment: {order.paymentStatus} ({order.paymentMethod ?? "—"}) · Fulfilment: {order.fulfilmentStatus}
          </p>
          {order.shipments.length > 0 && (
            <p className="mt-1 text-sm">
              Tracking: {order.shipments.map((s) => `${s.carrier} — ${s.trackingNumber}`).join("; ")}
            </p>
          )}
          <ul className="mt-4 space-y-3">
            {order.lines.map((line) => (
              <li key={line.id} className="border border-[#E5E5E5] rounded px-4 py-3">
                <p className="font-bold">{line.productTitle}</p>
                <p className="text-sm text-[var(--color-text-muted)]">
                  {[line.size, line.colour].filter(Boolean).join(" · ") || line.sku}
                </p>
                <p className="mt-1 text-sm">
                  {line.quantity} × {formatBDT(line.unitPricePaisa)} ={" "}
                  <span className="font-semibold">{formatBDT(line.unitPricePaisa * line.quantity)}</span>
                </p>
              </li>
            ))}
          </ul>
          <dl className="mt-4 space-y-1 border-t border-[#E5E5E5] pt-4">
            <div className="flex justify-between"><dt>Subtotal</dt><dd>{formatBDT(order.subtotalPaisa)}</dd></div>
            <div className="flex justify-between"><dt>Delivery</dt><dd>{order.shippingPaisa === 0 ? "Free" : formatBDT(order.shippingPaisa)}</dd></div>
            {order.taxPaisa > 0 && <div className="flex justify-between"><dt>Tax</dt><dd>{formatBDT(order.taxPaisa)}</dd></div>}
            {order.codFeePaisa > 0 && <div className="flex justify-between"><dt>Cash on delivery fee</dt><dd>{formatBDT(order.codFeePaisa)}</dd></div>}
            <div className="flex justify-between border-t border-[#E5E5E5] pt-2 text-base">
              <dt className="font-bold">Total</dt><dd className="font-bold">{formatBDT(order.totalPaisa)}</dd></div>
          </dl>
          <p className="mt-4 text-sm text-[var(--color-text-muted)]">
            Sign in to download the invoice or request a return for this order.
          </p>
        </div>
      )}

      <Link href="/account/orders" className="btn btn--secondary mt-8">Back to your orders</Link>
    </div>
  );
}
