"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { deleteSizeChartAction, duplicateSizeChartAction } from "@/lib/admin-size-charts";

export interface SizeChartRow {
  id: string;
  name: string;
  category: string;
  status: string;
  version: number;
  productCount: number;
  updatedAt: string;
}

export default function SizeChartsTable({ charts }: { charts: SizeChartRow[] }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<{ action: "delete" | "duplicate"; row: SizeChartRow } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function runConfirm() {
    if (!confirm) return;
    setBusy(true);
    const result = confirm.action === "delete"
      ? await deleteSizeChartAction(confirm.row.id)
      : await duplicateSizeChartAction(confirm.row.id);
    setBusy(false);
    setConfirm(null);
    if (result.ok) {
      setNotice(result.message ?? "Done.");
      router.refresh();
    } else {
      setNotice(result.errors?.join(" ") ?? "Something went wrong.");
    }
  }

  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg mt-6 overflow-x-auto">
      {notice && (
        <p role="status" className="px-5 pt-4 text-sm font-semibold">{notice}</p>
      )}
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left border-b border-[#E5E5E5]">
            <th className="p-3">Name</th>
            <th className="p-3">Category</th>
            <th className="p-3">Status</th>
            <th className="p-3">Version</th>
            <th className="p-3">Products</th>
            <th className="p-3">Updated</th>
            <th className="p-3">Actions</th>
          </tr>
        </thead>
        <tbody>
          {charts.map((c) => (
            <tr key={c.id} className="border-b border-[#F0F0F0]">
              <td className="p-3 font-semibold">
                <Link href={`/admin/size-charts/${c.id}`} className="underline">{c.name}</Link>
              </td>
              <td className="p-3">{c.category || "—"}</td>
              <td className="p-3">{c.status}</td>
              <td className="p-3">v{c.version}</td>
              <td className="p-3">{c.productCount}</td>
              <td className="p-3">{new Date(c.updatedAt).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })}</td>
              <td className="p-3 whitespace-nowrap">
                <Link href={`/admin/size-charts/${c.id}`} className="underline mr-3">Edit</Link>
                <button type="button" disabled={busy} onClick={() => setConfirm({ action: "duplicate", row: c })} className="underline mr-3">Duplicate</button>
                <button type="button" disabled={busy} onClick={() => setConfirm({ action: "delete", row: c })} className="underline text-[#D30005]">Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true" aria-label="Confirm">
          <div className="absolute inset-0 bg-black/40" onClick={() => setConfirm(null)} />
          <div className="relative bg-white rounded-lg p-6 max-w-md w-full mx-4">
            <h2 className="font-bold text-lg">
              {confirm.action === "delete" ? `Delete “${confirm.row.name}”?` : `Duplicate “${confirm.row.name}”?`}
            </h2>
            <p className="text-sm text-[var(--color-text-muted)] mt-2">
              {confirm.action === "delete"
                ? confirm.row.productCount > 0
                  ? `This chart is used by ${confirm.row.productCount} product${confirm.row.productCount === 1 ? "" : "s"}. Delete is blocked until you reassign those products — the editor shows the list.`
                  : "The chart is not used by any product. This cannot be undone."
                : "A draft copy is created with the same measurements, sizes and cells."}
            </p>
            <div className="flex gap-3 mt-5">
              <button type="button" disabled={busy} onClick={runConfirm} className="btn !py-2.5">
                {confirm.action === "delete" ? "Delete" : "Duplicate"}
              </button>
              <button type="button" disabled={busy} onClick={() => setConfirm(null)} className="px-4 py-2.5 rounded-full border border-[#E5E5E5]">Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
