import Link from "next/link";
import { getSkuCodeSettingsAction } from "@/lib/admin-sku-codes";
import SkuCodesEditor from "./SkuCodesEditor";

/** Item code settings (Phase 5): store short + type → short-code mapping. */
export default async function AdminSkuCodesPage() {
  const res = await getSkuCodeSettingsAction();
  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-extrabold">Item codes</h1>
        <Link href="/admin/imports" className="text-sm underline">Back to Imports</Link>
      </div>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">
        Generated item codes look like <span className="font-mono">RH-TSH-0001</span>: store short, type code, then a number
        that counts up per type. Codes already issued never change — editing the mapping only affects codes generated afterwards.
      </p>
      {!res.ok || !res.settings ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm" role="alert">
          <p className="font-bold">Could not load item code settings</p>
          <p className="text-[var(--color-text-muted)] mt-1">{res.errors?.[0] ?? "Please try again."}</p>
        </div>
      ) : (
        <SkuCodesEditor initial={res.settings} next={res.next ?? []} />
      )}
    </div>
  );
}
