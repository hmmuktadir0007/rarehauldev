import Link from "next/link";
import { formatBDT } from "@ecommerce/core/money";
import { formatDhaka } from "@ecommerce/core/time";
import { getDashboardStats } from "@ecommerce/db/reporting";

/** Admin home (spec §4.1/§10): real figures from Postgres — orders,
 *  revenue, products, stock and recent orders. No seed data. */
export default async function AdminHome() {
  const stats = await getDashboardStats();

  const cards = [
    { label: "Orders", value: String(stats.orders), href: "/admin/orders" },
    { label: "Revenue", value: formatBDT(stats.revenuePaisa), href: "/admin/analytics" },
    { label: "Active products", value: String(stats.activeProducts), href: "/admin/products" },
    { label: "Total variants", value: String(stats.totalVariants), href: "/admin/products" },
    { label: "Low-stock variants", value: String(stats.lowStockVariants), href: "/admin/inventory" },
    { label: "Sold-out variants", value: String(stats.soldOutVariants), href: "/admin/inventory" },
    { label: "Customers", value: String(stats.customers), href: "/admin/customers" },
  ];

  return (
    <div>
      <h1 className="text-2xl font-extrabold">Home</h1>
      <p className="text-[var(--color-text-muted)] mt-1">Rarehaul at a glance — live figures from the database.</p>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-6">
        {cards.map((s) => (
          <Link key={s.label} href={s.href} className="bg-white border border-[#E5E5E5] rounded-lg p-5 block hover:border-[#111]">
            <p className="text-3xl font-extrabold">{s.value}</p>
            <p className="text-[var(--color-text-muted)] mt-1">{s.label}</p>
          </Link>
        ))}
      </div>
      <div className="grid lg:grid-cols-2 gap-6 mt-6">
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
          <h2 className="font-bold">Recent orders</h2>
          {stats.recentOrders.length === 0 ? (
            <p className="text-sm text-[var(--color-text-muted)] mt-3">No orders yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-[#E5E5E5]">
              {stats.recentOrders.map((o) => (
                <li key={o.id} className="py-3 flex justify-between gap-4">
                  <Link href={`/admin/orders/${o.id}`} className="font-semibold hover:underline">{o.orderNumber}</Link>
                  <span className="text-[var(--color-text-muted)] text-sm">
                    {formatBDT(o.totalPaisa)} · {o.status} · {formatDhaka(o.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
          <h2 className="font-bold">Recent products</h2>
          {stats.recentProducts.length === 0 ? (
            <p className="text-sm text-[var(--color-text-muted)] mt-3">No products yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-[#E5E5E5]">
              {stats.recentProducts.map((p) => (
                <li key={p.id} className="py-3 flex justify-between gap-4">
                  <Link href={`/products/${p.handle}`} className="font-semibold hover:underline">{p.title}</Link>
                  <span className="text-[var(--color-text-muted)] text-sm">
                    {p.variants} variants · from {formatBDT(p.minPricePaisa)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
