import Link from "next/link";

/** Orders (spec §10) — Phase 1: no orders exist yet; the list, filters and
 *  empty state are real. Order lifecycle lands in Phase 6. */
export default function AdminOrdersPage() {
  return (
    <div>
      <h1 className="text-2xl font-extrabold">Orders</h1>
      <div className="flex gap-2 mt-4 flex-wrap" role="group" aria-label="Filter by status">
        {["All", "Pending payment", "Paid", "Preparing", "Shipped", "Delivered", "Cancelled", "Refunded"].map((s) => (
          <span key={s} className="px-3 py-1.5 rounded-full border border-[#E5E5E5] bg-white text-sm">{s}</span>
        ))}
      </div>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center">
        <p className="font-semibold text-lg">No orders yet</p>
        <p className="text-[#757575] mt-1">Orders will appear here once checkout is live (Phase 6). Order numbers will run sequentially from ORD-10001.</p>
        <Link href="/" className="btn btn--secondary mt-4">View storefront</Link>
      </div>
    </div>
  );
}
