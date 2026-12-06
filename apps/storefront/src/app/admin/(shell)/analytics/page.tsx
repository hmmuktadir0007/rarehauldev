import { getActiveProducts, products } from "@/lib/catalog";

/** Analytics — Phase 1: basic catalogue figures from the live seed data. */
export default function AdminAnalyticsPage() {
  const active = getActiveProducts();
  const byCategory = new Map<string, number>();
  for (const p of active) byCategory.set(p.category, (byCategory.get(p.category) ?? 0) + 1);
  const totalValuePaisa = products.reduce((n, p) => n + p.variants.reduce((m, v) => m + v.pricePaisa * v.stock, 0), 0);
  return (
    <div>
      <h1 className="text-2xl font-extrabold">Analytics</h1>
      <p className="text-[#757575] mt-1">Basic reporting. Sales analytics arrive with orders in Phase 6.</p>
      <div className="grid sm:grid-cols-3 gap-4 mt-6">
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5"><p className="text-3xl font-extrabold">{active.length}</p><p className="text-[#757575]">Active products</p></div>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5"><p className="text-3xl font-extrabold">{products.reduce((n, p) => n + p.variants.length, 0)}</p><p className="text-[#757575]">Total variants</p></div>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5"><p className="text-3xl font-extrabold">৳{(totalValuePaisa / 100).toLocaleString("en-IN")}</p><p className="text-[#757575]">Retail value of stock on hand</p></div>
      </div>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <h2 className="font-bold">Products by category</h2>
        <ul className="mt-3 space-y-2 text-sm">
          {[...byCategory.entries()].map(([cat, count]) => (
            <li key={cat} className="flex justify-between"><span className="capitalize">{cat}</span><strong>{count}</strong></li>
          ))}
        </ul>
      </div>
    </div>
  );
}
