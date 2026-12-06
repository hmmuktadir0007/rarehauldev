import Link from "next/link";
import { listSizeCharts } from "@ecommerce/db/sizecharts";
import SizeChartsTable from "./SizeChartsTable";

/** Size charts list (spec §7.3) — DB-backed, duplicate/delete with
 *  confirmation; delete is blocked by the service while products use it. */
export default async function AdminSizeChartsPage() {
  const charts = await listSizeCharts().catch(() => []);
  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-extrabold">Size Charts</h1>
        <Link href="/admin/size-charts/new" className="btn !py-2.5">New size chart</Link>
      </div>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">
        One chart per product; charts are shared across products. Values are stored in centimetres and shown in cm or inches on the storefront.
      </p>
      {charts.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-8 mt-6 text-center">
          <p className="font-bold">No size charts yet</p>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">Create your first chart by hand, by pasting a spreadsheet grid, or by importing a CSV or XLSX file.</p>
          <Link href="/admin/size-charts/new" className="btn !py-2.5 inline-block mt-4">New size chart</Link>
        </div>
      ) : (
        <SizeChartsTable charts={charts.map((c) => ({
          id: c.id,
          name: c.name,
          category: c.category ?? "",
          status: c.status,
          version: c.version,
          productCount: c._count.products,
          updatedAt: c.updatedAt.toISOString(),
        }))} />
      )}
    </div>
  );
}
