import Link from "next/link";
import { formatBDT } from "@ecommerce/core/money";
import { t } from "@/lib/i18n";
import { getCustomerOrders } from "@/lib/customers";
import { formatDhakaDate, requireAccount } from "@/lib/account-guard";
import { auth } from "@/lib/auth";
import { getLocale } from "@/lib/theme";
import { StaffAccountNote } from "../AccountNav";

/** Customer order history, newest first — plus a guest order lookup (order number + email). */
export default async function OrdersPage() {
  const session = await auth();
  const locale = await getLocale();
  if (!session?.user?.email) {
    return (
      <div>
        <h1 className="text-3xl font-extrabold uppercase">Your orders</h1>
        <p className="mt-2 text-[var(--color-text-muted)]">
          Sign in to see your order history, or look up a guest order with its order number and the email you ordered with.
        </p>
        <div className="mt-6 flex gap-3">
          <Link href="/account/signin" className="btn">Sign in</Link>
        </div>
        <GuestLookup />
      </div>
    );
  }
  const account = await requireAccount();
  if (account.accountType === "staff") {
    return <StaffAccountNote locale={account.locale} />;
  }
  const orders = await getCustomerOrders(account.id);
  return (
    <div>
      <h1 className="text-3xl font-extrabold uppercase">
        {t(account.locale, "account.order_history")}
      </h1>
      {orders.length === 0 ? (
        <div className="text-center py-16">
          <p className="text-lg">{t(account.locale, "account.no_orders")}</p>
          <Link href="/collections/new" className="btn mt-4">
            {t(account.locale, "account.no_orders_cta")}
          </Link>
        </div>
      ) : (
        <ul className="mt-6 space-y-3 max-w-3xl">
          {orders.map((order) => (
            <li key={order.id} className="border border-[#E5E5E5] rounded">
              <Link href={`/account/orders/${order.id}`} className="block px-4 py-3 hover:bg-[#F5F5F5]">
                <span className="flex flex-wrap justify-between gap-2">
                  <span className="font-bold">
                    {t(account.locale, "account.order_number", { number: order.orderNumber })}
                  </span>
                  <span className="font-bold">{formatBDT(order.totalPaisa)}</span>
                </span>
                <span className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--color-text-muted)]">
                  <span>{t(account.locale, "account.order_date", { date: formatDhakaDate(order.createdAt, account.locale) })}</span>
                  <span>
                    {t(account.locale, "account.order_status")}: {order.status}
                  </span>
                  <span>Payment: {order.paymentStatus}</span>
                  <span>Fulfilment: {order.fulfilmentStatus}</span>
                  {order.shipments.length > 0 && (
                    <span>Tracking: {order.shipments.map((s) => s.trackingNumber).join(", ")}</span>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <GuestLookup />
    </div>
  );
}

/** Guest lookup (spec §3.7): order number + the email it was placed with. */
function GuestLookup() {
  return (
    <form action="/account/orders/guest" method="get" className="mt-10 border border-[#E5E5E5] rounded p-5 max-w-3xl">
      <h2 className="font-bold">Look up a guest order</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">
        Ordered without an account? Enter the order number and the email you ordered with.
      </p>
      <div className="grid sm:grid-cols-2 gap-4 mt-4">
        <label className="block text-sm">
          Order number
          <input required name="number" placeholder="ORD-10001" className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
        </label>
        <label className="block text-sm">
          Email address
          <input required type="email" name="email" className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
        </label>
      </div>
      <button type="submit" className="btn btn--secondary mt-4">Look up order</button>
    </form>
  );
}
