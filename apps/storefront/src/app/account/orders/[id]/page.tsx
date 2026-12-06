import Link from "next/link";
import { formatBDT } from "@ecommerce/core/money";
import { t } from "@/lib/i18n";
import { getCustomerOrder } from "@/lib/customers";
import { formatDhakaDate, requireAccount } from "@/lib/account-guard";
import { StaffAccountNote } from "../../AccountNav";
import ReturnRequestForm from "./ReturnRequestForm";

/** One order, only when it belongs to the signed-in customer. */
export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const account = await requireAccount();
  if (account.accountType === "staff") {
    return <StaffAccountNote locale={account.locale} />;
  }
  const order = await getCustomerOrder(account.id, id);
  if (!order) {
    return (
      <div>
        <h1 className="text-3xl font-extrabold uppercase">
          {t(account.locale, "account.order_detail")}
        </h1>
        <p role="alert" className="mt-4 text-[#D30005]">
          {t(account.locale, "account.no_order_found")}
        </p>
        <Link href="/account/orders" className="btn mt-4">
          {t(account.locale, "account.orders")}
        </Link>
      </div>
    );
  }

  const shipping = order.shippingAddress as Record<string, unknown> | null;
  const shippingParts =
    shipping && typeof shipping === "object"
      ? Object.entries(shipping)
          .filter(([k, v]) => k !== "id" && k !== "isDefault" && typeof v === "string" && v !== "")
          .map(([, v]) => v as string)
      : [];

  return (
    <div>
      <h1 className="text-3xl font-extrabold uppercase">
        {t(account.locale, "account.order_number", { number: order.orderNumber })}
      </h1>
      <p className="mt-2 text-[var(--color-text-muted)]">
        {t(account.locale, "account.order_date", {
          date: formatDhakaDate(order.createdAt, account.locale),
        })}
        {" · "}
        {t(account.locale, "account.order_status")}: {order.status}
      </p>
      <dl className="mt-4 grid sm:grid-cols-3 gap-3 max-w-3xl text-sm">
        <div className="border border-[#E5E5E5] rounded p-3">
          <dt className="text-[var(--color-text-muted)]">Payment status</dt>
          <dd className="font-semibold mt-1">{order.paymentStatus}</dd>
          <dd className="text-[var(--color-text-muted)]">{order.paymentMethod ?? "—"}</dd>
        </div>
        <div className="border border-[#E5E5E5] rounded p-3">
          <dt className="text-[var(--color-text-muted)]">Fulfilment</dt>
          <dd className="font-semibold mt-1">{order.fulfilmentStatus}</dd>
        </div>
        <div className="border border-[#E5E5E5] rounded p-3">
          <dt className="text-[var(--color-text-muted)]">Tracking</dt>
          <dd className="font-semibold mt-1">
            {order.shipments.length === 0
              ? "Not shipped yet"
              : order.shipments.map((s) => `${s.carrier} — ${s.trackingNumber}`).join("; ")}
          </dd>
        </div>
      </dl>

      <ul className="mt-6 space-y-3 max-w-3xl">
        {order.lines.map((line) => (
          <li key={line.id} className="border border-[#E5E5E5] rounded px-4 py-3">
            <p className="font-bold">{line.productTitle}</p>
            <p className="text-sm text-[var(--color-text-muted)]">
              {[line.size, line.colour].filter(Boolean).join(" · ") || line.sku}
              {" · "}SKU {line.sku}
              {line.sizeChartVersion != null && ` · Size chart v${line.sizeChartVersion}`}
            </p>
            <p className="mt-1 text-sm">
              {line.quantity} × {formatBDT(line.unitPricePaisa)} ={" "}
              <span className="font-semibold">{formatBDT(line.unitPricePaisa * line.quantity)}</span>
            </p>
          </li>
        ))}
      </ul>

      <dl className="mt-6 max-w-3xl space-y-1 border-t border-[#E5E5E5] pt-4">
        <div className="flex justify-between">
          <dt>Subtotal</dt>
          <dd>{formatBDT(order.subtotalPaisa)}</dd>
        </div>
        {order.discountPaisa > 0 && (
          <div className="flex justify-between">
            <dt>Discount</dt>
            <dd>−{formatBDT(order.discountPaisa)}</dd>
          </div>
        )}
        <div className="flex justify-between">
          <dt>Delivery</dt>
          <dd>{order.shippingPaisa === 0 ? "Free" : formatBDT(order.shippingPaisa)}</dd>
        </div>
        {order.taxPaisa > 0 && (
          <div className="flex justify-between">
            <dt>Tax</dt>
            <dd>{formatBDT(order.taxPaisa)}</dd>
          </div>
        )}
        {order.codFeePaisa > 0 && (
          <div className="flex justify-between">
            <dt>Cash on delivery fee</dt>
            <dd>{formatBDT(order.codFeePaisa)}</dd>
          </div>
        )}
        <div className="flex justify-between border-t border-[#E5E5E5] pt-2 text-base">
          <dt className="font-bold">{t(account.locale, "account.order_total")}</dt>
          <dd className="font-bold">{formatBDT(order.totalPaisa)}</dd>
        </div>
      </dl>

      {order.transactions.length > 0 && (
        <div className="mt-6 max-w-3xl">
          <h2 className="font-bold">Payments</h2>
          <ul className="mt-2 space-y-1 text-sm">
            {order.transactions.map((tx) => (
              <li key={tx.id} className="flex justify-between gap-4 border-b border-[#E5E5E5] pb-1">
                <span>{tx.gateway}{tx.gatewayReference ? ` — ${tx.gatewayReference}` : ""}</span>
                <span>{tx.status} · {formatBDT(tx.amountPaisa)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {order.returns.length > 0 && (
        <div className="mt-6 max-w-3xl">
          <h2 className="font-bold">Returns</h2>
          <ul className="mt-2 space-y-1 text-sm">
            {order.returns.map((r) => (
              <li key={r.id} className="border-b border-[#E5E5E5] pb-1">
                {r.status} — {r.reason}
                {r.refundPaisa ? ` · Refunded ${formatBDT(r.refundPaisa)}` : ""}
                {r.storeCreditPaisa > 0 ? ` · Store credit ${formatBDT(r.storeCreditPaisa)} recorded (no credit ledger yet)` : ""}
                {r.restocked ? " · Restocked" : ""}
              </li>
            ))}
          </ul>
        </div>
      )}

      {shippingParts.length > 0 && (
        <address className="mt-6 not-italic border border-[#E5E5E5] rounded p-4 max-w-3xl">
          {shippingParts.map((part, i) => (
            <span key={i} className="block">
              {part}
            </span>
          ))}
        </address>
      )}

      <div className="mt-6 flex flex-wrap gap-3 max-w-3xl">
        <a href={`/api/orders/${order.id}/invoice`} className="btn btn--secondary">Download invoice (PDF)</a>
        <a href={`/api/orders/${order.id}/packing-slip`} className="btn btn--secondary">Packing slip (PDF)</a>
      </div>

      {order.status === "delivered" && (
        <ReturnRequestForm
          orderId={order.id}
          lines={order.lines.map((l) => ({
            id: l.id,
            productTitle: l.productTitle,
            sku: l.sku,
            size: l.size,
            colour: l.colour,
            quantity: l.quantity,
          }))}
        />
      )}

      <Link href="/account/orders" className="btn btn--secondary mt-8">
        {t(account.locale, "account.orders")}
      </Link>
    </div>
  );
}
