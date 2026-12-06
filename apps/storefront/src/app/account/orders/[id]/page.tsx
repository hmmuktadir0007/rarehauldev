import Link from "next/link";
import { formatBDT } from "@ecommerce/core/money";
import { t } from "@/lib/i18n";
import { getCustomerOrder } from "@/lib/customers";
import { formatDhakaDate, requireAccount } from "@/lib/account-guard";
import { StaffAccountNote } from "../../AccountNav";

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
      <p className="mt-2 text-[#757575]">
        {t(account.locale, "account.order_date", {
          date: formatDhakaDate(order.createdAt, account.locale),
        })}
        {" · "}
        {t(account.locale, "account.order_status")}: {order.status}
      </p>

      <ul className="mt-6 space-y-3 max-w-3xl">
        {order.lines.map((line) => (
          <li key={line.id} className="border border-[#E5E5E5] rounded px-4 py-3">
            <p className="font-bold">{line.productTitle}</p>
            <p className="text-sm text-[#757575]">
              {[line.size, line.colour].filter(Boolean).join(" · ") || line.sku}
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
        <div className="flex justify-between border-t border-[#E5E5E5] pt-2 text-base">
          <dt className="font-bold">{t(account.locale, "account.order_total")}</dt>
          <dd className="font-bold">{formatBDT(order.totalPaisa)}</dd>
        </div>
      </dl>

      {shippingParts.length > 0 && (
        <address className="mt-6 not-italic border border-[#E5E5E5] rounded p-4 max-w-3xl">
          {shippingParts.map((part, i) => (
            <span key={i} className="block">
              {part}
            </span>
          ))}
        </address>
      )}

      <Link href="/account/orders" className="btn btn--secondary mt-8">
        {t(account.locale, "account.orders")}
      </Link>
    </div>
  );
}
