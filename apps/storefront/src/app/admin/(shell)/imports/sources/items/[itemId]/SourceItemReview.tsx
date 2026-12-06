"use client";
/**
 * Review-queue item detail (spec §8.3–§8.5): title, description (with
 * machine-translation badge + human confirm), images, variant grid
 * with the full per-variant price breakdown, size-chart mapping,
 * unmapped attribute values (with a mapping action), field-level diff
 * on re-import, duplicate resolution, and publishing behind the
 * rights-confirmation tick. A live product's price never changes
 * without approval here — resolving "prices" is the approval, unless
 * the product has auto-sync prices enabled (shown when it applies).
 */
import { useState } from "react";
import Link from "next/link";
import { adapterLabel, formatBdt, onDuplicateLabel, sourceItemStatusLabel } from "@/lib/source-import-ui";
import { StatusBadge } from "../../../ImportBits";
import type { SourceImportItemView } from "@/lib/admin-source-imports";

function bdtInput(paisa: number): string {
  return (paisa / 100).toFixed(2);
}

function parseBdtToPaisa(text: string): number | null {
  const cleaned = text.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, frac = ""] = cleaned.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

function diffValue(field: string, value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (field.endsWith(":price") && typeof value === "number") return formatBdt(value);
  if (field.endsWith(":stock") && typeof value === "number") return String(value);
  return String(value);
}

