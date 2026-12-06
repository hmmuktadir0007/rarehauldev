import Link from "next/link";
import { formatBDT } from "@ecommerce/core/money";
import { listOrders, type ListOrdersFilters } from "@ecommerce/db/orders";
import { formatDhakaDateTime } from "@/lib/format-dhaka";
import { actor } from "@/lib/admin-actions";

const STATUSES = ["", "pending_payment", "paid", "preparing", "shipped", "delivered", "cancelled", "refunded", "returned", "on_hold"];
const PAYMENT_STATUSES = ["", "unpaid", "partially_paid", "paid", "refunded", "partially_refunded", "payment_failed"];
const CHANNELS = ["", "web", "pos", "phone"];

/** Admin order list (spec §10): filters, pagination, CSV export. */
export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const gate = await actor("orders.view");
  if ("error" in gate) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Orders</h1>
        <p role="alert" className="mt-4 text-[#D30005]">{gate.error.errors?.join(" ") ?? "You do not have permission to view orders."}</p>
      </div>
    );
  }
  const params = await searchParams;
  const str = (k: string) => {
    const v = params[k];
    return typeof v === "string" && v !== "" ? v : undefined;
  };
  const filters: ListOrdersFilters = {
    status: str("status"),
    paymentStatus: str("paymentStatus"),
    from: str("from"),
    to: str("to"),
    channel: str("channel"),
    tags: str("tags") ? str("tags")!.split(",").map((t) => t.trim()).filter(Boolean) : undefined,
    location: str("location"),
    search: str("search"),
    page: str("page") ? Math.max(1, Number(str("page")) || 1) : 1,
    pageSize: 25,
  };
  const { items, total, page, pages } = await listOrders(filters);
  const exportHref = `/api/admin/orders/export?${new URLSearchParams(
    Object.entries(filters).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])
  ).toString()}`;
  const pageHref = (p: number) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) {
      if (v === undefined || v === "" || k === "page") continue;
      q.set(k, Array.isArray(v) ? v.join(",") : String(v));
    }
    q.set("page", String(p));
    return `/admin/orders?${q.toString()}`;
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">Orders</h1>
        <a href={exportHref} className="btn btn--secondary">Export CSV</a>
      </div>
      <p className="text-[var(--color-text-muted)] mt-1">{total} order{total === 1 ? "" : "s"}</p>

      <form method="get" className="mt-4 bg-white border border-[#E5E5E5] rounded-lg p-4 flex flex-wrap gap-3 items-end text-sm">
        <label className="block">
          Status
          <select name="status" defaultValue={filters.status ?? ""} className="mt-1 block border border-[#E5E5E5] rounded px-2 py-1.5 bg-white">
            {STATUSES.map((s) => (
              <option key={s} value={s}>{s === "" ? "All" : s}</option>
            ))}
          </select>
        </label>
        <label className="block">
          Payment
          <select name="paymentStatus" defaultValue={filters.paymentStatus ?? ""} className="mt-1 block border border-[#E5E5E5] rounded px-2 py-1.5 bg-white">
            {PAYMENT_STATUSES.map((s) => (
              <option key={s} value={s}>{s === "" ? "All" : s}</option>
            ))}
          </select>
        </label>
        <label className="block">
          From (Dhaka date)
          <input type="date" name="from" defaultValue={filters.from ?? ""} className="mt-1 block border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
        <label className="block">
          To (Dhaka date)
          <input type="date" name="to" defaultValue={filters.to ?? ""} className="mt-1 block border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
        <label className="block">
          Channel
          <select name="channel" defaultValue={filters.channel ?? ""} className="mt-1 block border border-[#E5E5E5] rounded px-2 py-1.5 bg-white">
            {CHANNELS.map((s) => (
              <option key={s} value={s}>{s === "" ? "All" : s}</option>
            ))}
          </select>
        </label>
        <label className="block">
          Tags (comma-separated)
          <input type="text" name="tags" defaultValue={filters.tags?.join(", ") ?? ""} className="mt-1 block border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
        <label className="block">
          District
          <input type="text" name="location" defaultValue={filters.location ?? ""} placeholder="e.g. Dhaka" className="mt-1 block border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
        <label className="block">
          Search
          <input type="text" name="search" defaultValue={filters.search ?? ""} placeholder="Order number, email, note" className="mt-1 block border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
        <button type="submit" className="btn btn--secondary">Filter</button>
        <Link href="/admin/orders" className="btn btn--secondary">Clear</Link>
      </form>

      {items.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center">
          <p className="font-semibold text-lg">No orders match these filters</p>
          <p className="text-[var(--color-text-muted)] mt-1">Try clearing a filter, or wait for the first checkout (order numbers run sequentially from ORD-10001).</p>
          <Link href="/admin/orders" className="btn btn--secondary mt-4">Clear filters</Link>
        </div>
      ) : (
        <div className="bg-white border border-[#E5E5E5] rounded-lg mt-6 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                <th className="p-3">Order</th><th className="p-3">Date (Dhaka)</th><th className="p-3">Customer</th>
                <th className="p-3">Status</th><th className="p-3">Payment</th><th className="p-3">Total</th>
              </tr>
            </thead>
            <tbody>
              {items.map((o) => (
                <tr key={o.id} className="border-b border-[#E5E5E5] last:border-0">
                  <td className="p-3"><Link href={`/admin/orders/${o.id}`} className="font-semibold underline">{o.orderNumber}</Link></td>
                  <td className="p-3">{formatDhakaDateTime(o.createdAt)}</td>
                  <td className="p-3">{o.customer?.email ?? "—"}</td>
                  <td className="p-3">{o.status}</td>
                  <td className="p-3">{o.paymentStatus} ({o.paymentMethod ?? "—"})</td>
                  <td className="p-3 font-semibold">{formatBDT(o.totalPaisa)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <div className="flex gap-2 mt-4 items-center text-sm">
          {page > 1 && <Link href={pageHref(page - 1)} className="btn btn--secondary">← Previous</Link>}
          <span>Page {page} of {pages}</span>
          {page < pages && <Link href={pageHref(page + 1)} className="btn btn--secondary">Next →</Link>}
        </div>
      )}
    </div>
  );
}
