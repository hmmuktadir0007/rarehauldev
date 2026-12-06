"use client";
/**
 * Products table (Phase 2 + Phase 5, spec §6.3): bulk selection + actions
 * (set status, add/remove tags, assign collection, assign size chart,
 * change price by percent or fixed amount with a preview before applying,
 * archive, delete), inline price/stock/status editing with undo, and
 * duplicate/delete/restore with confirmation dialogs that name the item.
 *
 * Inline price/stock editing is offered for single-variant products only;
 * multi-variant rows link to the product edit page instead.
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
import {
  previewBulkPriceChangeAction,
  updateVariantInlineAction,
} from "@/lib/admin-products";
import { generateMissingSkusAction } from "@/lib/admin-settings";
import type { BulkOp } from "@ecommerce/db/catalogue";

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
  /** Set only for single-variant products (inline price/stock editing). */
  singleVariant?: { id: string; pricePaisa: number; stock: number } | null;
}

export interface BulkOption {
  id: string;
  name: string;
}

/** Integer paisa → "1250.00" BDT decimal string (no float money math). */
function paisaToBdt(paisa: number): string {
  const whole = Math.floor(paisa / 100);
  const frac = String(paisa % 100).padStart(2, "0");
  return `${whole}.${frac}`;
}

type PricePreviewRow = { productId: string; sku: string; oldPaisa: number; newPaisa: number };

