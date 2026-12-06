"use client";
/** Price-range filter (spec §3.4): min/max in BDT; navigates so the URL
 *  reflects the range. Invalid input shows an inline error. */
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useT } from "./LocaleProvider";

export default function PriceFilter({ base, min, max }: { base: string; min?: number; max?: number }) {
  const t = useT();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [minInput, setMinInput] = useState(min !== undefined ? String(min) : "");
  const [maxInput, setMaxInput] = useState(max !== undefined ? String(max) : "");
  const [error, setError] = useState<string | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const parse = (s: string): number | undefined => {
      if (!s.trim()) return undefined;
      const n = Number(s);
      return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
    };
    const lo = parse(minInput);
    const hi = parse(maxInput);
    if ((minInput.trim() && lo === undefined) || (maxInput.trim() && hi === undefined)) {
      setError("Enter whole numbers for the price range.");
      return;
    }
    setError(null);
    const q = new URLSearchParams(searchParams.toString());
    if (lo !== undefined) q.set("min_price", String(lo));
    else q.delete("min_price");
    if (hi !== undefined) q.set("max_price", String(hi));
    else q.delete("max_price");
    const s = q.toString();
    router.push(s ? `${base}?${s}` : base);
  };

  return (
    <form onSubmit={submit} className="mt-2" noValidate>
      <div className="flex items-center gap-2">
        <div>
          <label htmlFor="price-min" className="sr-only">{t("collection.min_price")}</label>
          <input
            id="price-min"
            inputMode="numeric"
            value={minInput}
            onChange={(e) => setMinInput(e.target.value)}
            placeholder={t("collection.min_price")}
            aria-describedby={error ? "price-error" : undefined}
            className="w-24 border border-[var(--color-border)] rounded px-3 py-2 text-sm"
          />
        </div>
        <span aria-hidden="true">–</span>
        <div>
          <label htmlFor="price-max" className="sr-only">{t("collection.max_price")}</label>
          <input
            id="price-max"
            inputMode="numeric"
            value={maxInput}
            onChange={(e) => setMaxInput(e.target.value)}
            placeholder={t("collection.max_price")}
            aria-describedby={error ? "price-error" : undefined}
            className="w-24 border border-[var(--color-border)] rounded px-3 py-2 text-sm"
          />
        </div>
        <button type="submit" className="btn btn--secondary !py-2 !px-4 text-sm">{t("collection.apply")}</button>
      </div>
      {error && <p id="price-error" role="alert" className="text-sm text-[var(--color-sale)] mt-1">{error}</p>}
    </form>
  );
}
