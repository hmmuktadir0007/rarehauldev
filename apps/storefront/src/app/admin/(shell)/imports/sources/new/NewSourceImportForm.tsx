"use client";
/**
 * New source import form (spec §8.3). Paste product URLs or IDs (one
 * per line, up to 100) or upload a file of links, pick the adapter
 * (auto-detected from the URL, shown live), and choose the duplicate
 * rule up front. Manual paste takes pasted JSON or CSV instead.
 *
 * Credential-gated adapters (Amazon SP-API, 1688) are never presented
 * as working without credentials: the form shows their configured
 * state and links to Import sources settings.
 */
import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ADAPTERS,
  adapterMeta,
  detectAdapterForRef,
  onDuplicateLabel,
  parseRefs,
  type OnDuplicate,
  type SourceAdapterId,
} from "@/lib/source-import-ui";
import { createSourceImportJobAction } from "@/lib/admin-source-imports";

const PASTE_EXAMPLE = `{
  "title": "Classic Cotton Tee",
  "description": "Soft cotton tee.",
  "variants": [
    { "sku": "SRC-TEE-M", "optionValues": { "Size": "M" }, "price": 12.50, "sourceCurrency": "USD", "stock": 10 }
  ]
}`;

export default function NewSourceImportForm({
  defaultAdapter,
  credentialStatuses,
}: {
  defaultAdapter: string;
  credentialStatuses: Array<{ adapterId: string; configured: boolean; masked?: string }>;
}) {
  const router = useRouter();
  const [adapter, setAdapter] = useState<SourceAdapterId>(
    (ADAPTERS.some((a) => a.id === defaultAdapter) ? defaultAdapter : "manual-paste") as SourceAdapterId,
  );
  const [refsText, setRefsText] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [onDuplicate, setOnDuplicate] = useState<OnDuplicate>("skip");
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const refs = useMemo(() => parseRefs(refsText), [refsText]);
  const detected = useMemo(
    () =>
      refs.slice(0, 5).map((ref) => ({ ref, adapter: detectAdapterForRef(ref) })),
    [refs],
  );
  const meta = adapterMeta(adapter);
  const cred = credentialStatuses.find((c) => c.adapterId === adapter);
  const isPaste = adapter === "manual-paste";
  const isCsvAdapter = adapter === "manual-csv";
  const sheinRefs = detected.filter((d) => /shein\.com/i.test(d.ref));

  function loadFile(file: File | undefined) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? "");
      if (isPaste) setPasteText((prev) => (prev ? `${prev}\n${text}` : text));
      else setRefsText((prev) => (prev ? `${prev}\n${text}` : text));
    };
    reader.readAsText(file);
  }

  async function submit() {
    setErrors([]);
    if (isCsvAdapter) {
      setErrors(["CSV files go through the bulk upload flow — use New import on the Imports page instead."]);
      return;
    }
    let jobRefs: string[];
    if (isPaste) {
      if (!pasteText.trim()) {
        setErrors(["Paste the product data first — JSON or CSV."]);
        return;
      }
      jobRefs = [`manual:${pasteText.trim()}`];
    } else {
      if (refs.length === 0) {
        setErrors(["Paste at least one product URL or ID."]);
        return;
      }
      if (refs.length > 100) {
        setErrors([`Too many references: ${refs.length} given, at most 100 per batch. Split the list and import it in parts.`]);
        return;
      }
      jobRefs = refs;
    }
    setBusy(true);
    const result = await createSourceImportJobAction({ adapterId: adapter, refs: jobRefs, onDuplicate });
    setBusy(false);
    if (!result.ok || !result.jobId) {
      setErrors(result.errors ?? ["Could not create the import job."]);
      return;
    }
    router.push(`/admin/imports/sources/${result.jobId}`);
  }

  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 space-y-6">
      {errors.length > 0 && (
        <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 text-sm">
          {errors.map((e) => (
            <p key={e}>{e}</p>
          ))}
        </div>
      )}

      <div>
        <label htmlFor="source-adapter" className="block font-semibold text-sm mb-1">Source adapter</label>
        <select
          id="source-adapter"
          value={adapter}
          onChange={(e) => setAdapter(e.target.value as SourceAdapterId)}
          className="border border-[#E5E5E5] rounded px-3 py-2 bg-white w-full max-w-md"
        >
          {ADAPTERS.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label} — {a.statusLine}
            </option>
          ))}
        </select>
        {meta && <p className="text-sm text-[var(--color-text-muted)] mt-2">{meta.note}</p>}
        {cred && !cred.configured && (
          <p className="text-sm mt-2 bg-[#FFB703]/10 border border-[#FFB703]/40 rounded p-3">
            Credentials not configured — this adapter cannot fetch anything yet.{" "}
            <Link href="/admin/imports/sources/settings" className="underline font-semibold">Add them in Import sources settings</Link>.
          </p>
        )}
        {cred?.configured && (
          <p className="text-sm mt-2 text-[#007D48]">Credentials configured ({cred.masked ?? "stored"}). The adapter can fetch with the store&apos;s own credentials.</p>
        )}
      </div>

      {isPaste ? (
        <div>
          <label htmlFor="paste-data" className="block font-semibold text-sm mb-1">Pasted product data</label>
          <p className="text-sm text-[var(--color-text-muted)] mb-2">
            Paste one product as JSON (title, description, variants with SKU, price and stock) or as CSV using
            the bulk-upload columns. Prices in JSON are taken in the currency named on each variant
            (<code>sourceCurrency</code>, e.g. USD) and converted with the exchange rate from Import sources settings.
            For a whole CSV file of products, use the{" "}
            <Link href="/admin/imports/new" className="underline">bulk upload</Link> instead.
          </p>
          <textarea
            id="paste-data"
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={10}
            placeholder={PASTE_EXAMPLE}
            className="w-full border border-[#E5E5E5] rounded p-3 font-mono text-sm"
          />
          <p className="text-sm text-[var(--color-text-muted)] mt-1">
            JSON fields: <code>title</code> (required), <code>description</code>,{" "}
            <code>variants[].sku</code>, <code>variants[].optionValues</code>, <code>variants[].price</code> (major units),{" "}
            <code>variants[].sourceCurrency</code> (per variant, e.g. USD — converted with the exchange rate from
            Import sources settings), <code>variants[].stock</code>, <code>images[].url</code>. CSV uses the same 25 columns as the bulk upload template.
          </p>
        </div>
      ) : (
        <div>
          <label htmlFor="source-refs" className="block font-semibold text-sm mb-1">
            Product URLs or IDs — one per line, up to 100
          </label>
          <textarea
            id="source-refs"
            value={refsText}
            onChange={(e) => setRefsText(e.target.value)}
            rows={8}
            placeholder={"https://example.com/products/classic-tee\nB0EXAMPLE12"}
            className="w-full border border-[#E5E5E5] rounded p-3 font-mono text-sm"
          />
          <div className="flex items-center gap-3 mt-2 flex-wrap">
            <input
              ref={fileRef}
              type="file"
              accept=".txt,.csv"
              className="hidden"
              onChange={(e) => loadFile(e.target.files?.[0])}
            />
            <button type="button" className="btn btn--secondary !py-2" onClick={() => fileRef.current?.click()}>
              Upload a file of links (.txt / .csv)
            </button>
            <span className="text-sm text-[var(--color-text-muted)]">{refs.length} reference{refs.length === 1 ? "" : "s"}</span>
          </div>
          {detected.length > 0 && (
            <ul className="text-sm mt-3 space-y-1">
              {detected.map((d) => (
                <li key={d.ref} className="text-[var(--color-text-muted)]">
                  <span className="font-mono text-xs break-all">{d.ref.length > 80 ? `${d.ref.slice(0, 80)}…` : d.ref}</span>
                  {" → "}Detected: <strong className="text-[#111]">{adapterMeta(d.adapter)?.label ?? d.adapter}</strong>
                  {d.adapter !== adapter && (
                    <span className="text-[#D30005]"> (differs from the selected adapter — the selected adapter will be used)</span>
                  )}
                </li>
              ))}
              {refs.length > 5 && <li className="text-[var(--color-text-muted)]">…and {refs.length - 5} more</li>}
            </ul>
          )}
          {sheinRefs.length > 0 && (
            <p role="alert" className="text-sm mt-3 bg-[#D30005]/5 border border-[#D30005] rounded p-3">
              Shein has no public API and the server must not scrape it — those links will be refused. Import Shein
              products manually instead (paste the data you already have).
            </p>
          )}
          {isCsvAdapter && (
            <p className="text-sm mt-3 bg-[#FFB703]/10 border border-[#FFB703]/40 rounded p-3">
              CSV files go through the bulk upload flow.{" "}
              <Link href="/admin/imports/new" className="underline font-semibold">Open the bulk upload</Link>.
            </p>
          )}
        </div>
      )}

      <fieldset>
        <legend className="font-semibold text-sm mb-2">When a product already exists</legend>
        <div className="space-y-2 text-sm">
          {(["prices", "everything", "skip"] as OnDuplicate[]).map((value) => (
            <label key={value} className="flex gap-2 items-start border border-[#E5E5E5] rounded p-3 cursor-pointer">
              <input
                type="radio"
                name="onDuplicate"
                value={value}
                checked={onDuplicate === value}
                onChange={() => setOnDuplicate(value)}
                className="mt-1"
              />
              <span>
                <span className="font-semibold block">{onDuplicateLabel(value)}</span>
                <span className="text-[var(--color-text-muted)]">
                  {value === "prices"
                    ? "Only the price and stock change on the live product — never without your approval on the review screen."
                    : value === "everything"
                      ? "Title, description, prices, stock and new images are replaced from the source."
                      : "Products that already exist are left untouched."}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="flex gap-3 flex-wrap">
        <button type="button" className="btn" disabled={busy} onClick={submit}>
          {busy ? "Starting import…" : isPaste ? "Import pasted product" : `Start import (${refs.length} ref${refs.length === 1 ? "" : "s"})`}
        </button>
        <Link href="/admin/imports/sources" className="btn btn--secondary">Cancel</Link>
      </div>
      <p className="text-sm text-[var(--color-text-muted)]">
        Imports are fetched in the background (at most 1 request every 3 seconds per domain) and land as drafts
        in the review queue — nothing is published automatically.
      </p>
    </div>
  );
}