export default function SourceItemReview({
  initialItem,
  sizeCharts,
  autoSyncPrices,
  translationConnected,
  canRun,
  jobId,
}: {
  initialItem: SourceImportItemView;
  sizeCharts: Array<{ id: string; name: string }>;
  autoSyncPrices: boolean;
  translationConnected: boolean;
  canRun: boolean;
  jobId: string | null;
}) {
  const [item, setItem] = useState(initialItem);
  const [title, setTitle] = useState(item.draft?.title ?? "");
  const [description, setDescription] = useState(item.draft?.description ?? "");
  const [prices, setPrices] = useState<Record<string, string>>(
    Object.fromEntries((item.draft?.variants ?? []).map((v) => [v.sku, bdtInput(v.finalPaisa)])),
  );
  const [stocks, setStocks] = useState<Record<string, string>>(
    Object.fromEntries((item.draft?.variants ?? []).map((v) => [v.sku, String(v.stock)])),
  );
  const [sizeChartId, setSizeChartId] = useState<string>(item.draft?.sizeChartId ?? "");
  const [rights, setRights] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const draft = item.draft;
  const needsPrice = item.status === "needs_review" && !item.product;
  const priceDiffs = (item.diff ?? []).filter((d) => d.field.endsWith(":price"));
  const hasPriceChange = item.priceAlert || priceDiffs.length > 0;

  async function refresh() {
    const res = await fetch(`/api/admin/sources/items/${item.id}`);
    if (res.ok) {
      const data = await res.json();
      setItem(data.item);
      setTitle(data.item.draft?.title ?? "");
      setDescription(data.item.draft?.description ?? "");
      setPrices(Object.fromEntries((data.item.draft?.variants ?? []).map((v: { sku: string; finalPaisa: number }) => [v.sku, bdtInput(v.finalPaisa)])));
      setStocks(Object.fromEntries((data.item.draft?.variants ?? []).map((v: { sku: string; stock: number }) => [v.sku, String(v.stock)])));
      setSizeChartId(data.item.draft?.sizeChartId ?? "");
    }
  }

  async function post(path: string, body?: unknown) {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { ok: res.ok, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  }

  async function saveDraft() {
    setErrors([]);
    setNotice(null);
    const pricePaisa: Record<string, number> = {};
    for (const [sku, text] of Object.entries(prices)) {
      const paisa = parseBdtToPaisa(text);
      if (paisa === null) {
        setErrors([`Price for SKU "${sku}" is not a valid amount (e.g. 1259.00).`]);
        return;
      }
      pricePaisa[sku] = paisa;
    }
    const variants = Object.entries(stocks).map(([sku, text]) => {
      const stock = Number(text);
      return { sku, stock: Number.isInteger(stock) && stock >= 0 ? stock : 0 };
    });
    setBusy("save");
    const res = await fetch(`/api/admin/sources/items/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, description, prices: pricePaisa, variants, sizeChartId: sizeChartId || null }),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    setBusy(null);
    if (!res.ok) {
      setErrors([String(json.error ?? "Could not save the draft.")]);
      return;
    }
    setNotice(String(json.message ?? "Draft saved."));
    await refresh();
  }

  async function publish() {
    setErrors([]);
    if (!rights) {
      setErrors(["Tick 'I have the rights to publish these images and text' before publishing."]);
      return;
    }
    setBusy("publish");
    const { ok, json } = await post(`/api/admin/sources/items/${item.id}/publish`, { rightsConfirmed: true });
    setBusy(null);
    if (!ok) {
      setErrors([String(json.error ?? "Publish failed.")]);
      return;
    }
    setNotice("Product published.");
    await refresh();
  }

  async function resolve(choice: "prices" | "everything" | "skip") {
    setErrors([]);
    setBusy(`resolve-${choice}`);
    const { ok, json } = await post(`/api/admin/sources/items/${item.id}/resolve-duplicate`, { choice });
    setBusy(null);
    if (!ok) {
      setErrors([String(json.error ?? "Could not resolve the duplicate.")]);
      return;
    }
    setNotice(String(json.message ?? "Duplicate resolved."));
    await refresh();
  }

  async function confirmTranslation() {
    setBusy("translate");
    const { ok, json } = await post(`/api/admin/sources/items/${item.id}/confirm-translation`);
    setBusy(null);
    if (!ok) setErrors([String(json.error ?? "Could not confirm the translation.")]);
    else {
      setNotice("Translation confirmed as reviewed.");
      await refresh();
    }
  }

  return (
    <div className="space-y-6">
      {errors.length > 0 && (
        <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 text-sm">
          {errors.map((e) => (
            <p key={e}>{e}</p>
          ))}
        </div>
      )}
      {notice && (
        <div role="status" className="bg-[#007D48]/5 border border-[#007D48] rounded p-3 text-sm">{notice}</div>
      )}

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <div className="flex items-center gap-3 flex-wrap">
          <StatusBadge status={item.status} />
          <span className="text-sm text-[var(--color-text-muted)]">Adapter: {adapterLabel(item.adapterId)}</span>
          {item.product && (
            <span className="text-sm text-[var(--color-text-muted)]">
              Product: <Link href={`/products/${item.product.handle}`} className="underline">{item.product.handle}</Link> ({item.product.status})
            </span>
          )}
        </div>
        {item.reason && <p className="text-sm mt-3">{item.reason}</p>}
        {item.retryCount > 0 && (
          <p className="text-sm text-[var(--color-text-muted)] mt-1">Retries used: {item.retryCount}/3{item.nextRetryAt ? ` · next retry at ${item.nextRetryAt}` : ""}</p>
        )}
        {hasPriceChange && item.status === "needs_review" && (
          <div role="alert" className="bg-[#FFB703]/10 border border-[#FFB703]/40 rounded p-3 mt-3 text-sm">
            <strong>Price changed on re-import.</strong> The live product&apos;s price has <strong>not</strong> changed —
            it only changes when you approve it below ({onDuplicateLabel("prices")}), unless this product has
            auto-sync prices enabled.
          </div>
        )}
        {autoSyncPrices && (
          <p className="text-sm mt-3 bg-[#0E7C7B]/5 border border-[#0E7C7B]/30 rounded p-3">
            Auto-sync prices is <strong>ON</strong> for this product — future re-imports apply price and stock
            changes automatically, and record a price alert.
          </p>
        )}
        {needsPrice && (
          <div role="alert" className="bg-[#FFB703]/10 border border-[#FFB703]/40 rounded p-3 mt-3 text-sm">
            <strong>No price from the source.</strong> Enter a price for every variant below and save — saving
            creates the draft product so it can be reviewed and published.
          </div>
        )}
      </div>

      {item.diff && item.diff.length > 0 && (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
          <h2 className="font-bold">What changed on re-import</h2>
          <table className="w-full text-sm mt-3">
            <thead>
              <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                <th className="p-2">Field</th>
                <th className="p-2">Live now</th>
                <th className="p-2">From the source</th>
              </tr>
            </thead>
            <tbody>
              {item.diff.map((d, i) => (
                <tr key={`${d.field}-${i}`} className="border-b border-[#E5E5E5] last:border-0">
                  <td className="p-2 font-mono text-xs">{d.field}</td>
                  <td className="p-2">{diffValue(d.field, d.old)}</td>
                  <td className="p-2 font-semibold">{diffValue(d.field, d.new)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!draft ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 text-sm">
          <p>This item has not been fetched yet — there is no draft to review. Check the job detail for its status.</p>
        </div>
      ) : (
        <>
          <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 space-y-4">
            <h2 className="font-bold">Review</h2>
            <div>
              <label htmlFor="review-title" className="block font-semibold text-sm mb-1">Title</label>
              <input
                id="review-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={!canRun}
                className="w-full border border-[#E5E5E5] rounded px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor="review-description" className="block font-semibold text-sm mb-1">
                Description
                {draft.machineTranslated && (
                  <span className="ml-2 px-2 py-0.5 rounded-full text-xs font-bold bg-[#FFB703]/15 text-[#7A5B00]">
                    Machine translated — review
                  </span>
                )}
              </label>
              <textarea
                id="review-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={!canRun}
                rows={5}
                className="w-full border border-[#E5E5E5] rounded px-3 py-2"
              />
              {!translationConnected && (
                <p className="text-sm text-[var(--color-text-muted)] mt-1">
                  Translation is not connected — this text is shown exactly as imported. No machine translation
                  has been applied.
                </p>
              )}
              {draft.machineTranslated && canRun && (
                <button type="button" className="btn btn--secondary !py-2 mt-2" disabled={busy === "translate"} onClick={confirmTranslation}>
                  {busy === "translate" ? "Confirming…" : "I have reviewed this translation"}
                </button>
              )}
            </div>
            <div>
              <label htmlFor="review-size-chart" className="block font-semibold text-sm mb-1">Size chart</label>
              <select
                id="review-size-chart"
                value={sizeChartId}
                onChange={(e) => setSizeChartId(e.target.value)}
                disabled={!canRun}
                className="border border-[#E5E5E5] rounded px-3 py-2 bg-white"
              >
                <option value="">No size chart</option>
                {sizeCharts.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>

            {draft.unmapped.length > 0 && (
              <div className="bg-[#FFB703]/10 border border-[#FFB703]/40 rounded p-3 text-sm">
                <p className="font-semibold">Unmapped attribute values — flagged, not guessed:</p>
                <ul className="mt-1 space-y-1">
                  {draft.unmapped.map((u, i) => (
                    <li key={`${u.attribute}-${u.value}-${i}`}>
                      {u.attribute}: “{u.value}” —{" "}
                      <Link
                        href={`/admin/imports/sources/mappings?adapter=${encodeURIComponent(item.adapterId)}&attribute=${encodeURIComponent(u.attribute)}&value=${encodeURIComponent(u.value)}`}
                        className="underline font-semibold"
                      >
                        Add a mapping
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {draft.images.length > 0 && (
              <div>
                <p className="font-semibold text-sm mb-2">Images ({draft.images.length})</p>
                <ul className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {draft.images.map((img, i) => (
                    <li key={`${img.url}-${i}`} className="border border-[#E5E5E5] rounded overflow-hidden">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={img.url} alt={img.altText} className="w-full aspect-square object-cover" loading="lazy" />
                      <p className="text-xs p-2 break-all">{img.altText}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
            <h2 className="font-bold">Variants &amp; prices</h2>
            <p className="text-sm mt-1 bg-[#FFB703]/10 border border-[#FFB703]/40 rounded p-3">
              Shipping and customs costs are <strong>not</strong> included in these prices unless entered manually.
              Final price = converted price × (1 + markup%) + fixed fee, rounded by the import rounding rule
              (default: round up to the nearest ৳10, ending in 9 — e.g. ৳1,250 becomes ৳1,259).
            </p>
            <div className="overflow-x-auto mt-3">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                    <th className="p-2">Variant</th>
                    <th className="p-2">Source price</th>
                    <th className="p-2">Rate</th>
                    <th className="p-2">Converted</th>
                    <th className="p-2">Markup / fee</th>
                    <th className="p-2">Final price (BDT)</th>
                    <th className="p-2">Stock</th>
                    <th className="p-2">Weight</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.variants.map((v) => (
                    <tr key={v.sku} className="border-b border-[#E5E5E5] last:border-0 align-top">
                      <td className="p-2">
                        <span className="font-mono text-xs block">{v.sku}</span>
                        <span className="text-[var(--color-text-muted)] text-xs">
                          {Object.entries(v.optionValues).map(([k, val]) => `${k}: ${val}`).join(" · ") || "No options"}
                        </span>
                      </td>
                      <td className="p-2">
                        {v.sourcePriceMinor === null ? (
                          <span className="text-[#D30005] font-semibold">No price from source</span>
                        ) : (
                          <>
                            {(v.sourcePriceMinor / 100).toLocaleString("en-GB", { minimumFractionDigits: 2 })} {v.sourceCurrency}
                          </>
                        )}
                      </td>
                      <td className="p-2">
                        {v.rate === null ? "—" : `${v.rate}${v.rateDate ? ` (${v.rateDate})` : ""}`}
                      </td>
                      <td className="p-2">{v.convertedPaisa === null ? "—" : formatBdt(v.convertedPaisa)}</td>
                      <td className="p-2">
                        {v.markupPct}% + {formatBdt(v.fixedFeePaisa)}
                      </td>
                      <td className="p-2">
                        <input
                          aria-label={`Final price in BDT for ${v.sku}`}
                          value={prices[v.sku] ?? ""}
                          onChange={(e) => setPrices((prev) => ({ ...prev, [v.sku]: e.target.value }))}
                          disabled={!canRun}
                          inputMode="decimal"
                          className="w-28 border border-[#E5E5E5] rounded px-2 py-1"
                        />
                        <span className="block text-xs text-[var(--color-text-muted)] mt-1">Calculated: {formatBdt(v.finalPaisa)}</span>
                      </td>
                      <td className="p-2">
                        <input
                          aria-label={`Stock for ${v.sku}`}
                          value={stocks[v.sku] ?? ""}
                          onChange={(e) => setStocks((prev) => ({ ...prev, [v.sku]: e.target.value }))}
                          disabled={!canRun}
                          inputMode="numeric"
                          className="w-20 border border-[#E5E5E5] rounded px-2 py-1"
                        />
                      </td>
                      <td className="p-2">
                        {v.weightGrams} g
                        {v.weightDefaulted && (
                          <span className="block text-xs text-[#7A5B00]">100 g default — the source gave no weight. Check it before publishing.</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {canRun && (
              <button type="button" className="btn btn--secondary mt-4 !py-2" disabled={busy === "save"} onClick={saveDraft}>
                {busy === "save" ? "Saving…" : "Save draft"}
              </button>
            )}
          </div>

          {item.status === "needs_review" && item.product && canRun && (
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
              <h2 className="font-bold">Duplicate — choose what to update</h2>
              <p className="text-sm text-[var(--color-text-muted)] mt-1">
                This product already exists in the store. The live price does not change until you choose.
              </p>
              <div className="flex gap-2 mt-3 flex-wrap">
                <button type="button" className="btn !py-2" disabled={busy === "resolve-prices"} onClick={() => resolve("prices")}>
                  {busy === "resolve-prices" ? "Applying…" : "Update prices and stock only"}
                </button>
                <button type="button" className="btn btn--secondary !py-2" disabled={busy === "resolve-everything"} onClick={() => resolve("everything")}>
                  {busy === "resolve-everything" ? "Applying…" : "Update everything"}
                </button>
                <button type="button" className="btn btn--secondary !py-2" disabled={busy === "resolve-skip"} onClick={() => resolve("skip")}>
                  {busy === "resolve-skip" ? "Skipping…" : "Skip"}
                </button>
              </div>
            </div>
          )}

          {item.status === "imported" && canRun && (
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
              <h2 className="font-bold">Publish</h2>
              <p className="text-sm text-[var(--color-text-muted)] mt-1">
                Publishing makes the draft product live on the storefront. Imported images and descriptions are
                only published once you confirm you have the rights to them.
              </p>
              <label className="flex gap-2 items-start mt-3 text-sm">
                <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} className="mt-1" />
                <span>I have the rights to publish these images and text</span>
              </label>
              <button type="button" className="btn mt-3" disabled={busy === "publish"} onClick={publish}>
                {busy === "publish" ? "Publishing…" : "Publish product"}
              </button>
            </div>
          )}

          {item.status === "published" && item.product && (
            <div className="bg-[#007D48]/5 border border-[#007D48] rounded-lg p-5 text-sm">
              Published. <Link href={`/products/${item.product.handle}`} className="underline font-semibold">View it on the storefront</Link>.
            </div>
          )}
        </>
      )}

      <p className="text-sm text-[var(--color-text-muted)]">
        <Link href={jobId ? `/admin/imports/sources/${jobId}` : "/admin/imports/sources"} className="underline">← Back to the job</Link>
        {" · "}Source item status: {sourceItemStatusLabel(item.status)}
      </p>
    </div>
  );
}
