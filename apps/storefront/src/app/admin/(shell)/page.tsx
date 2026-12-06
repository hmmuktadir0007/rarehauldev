import Link from "next/link";
import { formatBDT } from "@ecommerce/core/money";
import { getActiveProducts, products, sizeCharts } from "@/lib/catalog";

/** Admin home (spec §4.1): overview stats from the live catalogue. */
export default function AdminHome() {
  const active = getActiveProducts();
  const totalVariants = products.reduce((n, p) => n + p.variants.length, 0);
  const totalStock = products.reduce((n, p) => n + p.variants.reduce((m, v) => m + v.stock, 0), 0);
  const lowStock = products.flatMap((p) => p.variants.filter((v) => v.stock > 0 && v.stock <= 2)).length;
  const soldOut = products.flatMap((p) => p.variants.filter((v) => v.stock === 0)).length;

  const stats = [
    { label: "Active products", value: String(active.length), href: "/admin/products" },
    { label: "Total variants", value: String(totalVariants), href: "/admin/products" },
    { label: "Units in stock", value: String(totalStock), href: "/admin/inventory" },
    { label: "Low-stock variants", value: String(lowStock), href: "/admin/inventory" },
    { label: "Sold-out variants", value: String(soldOut), href: "/admin/inventory" },
    { label: "Size charts", value: String(sizeCharts.length), href: "/admin/size-charts" },
  ];

  return (
    <div>
      <h1 className="text-2xl font-extrabold">Home</h1>
      <p className="text-[#757575] mt-1">Rarehaul at a glance. Orders, checkout and payments arrive in Phase 6.</p>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-6">
        {stats.map((s) => (
          <Link key={s.label} href={s.href} className="bg-white border border-[#E5E5E5] rounded-lg p-5 block hover:border-[#111]">
            <p className="text-3xl font-extrabold">{s.value}</p>
            <p className="text-[#757575] mt-1">{s.label}</p>
          </Link>
        ))}
      </div>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <h2 className="font-bold">Recent products</h2>
        <ul className="mt-3 divide-y divide-[#E5E5E5]">
          {active.slice(0, 5).map((p) => (
            <li key={p.id} className="py-3 flex justify-between gap-4">
              <Link href={`/products/${p.handle}`} className="font-semibold hover:underline">{p.title}</Link>
              <span className="text-[#757575] text-sm">
                {p.variants.length} variants · from {formatBDT(Math.min(...p.variants.map((v) => v.pricePaisa)))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
