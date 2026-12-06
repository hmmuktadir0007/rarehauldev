import Link from "next/link";
import { notFound } from "next/navigation";
import { formatBDT } from "@ecommerce/core/money";
import { formatDhaka } from "@ecommerce/core/time";
import { getDiscount, listDiscountUsage } from "@ecommerce/db/discounts";

/** Usage view for one discount (spec §11): every order that used it. */
export default async function DiscountUsagePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [discount, usage] = await Promise.all([getDiscount(id), listDiscountUsage(id)]);
  if (!discount) notFound();
  return (
    <div>
      <Link href="/admin/discounts" className="underline text-sm">← Discounts</Link>
      <h1 className="text-2xl font-extrabold mt-2">Usage — {discount.code ?? discount.name}</h1>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">
        {usage.length} use{usage.length === 1 ? "" : "s"}
        {discount.usageLimitTotal != null ? ` of ${discount.usageLimitTotal} allowed` : " (no total limit)"}
        {" · "}
        {formatBDT(usage.reduce((n, u) => n + u.amountPaisa, 0))} discounted in total.
      </p>
      {usage.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-8 mt-6 text-center">
          <p className="font-bold">No usage yet</p>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">No order has used this discount. Usage appears here the moment an order is placed with it.</p>
        </div>
      ) : (
        <div className="bg-white border border-[#E5E5E5] rounded-lg overflow-x-auto mt-6">
          <table className="w-full text-sm min-w-[640px]">
            <thead>
              <tr className="text-left border-b border-[#E5E5E5] text-[var(--color-text-muted)]">
                <th className="px-4 py-3 font-semibold">Order</th>
                <th className="px-4 py-3 font-semibold">Customer</th>
                <th className="px-4 py-3 font-semibold">Discount</th>
                <th className="px-4 py-3 font-semibold">Used (Dhaka)</th>
              </tr>
            </thead>
            <tbody>
              {usage.map((u) => (
                <tr key={u.id} className="border-b border-[#F5F5F5] last:border-0">
                  <td className="px-4 py-3">
                    {u.orderNumber ? (
                      <Link href={`/admin/orders/${u.orderId}`} className="font-bold hover:underline">{u.orderNumber}</Link>
                    ) : (
                      <span className="text-[var(--color-text-muted)]">Order removed</span>
                    )}
                  </td>
                  <td className="px-4 py-3">{u.customerEmail ?? "—"}</td>
                  <td className="px-4 py-3 font-semibold">−{formatBDT(u.amountPaisa)}</td>
                  <td className="px-4 py-3">{formatDhaka(u.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
