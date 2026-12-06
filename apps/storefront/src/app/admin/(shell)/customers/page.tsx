import Link from "next/link";
import { formatBDT } from "@ecommerce/core/money";
import { listAdminCustomers, listCustomerGroups } from "@ecommerce/db/customer-groups";
import { actor } from "@/lib/admin-actions";
import { CustomerGroupsManager } from "./CustomerGroupsClient";

/** Admin customers (Phase 8): real customers from Postgres, with group
 *  filter, search, order counts and lifetime spend. */
export default async function AdminCustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ search?: string; group?: string; page?: string }>;
}) {
  const { search = "", group = "", page = "1" } = await searchParams;
  const gate = await actor("customers.view");
  if ("error" in gate) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Customers</h1>
        <p role="alert" className="mt-4 text-[#D30005]">{gate.error.errors?.join(" ") ?? "You do not have permission to view customers."}</p>
      </div>
    );
  }
  const [{ items, total, pages }, groups] = await Promise.all([
    listAdminCustomers({ search: search || undefined, groupId: group || undefined, page: Number(page) || 1 }),
    listCustomerGroups(),
  ]);
  const qs = (patch: Record<string, string>) => {
    const q = new URLSearchParams({ search, group, page });
    for (const [k, v] of Object.entries(patch)) {
      if (v) q.set(k, v);
      else q.delete(k);
    }
    return `/admin/customers?${q.toString()}`;
  };
  return (
    <div>
      <h1 className="text-2xl font-extrabold">Customers</h1>
      <p className="text-[var(--color-text-muted)] mt-1">{total} customer{total === 1 ? "" : "s"}. Groups are used by discount conditions.</p>

      <form method="get" className="flex gap-3 mt-4 flex-wrap">
        <label htmlFor="cust-search" className="sr-only">Search customers</label>
        <input id="cust-search" name="search" defaultValue={search} placeholder="Search name, email or phone" className="border border-[#E5E5E5] rounded-full px-4 py-2 bg-white flex-1 min-w-52" />
        <label htmlFor="cust-group" className="sr-only">Filter by group</label>
        <select id="cust-group" name="group" defaultValue={group} className="border border-[#E5E5E5] rounded-full px-4 py-2 bg-white">
          <option value="">All groups</option>
          {groups.filter((g) => g.isActive).map((g) => (
            <option key={g.id} value={g.id}>{g.name}</option>
          ))}
        </select>
        <button type="submit" className="btn btn--secondary !py-2">Filter</button>
        {(search || group) && <Link href="/admin/customers" className="btn btn--secondary !py-2">Clear</Link>}
      </form>

      {items.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center">
          <p className="font-semibold text-lg">No customers found</p>
          <p className="text-[var(--color-text-muted)] mt-1">Customers appear here after their first checkout or account sign-up.</p>
        </div>
      ) : (
        <div className="bg-white border border-[#E5E5E5] rounded-lg mt-6 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left border-b border-[#E5E5E5]">
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Group</th>
                <th className="px-4 py-3">Orders</th>
                <th className="px-4 py-3">Total spent</th>
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.id} className="border-b border-[#E5E5E5] last:border-0">
                  <td className="px-4 py-3">
                    <Link href={`/admin/customers/${c.id}`} className="font-semibold hover:underline">
                      {c.firstName || c.lastName ? `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() : c.email}
                    </Link>
                    <p className="text-[var(--color-text-muted)]">{c.email}{c.phone ? ` · ${c.phone}` : ""}</p>
                  </td>
                  <td className="px-4 py-3">{c.groupName ?? "—"}</td>
                  <td className="px-4 py-3">{c.orders}</td>
                  <td className="px-4 py-3">{formatBDT(c.totalSpentPaisa)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <div className="flex gap-2 mt-4">
          {Number(page) > 1 && <Link href={qs({ page: String(Number(page) - 1) })} className="btn btn--secondary !py-1">← Previous</Link>}
          {Number(page) < pages && <Link href={qs({ page: String(Number(page) + 1) })} className="btn btn--secondary !py-1">Next →</Link>}
        </div>
      )}

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <h2 className="font-bold">Customer groups</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">Discounts can target a group instead of all customers. Deactivated groups cannot be assigned.</p>
        <div className="mt-4">
          <CustomerGroupsManager groups={groups} />
        </div>
      </div>
    </div>
  );
}
