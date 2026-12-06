import Link from "next/link";
import { notFound } from "next/navigation";
import { hasPermission } from "@ecommerce/core/rbac";
import { formatBDT } from "@ecommerce/core/money";
import { formatDhaka } from "@ecommerce/core/time";
import { getAdminCustomerDetail, listCustomerGroups } from "@ecommerce/db/customer-groups";
import { auth } from "@/lib/auth";
import { CustomerDetailActions } from "./CustomerDetailClient";

/** Admin customer detail (Phase 8): group, orders, store-credit ledger
 *  with running balance, data export / deletion. */
export default async function AdminCustomerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "customers.edit");
  const [detail, groups] = await Promise.all([getAdminCustomerDetail(id), listCustomerGroups()]);
  if (!detail) notFound();
  const name = detail.firstName || detail.lastName ? `${detail.firstName ?? ""} ${detail.lastName ?? ""}`.trim() : detail.email;
  return (
    <div>
      <Link href="/admin/customers" className="text-sm underline">← Customers</Link>
      <h1 className="text-2xl font-extrabold mt-2">{name}</h1>
      <p className="text-[var(--color-text-muted)] mt-1">{detail.email}{detail.phone ? ` · ${detail.phone}` : ""} · Customer since {formatDhaka(detail.createdAt)}</p>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <CustomerDetailActions
          customerId={detail.id}
          groupId={detail.groupId}
          groups={groups}
          canEdit={canEdit}
          exportUrl={`/api/admin/customers/${detail.id}/export`}
        />
      </div>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <h2 className="font-bold">Store credit — balance {formatBDT(detail.storeCreditBalancePaisa)}</h2>
        {detail.creditLedger.length === 0 ? (
          <p className="text-sm text-[var(--color-text-muted)] mt-3">No store-credit activity yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-[#E5E5E5] text-sm">
            {detail.creditLedger.map((entry) => (
              <li key={entry.id} className="py-3 flex justify-between gap-4 flex-wrap">
                <span>
                  <strong className="capitalize">{entry.kind}</strong> {formatBDT(entry.amountPaisa)}
                  {entry.orderNumber && (
                    <> · order <Link href={`/admin/orders/${entry.orderId}`} className="underline">{entry.orderNumber}</Link></>
                  )}
                  {entry.note && <> · {entry.note}</>}
                </span>
                <span className="text-[var(--color-text-muted)]">Balance {formatBDT(entry.balanceAfterPaisa)} · {formatDhaka(entry.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <h2 className="font-bold">Orders</h2>
        {detail.orders.length === 0 ? (
          <p className="text-sm text-[var(--color-text-muted)] mt-3">No orders yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-[#E5E5E5] text-sm">
            {detail.orders.map((o) => (
              <li key={o.id} className="py-3 flex justify-between gap-4">
                <Link href={`/admin/orders/${o.id}`} className="font-semibold hover:underline">{o.orderNumber}</Link>
                <span className="text-[var(--color-text-muted)]">{formatBDT(o.totalPaisa)} · {o.status} · {formatDhaka(o.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
