"use client";
/** Item code mapping editor (Phase 5): store short + type → code table. */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { suggestTypeCode } from "@ecommerce/core/skucodes";
import { saveSkuCodeSettingsAction, type SkuActionResult } from "@/lib/admin-sku-codes";
import type { SkuCodeSettings } from "@ecommerce/db/skucodes";

const inputCls = "w-full border border-[#E5E5E5] rounded px-2 py-1.5 text-sm";

export default function SkuCodesEditor({
  initial,
  next,
}: {
  initial: SkuCodeSettings;
  next: Array<{ prefix: string; nextNumber: number; nextSku: string }>;
}) {
  const router = useRouter();
  const [storeShort, setStoreShort] = useState(initial.storeShort);
  const [rows, setRows] = useState<Array<{ name: string; code: string }>>(
    initial.typeCodes.map((t) => ({ ...t })),
  );
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);

  const nextFor = (code: string) => next.find((n) => n.prefix === `${storeShort.trim().toUpperCase()}-${code.trim().toUpperCase()}`);

  const save = async () => {
    setSaving(true);
    setErrors([]);
    setSaved(false);
    const res: SkuActionResult = await saveSkuCodeSettingsAction({
      storeShort: storeShort.trim().toUpperCase(),
      typeCodes: rows.map((r) => ({ name: r.name.trim(), code: r.code.trim().toUpperCase() })),
    });
    setSaving(false);
    if (!res.ok) {
      setErrors(res.errors ?? ["Could not save."]);
      return;
    }
    setSaved(true);
    router.refresh();
  };

  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 space-y-5">
      <div className="max-w-xs">
        <label htmlFor="sku-store-short" className="block text-sm font-bold mb-1">Store short</label>
        <input id="sku-store-short" value={storeShort} maxLength={4}
          onChange={(e) => setStoreShort(e.target.value.toUpperCase())} className={`${inputCls} font-mono uppercase`} />
        <p className="text-xs text-[var(--color-text-muted)] mt-1">2–4 uppercase letters. Used in every generated code (e.g. RH in RH-TSH-0001).</p>
      </div>

      <div>
        <p className="text-sm font-bold mb-2">Type codes</p>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[var(--color-text-muted)] border-b border-[#E5E5E5]">
              <th className="py-2 pr-2 font-semibold">Product type</th>
              <th className="py-2 pr-2 font-semibold">Code</th>
              <th className="py-2 pr-2 font-semibold">Next code</th>
              <th className="py-2" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className="border-b border-[#F0F0F0]">
                <td className="py-2 pr-2">
                  <input value={row.name} aria-label={`Type name ${i + 1}`}
                    onChange={(e) => {
                      const name = e.target.value;
                      setRows((prev) => prev.map((r, j) => {
                        if (j !== i) return r;
                        // Auto-suggest the code from the name while the code
                        // field is still empty; the admin can override it.
                        const taken = prev.filter((_, k) => k !== j).map((x) => x.code);
                        const code = r.code.trim() === "" ? suggestTypeCode(name, taken) : r.code;
                        return { ...r, name, code };
                      }));
                    }}
                    className={inputCls} placeholder="e.g. T-Shirt" />
                </td>
                <td className="py-2 pr-2">
                  <input value={row.code} aria-label={`Code for ${row.name || `row ${i + 1}`}`} maxLength={4}
                    onChange={(e) => setRows((prev) => prev.map((r, j) => (j === i ? { ...r, code: e.target.value.toUpperCase() } : r)))}
                    className={`${inputCls} font-mono uppercase w-24`} placeholder="TSH" />
                </td>
                <td className="py-2 pr-2 font-mono text-xs">{nextFor(row.code)?.nextSku ?? "—"}</td>
                <td className="py-2 text-right">
                  <button type="button"
                    onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
                    aria-label={`Remove ${row.name || `row ${i + 1}`}`} className="text-[#D30005] px-1">×</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button"
          onClick={() => setRows((prev) => [...prev, { name: "", code: "" }])}
          className="btn btn--secondary !py-1.5 mt-3">Add type</button>
        <p className="text-xs text-[var(--color-text-muted)] mt-2">
          Codes are uppercase letters only, 2–4 characters, and must be unique. A type with no code here yet gets an
          auto-suggested one (first consonants of its name) the first time a code is generated for it — edit it here to override.
        </p>
      </div>

      {errors.length > 0 && (
        <div className="text-sm text-[#D30005]" role="alert">
          {errors.map((e, i) => <p key={i}>{e}</p>)}
        </div>
      )}
      {saved && <p className="text-sm text-green-700" role="status">Saved. New codes will use the updated mapping; codes already issued are unchanged.</p>}
      <div>
        <button type="button" onClick={save} disabled={saving} className="btn !py-2.5 disabled:opacity-50">
          {saving ? "Saving…" : "Save item code settings"}
        </button>
      </div>
    </div>
  );
}
