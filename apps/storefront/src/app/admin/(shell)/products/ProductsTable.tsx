"use client";
/**
 * Products table (Phase 2): bulk selection + actions, inline price/status
 * editing with undo, duplicate/delete/restore with confirmation dialogs
 * that name the item.
 */
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatBDT } from "@ecommerce/core/money";
import {
  bulkProductsAction,
  deleteProductAction,
  duplicateProductAction,
  restoreProductAction,
} from "@/lib/admin-actions";

export interface ProductRow {
  id: string;
  title: string;
  handle: string;
  productType: string;
  status: string;
  deleted: boolean;
  variantCount: number;
  stock: number;
  priceFrom: number;
}

export default function ProductsTable({ rows }: { rows: ProductRow[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ action: "delete" | "restore" | "duplicate"; row: ProductRow } | null>(null);
  const [bulkPrice, setBulkPrice] = useState("");
  const [undo, setUndo] = useState<{ label: string; restore: () => void } | null>(null);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const run = async (fn: () => Promise<{ ok: boolean; errors?: string[]; message?: string; productId?: string }>, okMsg?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await fn();
    setBusy(false);
    if (res.ok) {
      setNotice(res.message ?? okMsg ?? "Done.");
      setSelected(new Set());
      router.refresh();
    } else {
      setError((res.errors ?? ["Something went wrong."]).join(" "));
    }
  };

  const bulk = async (op: Parameters<typeof bulkProductsAction>[1]) => {
    const ids = [...selected];
    await run(() => bulkProductsAction(ids, op));
  };

  const applyBulkPrice = async () => {
    const pct = Number(bulkPrice);
    if (Number.isNaN(pct) || pct < -90 || pct > 500 || pct === 0) {
      setError("Enter a percentage between -90 and 500 (e.g. 10 for +10%, -20 for −20%).");
      return;
    }
    await bulk({
      type: "priceChange",
      mode: "percent",
      direction: pct > 0 ? "increase" : "decrease",
      value: Math.abs(pct),
    });
  };

  const inlineStatus = async (row: ProductRow, status: string) => {
    const prev = row.status;
    await run(
      () => bulkProductsAction([row.id], { type: "setStatus", status: status as never }),
      `"${row.title}" set to ${status}.`
    );
    setUndo({
      label: `Undo: set "${row.title}" back to ${prev}`,
      restore: () => bulkProductsAction([row.id], { type: "setStatus", status: prev as never }).then(() => router.refresh()),
    });
  };

  const doConfirm = async () => {
    if (!confirm) return;
    const { action, row } = confirm;
    setConfirm(null);
    if (action === "delete") await run(() => deleteProductAction(row.id));
    if (action === "restore") await run(() => restoreProductAction(row.id));
    if (action === "duplicate") {
      const res = await duplicateProductAction(row.id);
      if (res.ok && res.productId) router.push(`/admin/products/${res.productId}`);
      else setError((res.errors ?? ["Duplicate failed."]).join(" "));
    }
  };

  return (
    <div>
      {notice && <div role="status" className="bg-[#007D48]/5 border border-[#007D48] rounded p-3 mt-6 text-sm">{notice}</div>}
      {error && <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 mt-6 text-sm">{error}</div>}
      {undo && (
        <div role="status" className="bg-[#FFF8EC] border border-[#FFB703] rounded p-3 mt-6 text-sm flex gap-4 items-center">
          <span className="flex-1">{undo.label}</span>
          <button type="button" onClick={() => { undo.restore(); setUndo(null); }} className="underline font-semibold">Undo</button>
          <button type="button" onClick={() => setUndo(null)} aria-label="Dismiss" className="font-bold">×</button>
        </div>
      )}
      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 bg-[#111] text-white rounded-lg px-4 py-3 mt-6 text-sm">
          <span className="font-semibold">{selected.size} selected</span>
          <button type="button" disabled={busy} onClick={() => bulk({ type: "setStatus", status: "active" })} className="px-3 py-1.5 rounded-full border border-white/40">Publish</button>
          <button type="button" disabled={busy} onClick={() => bulk({ type: "setStatus", status: "draft" })} className="px-3 py-1.5 rounded-full border border-white/40">Set draft</button>
          <button type="button" disabled={busy} onClick={() => bulk({ type: "setStatus", status: "archived" })} className="px-3 py-1.5 rounded-full border border-white/40">Archive</button>
          <span className="flex items-center gap-1">
            <input value={bulkPrice} onChange={(e) => setBulkPrice(e.target.value)} placeholder="Price % (e.g. 10)" inputMode="decimal"
              className="w-32 rounded px-2 py-1 text-[#111] bg-white" aria-label="Bulk price change percent" />
            <button type="button" disabled={busy} onClick={applyBulkPrice} className="px-3 py-1.5 rounded-full border border-white/40">Apply price change</button>
          </span>
          <button type="button" disabled={busy} onClick={() => bulk({ type: "delete" })} className="px-3 py-1.5 rounded-full border border-white/40 text-red-300">Delete</button>
          <button type="button" onClick={() => setSelected(new Set())} className="underline ml-auto">Clear</button>
        </div>
      )}

      <div className="bg-white border border-[#E5E5E5] rounded-lg mt-6 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[#E5E5E5] text-left text-[#757575]">
              <th className="p-3"><input type="checkbox" aria-label="Select all products"
                checked={rows.length > 0 && rows.every((r) => selected.has(r.id))}
                onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /></th>
              <th className="p-3">Product</th>
              <th className="p-3">Status</th>
              <th className="p-3">Variants</th>
              <th className="p-3">Stock</th>
              <th className="p-3">Price from</th>
              <th className="p-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} className={`border-b border-[#E5E5E5] last:border-0 ${p.deleted ? "opacity-60" : ""}`}>
                <td className="p-3"><input type="checkbox" aria-label={`Select ${p.title}`} checked={selected.has(p.id)} onChange={() => toggle(p.id)} /></td>
                <td className="p-3">
                  <Link href={`/admin/products/${p.id}`} className="font-semibold hover:underline">{p.title}</Link>
                  <span className="block text-[#757575]">{p.handle} · {p.productType}</span>
                  {p.deleted && <span className="text-[#D30005] text-xs font-semibold">Deleted — restorable for 30 days</span>}
                </td>
                <td className="p-3">
                  {p.deleted ? (
                    <span className="px-2 py-1 rounded-full text-xs font-bold bg-[#D30005]/10 text-[#D30005]">deleted</span>
                  ) : (
                    <select value={p.status} disabled={busy} aria-label={`Status of ${p.title}`}
                      onChange={(e) => inlineStatus(p, e.target.value)}
                      className="border border-[#E5E5E5] rounded px-2 py-1 bg-white">
                      <option value="active">Active</option>
                      <option value="draft">Draft</option>
                      <option value="archived">Archived</option>
                    </select>
                  )}
                </td>
                <td className="p-3">{p.variantCount}</td>
                <td className="p-3">{p.stock}</td>
                <td className="p-3">{formatBDT(p.priceFrom)}</td>
                <td className="p-3 whitespace-nowrap">
                  <Link href={`/admin/products/${p.id}`} className="underline mr-3">Edit</Link>
                  {p.deleted ? (
                    <button type="button" disabled={busy} onClick={() => setConfirm({ action: "restore", row: p })} className="underline mr-3">Restore</button>
                  ) : (
                    <>
                      <button type="button" disabled={busy} onClick={() => setConfirm({ action: "duplicate", row: p })} className="underline mr-3">Duplicate</button>
                      <button type="button" disabled={busy} onClick={() => setConfirm({ action: "delete", row: p })} className="underline text-[#D30005]">Delete</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true" aria-label="Confirm">
          <div className="absolute inset-0 bg-black/40" onClick={() => setConfirm(null)} />
          <div className="relative bg-white rounded-lg p-6 max-w-md w-full mx-4 shadow-xl">
            <h2 className="text-lg font-bold">
              {confirm.action === "delete" && `Delete “${confirm.row.title}”?`}
              {confirm.action === "restore" && `Restore “${confirm.row.title}”?`}
              {confirm.action === "duplicate" && `Duplicate “${confirm.row.title}”?`}
            </h2>
            <p className="text-sm text-[#757575] mt-2">
              {confirm.action === "delete" && "The product is soft-deleted and hidden from the storefront. You can restore it within 30 days."}
              {confirm.action === "restore" && "The product returns to its previous status and shows in the storefront again."}
              {confirm.action === "duplicate" && "A draft copy is created with “-copy” SKUs and a new handle."}
            </p>
            <div className="flex gap-3 mt-5 justify-end">
              <button type="button" onClick={() => setConfirm(null)} className="btn btn--secondary">Cancel</button>
              <button type="button" onClick={doConfirm} className="btn">
                {confirm.action === "delete" ? "Delete" : confirm.action === "restore" ? "Restore" : "Duplicate"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
