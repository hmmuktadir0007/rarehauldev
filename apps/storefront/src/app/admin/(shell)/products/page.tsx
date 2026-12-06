import Link from "next/link";
import { formatBDT } from "@ecommerce/core/money";
import { getSizeCharts, listCollections, listProducts } from "@ecommerce/db/catalogue";
import ProductsTable from "./ProductsTable";

/** Products list (spec §4.1 + §6.3) — Phase 2: DB-backed, bulk actions,
 *  inline editing, duplicate/delete/restore, soft-deleted filter. */
export default async function AdminProductsPage({
  searchParams,
}: {
  searchParams: Promise<{ search?: string; status?: string; deleted?: string; page?: string }>;
}) {
  const { search = "", status = "", deleted = "", page = "1" } = await searchParams;
  const [{ items, total, pages }, collections, sizeCharts] = await Promise.all([
    listProducts({
      search,
      status,
      includeDeleted: deleted === "1",
      page: Math.max(1, Number(page) || 1),
      pageSize: 25,
    }).catch(() => ({ items: [], total: 0, page: 1, pageSize: 25, pages: 1 })),
    listCollections().catch(() => []),
    getSizeCharts().catch(() => []),
  ]);

  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-extrabold">Products</h1>
        <Link href="/admin/products/new" className="btn !py-2.5">Add product</Link>
      </div>
      <form method="get" className="flex gap-3 mt-4 flex-wrap">
        <label htmlFor="list-search" className="sr-only">Search products</label>
        <input id="list-search" name="search" defaultValue={search} placeholder="Search by title, SKU or tag"
          className="border border-[#E5E5E5] rounded-full px-4 py-2 bg-white flex-1 min-w-52" />
        <label htmlFor="list-status" className="sr-only">Filter by status</label>
        <select id="list-status" name="status" defaultValue={status} className="border border-[#E5E5E5] rounded-full px-4 py-2 bg-white">
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="draft">Draft</option>
          <option value="archived">Archived</option>
        </select>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="deleted" value="1" defaultChecked={deleted === "1"} />
          Show deleted
        </label>
        <button type="submit" className="btn btn--secondary !py-2">Filter</button>
      </form>

      {items.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center">
          <p className="font-semibold text-lg">No products found</p>
          <p className="text-[var(--color-text-muted)] mt-1">Try a different search, or clear the status filter.</p>
          <Link href="/admin/products" className="btn btn--secondary mt-4">Clear filters</Link>
        </div>
      ) : (
        <ProductsTable
          collections={collections.filter((c) => c.kind === "manual").map((c) => ({ id: c.id, name: c.title }))}
          sizeCharts={sizeCharts.map((s) => ({ id: s.id, name: s.name }))}
          rows={items.map((p) => ({
            id: p.id,
            title: p.title,
            handle: p.handle,
            productType: p.productType ?? "",
            status: p.status,
            deleted: p.isDeleted,
            variantCount: p.variants.length,
            stock: p.variants.reduce((n, v) => n + v.inventory.reduce((m, l) => m + l.onHand, 0), 0),
            priceFrom: p.variants.length ? Math.min(...p.variants.map((v) => v.pricePaisa)) : 0,
            singleVariant:
              p.variants.length === 1
                ? {
                    id: p.variants[0].id,
                    pricePaisa: p.variants[0].pricePaisa,
                    stock: p.variants[0].inventory.reduce((n, l) => n + l.onHand, 0),
                  }
                : null,
          }))}
        />
      )}
      <p className="text-sm text-[var(--color-text-muted)] mt-3">
        {items.length} of {total} products{pages > 1 ? ` · page ${page} of ${pages}` : ""}.
      </p>
      {pages > 1 && (
        <div className="flex gap-2 mt-2">
          {Number(page) > 1 && <Link href={`/admin/products?search=${encodeURIComponent(search)}&status=${status}&page=${Number(page) - 1}`} className="btn btn--secondary !py-1.5">← Previous</Link>}
          {Number(page) < pages && <Link href={`/admin/products?search=${encodeURIComponent(search)}&status=${status}&page=${Number(page) + 1}`} className="btn btn--secondary !py-1.5">Next →</Link>}
        </div>
      )}
    </div>
  );
}
