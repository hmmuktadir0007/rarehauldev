import Link from "next/link";
import { formatBDT } from "@ecommerce/core/money";
import { t } from "@/lib/i18n";
import { getCustomerOrders } from "@/lib/customers";
import { formatDhakaDate, requireAccount } from "@/lib/account-guard";
import { StaffAccountNote } from "../AccountNav";

/** Customer order history, newest first. */
export default async function OrdersPage() {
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
                <span className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-[#757575]">
                  <span>{t(account.locale, "account.order_date", { date: formatDhakaDate(order.createdAt, account.locale) })}</span>
                  <span>
                    {t(account.locale, "account.order_status")}: {order.status}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