export default function ProductsTable({
  rows,
  collections,
  sizeCharts,
}: {
  rows: ProductRow[];
  collections: BulkOption[];
  sizeCharts: BulkOption[];
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ action: "delete" | "restore" | "duplicate"; row: ProductRow } | null>(null);
  const [undo, setUndo] = useState<{ label: string; restore: () => void } | null>(null);

  // Bulk price change (percent or fixed) with preview.
  const [priceMode, setPriceMode] = useState<"percent" | "fixed">("percent");
  const [priceDirection, setPriceDirection] = useState<"increase" | "decrease">("increase");
  const [priceValue, setPriceValue] = useState("");
  const [pricePreview, setPricePreview] = useState<{ op: Extract<BulkOp, { type: "priceChange" }>; rows: PricePreviewRow[] } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  // Bulk tags / collection / size chart.
  const [bulkTags, setBulkTags] = useState("");
  const [bulkCollection, setBulkCollection] = useState("");
  const [bulkSizeChart, setBulkSizeChart] = useState("");

  // Generate missing SKUs (Phase 8, Phase 5 bonus): preview the count
  // of blank-SKU variants in the selection, then generate with audit.
  const [skuPreview, setSkuPreview] = useState<number | null>(null);
  const [skuBusy, setSkuBusy] = useState(false);
  const previewMissingSkus = async () => {
    setSkuBusy(true);
    setError(null);
    try {
      const ids = [...selected].join(",");
      const res = await fetch(`/api/admin/products/generate-skus?productIds=${encodeURIComponent(ids)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not count missing SKUs.");
      setSkuPreview(json.missing as number);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not count missing SKUs.");
    } finally {
      setSkuBusy(false);
    }
  };
  const generateSkus = async () => {
    await run(() => generateMissingSkusAction([...selected]));
    setSkuPreview(null);
  };

  // Inline price/stock drafts, keyed by product id.
  const [inlineEdits, setInlineEdits] = useState<Record<string, { price: string; stock: string }>>({});
  const [inlineBusy, setInlineBusy] = useState<string | null>(null);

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

  const bulk = async (op: BulkOp) => {
    const ids = [...selected];
    await run(() => bulkProductsAction(ids, op));
  };

  const parsePriceOp = (): Extract<BulkOp, { type: "priceChange" }> | null => {
    const value = Number(priceValue);
    if (Number.isNaN(value) || value <= 0) {
      setError(priceMode === "percent" ? "Enter a percentage above 0 (e.g. 10 for +10%)." : "Enter a fixed amount above ৳0.");
      return null;
    }
    if (priceMode === "percent" && value > 500) {
      setError("Enter a percentage of at most 500.");
      return null;
    }
    if (priceMode === "fixed" && value > 10_000_000) {
      setError("Enter a fixed amount of at most ৳10,000,000.");
      return null;
    }
    return { type: "priceChange", mode: priceMode, direction: priceDirection, value };
  };

  const showPricePreview = async () => {
    const op = parsePriceOp();
    if (!op) return;
    setPreviewBusy(true);
    setError(null);
    const res = await previewBulkPriceChangeAction([...selected], op);
    setPreviewBusy(false);
    if (!res.ok || !res.rows) {
      setError((res.errors ?? ["Could not preview the price change."]).join(" "));
      return;
    }
    setPricePreview({ op, rows: res.rows });
  };

  const applyPricePreview = async () => {
    if (!pricePreview) return;
    setPricePreview(null);
    await bulk(pricePreview.op);
  };

  const applyBulkTags = async (mode: "addTags" | "removeTags") => {
    const tags = bulkTags.split(",").map((t) => t.trim()).filter(Boolean);
    if (tags.length === 0) {
      setError("Type at least one tag, separated by commas.");
      return;
    }
    setBulkTags("");
    await bulk({ type: mode, tags });
  };

  const applyBulkCollection = async () => {
    if (!bulkCollection) {
      setError("Choose a collection first.");
      return;
    }
    await bulk({ type: "assignCollection", collectionId: bulkCollection });
  };

  const applyBulkSizeChart = async () => {
    if (!bulkSizeChart) {
      setError("Choose a size chart first (or “Remove size chart”).");
      return;
    }
    await bulk({ type: "assignSizeChart", sizeChartId: bulkSizeChart === "__none__" ? null : bulkSizeChart });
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

  /** Save an inline price/stock edit for a single-variant product. */
  const saveInlineVariant = async (row: ProductRow) => {
    const variant = row.singleVariant;
    if (!variant) return;
    const draft = inlineEdits[row.id];
    if (!draft) return;
    const priceChanged = draft.price !== paisaToBdt(variant.pricePaisa);
    const stockChanged = draft.stock !== String(variant.stock);
    if (!priceChanged && !stockChanged) return;
    const stockNum = Number(draft.stock);
    if (stockChanged && (!Number.isInteger(stockNum) || stockNum < 0 || stockNum > 1_000_000)) {
      setError("Stock must be a whole number from 0 to 1,000,000.");
      return;
    }
    setInlineBusy(row.id);
    setError(null);
    const res = await updateVariantInlineAction(row.id, variant.id, {
      priceBdt: priceChanged ? draft.price : undefined,
      stock: stockChanged ? stockNum : undefined,
    });
    setInlineBusy(null);
    if (!res.ok || !res.previous) {
      setError((res.errors ?? ["Could not save the variant."]).join(" "));
      return;
    }
    const prev = res.previous;
    setInlineEdits((cur) => {
      const next = { ...cur };
      delete next[row.id];
      return next;
    });
    setNotice(`"${row.title}" updated.`);
    setUndo({
      label: `Undo: restore "${row.title}" to ${formatBDT(prev.pricePaisa)} · stock ${prev.stock}`,
      restore: () =>
        updateVariantInlineAction(row.id, variant.id, { priceBdt: paisaToBdt(prev.pricePaisa), stock: prev.stock }).then(() => router.refresh()),
    });
    router.refresh();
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
        <div className="bg-[#111] text-white rounded-lg px-4 py-3 mt-6 text-sm space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{selected.size} selected</span>
            <button type="button" disabled={busy} onClick={() => bulk({ type: "setStatus", status: "active" })} className="px-3 py-1.5 rounded-full border border-white/40">Publish</button>
            <button type="button" disabled={busy} onClick={() => bulk({ type: "setStatus", status: "draft" })} className="px-3 py-1.5 rounded-full border border-white/40">Set draft</button>
            <button type="button" disabled={busy} onClick={() => bulk({ type: "setStatus", status: "archived" })} className="px-3 py-1.5 rounded-full border border-white/40">Archive</button>
            <button type="button" disabled={busy} onClick={() => bulk({ type: "delete" })} className="px-3 py-1.5 rounded-full border border-white/40 text-red-300">Delete</button>
            <button type="button" onClick={() => setSelected(new Set())} className="underline ml-auto">Clear</button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input value={bulkTags} onChange={(e) => setBulkTags(e.target.value)} placeholder="Tags, comma-separated"
              className="w-52 rounded px-2 py-1.5 text-[#111] bg-white" aria-label="Bulk tags" />
            <button type="button" disabled={busy} onClick={() => applyBulkTags("addTags")} className="px-3 py-1.5 rounded-full border border-white/40">Add tags</button>
            <button type="button" disabled={busy} onClick={() => applyBulkTags("removeTags")} className="px-3 py-1.5 rounded-full border border-white/40">Remove tags</button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select value={bulkCollection} onChange={(e) => setBulkCollection(e.target.value)} className="rounded px-2 py-1.5 text-[#111] bg-white" aria-label="Assign to collection">
              <option value="">Assign to collection…</option>
              {collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button type="button" disabled={busy} onClick={applyBulkCollection} className="px-3 py-1.5 rounded-full border border-white/40">Assign collection</button>
            <select value={bulkSizeChart} onChange={(e) => setBulkSizeChart(e.target.value)} className="rounded px-2 py-1.5 text-[#111] bg-white" aria-label="Assign size chart">
              <option value="">Assign size chart…</option>
              {sizeCharts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              <option value="__none__">Remove size chart</option>
            </select>
            <button type="button" disabled={busy} onClick={applyBulkSizeChart} className="px-3 py-1.5 rounded-full border border-white/40">Apply size chart</button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select value={priceMode} onChange={(e) => setPriceMode(e.target.value as "percent" | "fixed")} className="rounded px-2 py-1.5 text-[#111] bg-white" aria-label="Price change mode">
              <option value="percent">Percent</option>
              <option value="fixed">Fixed amount (৳)</option>
            </select>
            <select value={priceDirection} onChange={(e) => setPriceDirection(e.target.value as "increase" | "decrease")} className="rounded px-2 py-1.5 text-[#111] bg-white" aria-label="Price change direction">
              <option value="increase">Increase</option>
              <option value="decrease">Decrease</option>
            </select>
            <input value={priceValue} onChange={(e) => setPriceValue(e.target.value)} placeholder={priceMode === "percent" ? "e.g. 10" : "e.g. 150"}
              inputMode="decimal" className="w-28 rounded px-2 py-1.5 text-[#111] bg-white" aria-label="Price change value" />
            <button type="button" disabled={busy || previewBusy} onClick={showPricePreview} className="px-3 py-1.5 rounded-full border border-white/40">
              {previewBusy ? "Previewing…" : "Preview price change"}
            </button>
            <span className="text-white/60 text-xs">Preview shows every new price before anything is applied.</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy || skuBusy} onClick={previewMissingSkus} className="px-3 py-1.5 rounded-full border border-white/40">
              {skuBusy ? "Counting…" : "Generate missing SKUs"}
            </button>
            {skuPreview !== null && (
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-white/80">
                  {skuPreview === 0
                    ? "No variants in the selection are missing SKUs."
                    : `${skuPreview} variant${skuPreview === 1 ? " is" : "s are"} missing SKUs — generate them with the item-code generator?`}
                </span>
                {skuPreview > 0 && (
                  <button type="button" disabled={busy} onClick={generateSkus} className="px-3 py-1.5 rounded-full bg-white text-[#111] font-semibold">Generate {skuPreview} SKU{skuPreview === 1 ? "" : "s"}</button>
                )}
                <button type="button" onClick={() => setSkuPreview(null)} className="underline">Cancel</button>
              </span>
            )}
          </div>
        </div>
      )}

      <div className="bg-white border border-[#E5E5E5] rounded-lg mt-6 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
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
            {rows.map((p) => {
              const draft = inlineEdits[p.id] ?? {
                price: p.singleVariant ? paisaToBdt(p.singleVariant.pricePaisa) : "",
                stock: p.singleVariant ? String(p.singleVariant.stock) : "",
              };
              return (
              <tr key={p.id} className={`border-b border-[#E5E5E5] last:border-0 ${p.deleted ? "opacity-60" : ""}`}>
                <td className="p-3"><input type="checkbox" aria-label={`Select ${p.title}`} checked={selected.has(p.id)} onChange={() => toggle(p.id)} /></td>
                <td className="p-3">
                  <Link href={`/admin/products/${p.id}`} className="font-semibold hover:underline">{p.title}</Link>
                  <span className="block text-[var(--color-text-muted)]">{p.handle} · {p.productType}</span>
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
                <td className="p-3">
                  {p.singleVariant && !p.deleted ? (
                    <input
                      value={draft.stock}
                      disabled={inlineBusy === p.id}
                      inputMode="numeric"
                      aria-label={`Stock of ${p.title}`}
                      className="w-20 border border-[#E5E5E5] rounded px-2 py-1 bg-white"
                      onChange={(e) => setInlineEdits((cur) => ({ ...cur, [p.id]: { ...draft, stock: e.target.value } }))}
                      onBlur={() => saveInlineVariant(p)}
                      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                    />
                  ) : (
                    <>{p.stock}{p.variantCount > 1 && <span className="block text-[var(--color-text-muted)] text-xs">edit on product page</span>}</>
                  )}
                </td>
                <td className="p-3">
                  {p.singleVariant && !p.deleted ? (
                    <span className="flex items-center gap-1">
                      <span className="text-[var(--color-text-muted)]">৳</span>
                      <input
                        value={draft.price}
                        disabled={inlineBusy === p.id}
                        inputMode="decimal"
                        aria-label={`Price of ${p.title} in BDT`}
                        className="w-24 border border-[#E5E5E5] rounded px-2 py-1 bg-white"
                        onChange={(e) => setInlineEdits((cur) => ({ ...cur, [p.id]: { ...draft, price: e.target.value } }))}
                        onBlur={() => saveInlineVariant(p)}
                        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                      />
                    </span>
                  ) : (
                    <>{formatBDT(p.priceFrom)}{p.variantCount > 1 && <span className="block text-[var(--color-text-muted)] text-xs">from {p.variantCount} variants</span>}</>
                  )}
                </td>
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
              );
            })}
          </tbody>
        </table>
      </div>

      {pricePreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true" aria-label="Preview price change">
          <div className="absolute inset-0 bg-black/40" onClick={() => setPricePreview(null)} />
          <div className="relative bg-white rounded-lg p-6 max-w-lg w-full mx-4 shadow-xl max-h-[80vh] overflow-y-auto">
            <h2 className="text-lg font-bold">Preview price change</h2>
            <p className="text-sm text-[var(--color-text-muted)] mt-1">
              {pricePreview.op.mode === "percent"
                ? `${pricePreview.op.direction === "increase" ? "+" : "−"}${pricePreview.op.value}% on every variant`
                : `${pricePreview.op.direction === "increase" ? "+" : "−"}৳${pricePreview.op.value} on every variant`}
              {" "}· {pricePreview.rows.length} variant{pricePreview.rows.length === 1 ? "" : "s"} in {selected.size} product{selected.size === 1 ? "" : "s"}.
              Nothing is applied until you confirm.
            </p>
            <div className="mt-4 max-h-64 overflow-y-auto border border-[#E5E5E5] rounded-lg">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                    <th className="p-2">SKU</th><th className="p-2">Now</th><th className="p-2">New</th>
                  </tr>
                </thead>
                <tbody>
                  {pricePreview.rows.map((r) => (
                    <tr key={r.sku} className="border-b border-[#E5E5E5] last:border-0">
                      <td className="p-2"><code>{r.sku}</code></td>
                      <td className="p-2">{formatBDT(r.oldPaisa)}</td>
                      <td className="p-2 font-semibold">{formatBDT(r.newPaisa)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex gap-3 mt-5 justify-end">
              <button type="button" onClick={() => setPricePreview(null)} className="btn btn--secondary">Cancel</button>
              <button type="button" disabled={busy} onClick={applyPricePreview} className="btn">Apply price change</button>
            </div>
          </div>
        </div>
      )}

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true" aria-label="Confirm">
          <div className="absolute inset-0 bg-black/40" onClick={() => setConfirm(null)} />
          <div className="relative bg-white rounded-lg p-6 max-w-md w-full mx-4 shadow-xl">
            <h2 className="text-lg font-bold">
              {confirm.action === "delete" && `Delete “${confirm.row.title}”?`}
              {confirm.action === "restore" && `Restore “${confirm.row.title}”?`}
              {confirm.action === "duplicate" && `Duplicate “${confirm.row.title}”?`}
            </h2>
            <p className="text-sm text-[var(--color-text-muted)] mt-2">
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
