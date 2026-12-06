import Link from "next/link";
import { listDiscounts } from "@ecommerce/db/discounts";
import DiscountsTable from "./DiscountsTable";

/** Discounts list (spec §11) — status, type, usage, dates; empty state. */
export default async function AdminDiscountsPage() {
  const discounts = await listDiscounts().catch(() => []);
  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-extrabold">Discounts</h1>
        <Link href="/admin/discounts/new" className="btn !py-2.5">New discount</Link>
      </div>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">
        Percentage, fixed-amount, free-shipping and buy-X-get-Y discounts. Codes are 4–30 letters or digits, unique case-insensitively. Automatic discounts apply without a code.
      </p>
      {discounts.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-8 mt-6 text-center">
          <p className="font-bold">No discounts yet</p>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">Create your first discount — a percentage code, a fixed amount off, free shipping, or buy X get Y. Automatic discounts apply to every matching order without a code.</p>
          <Link href="/admin/discounts/new" className="btn !py-2.5 inline-block mt-4">New discount</Link>
        </div>
      ) : (
        <DiscountsTable
          discounts={discounts.map((d) => ({
            id: d.id,
            code: d.code,
            name: d.name,
            type: d.type,
            scope: d.scope,
            isAutomatic: d.isAutomatic,
            isActive: d.isActive,
            startsAt: d.startsAt?.toISOString() ?? null,
            endsAt: d.endsAt?.toISOString() ?? null,
            usageLimitTotal: d.usageLimitTotal,
            usageCount: d.usageCount,
            orderCount: d.orderCount,
            createdAt: d.createdAt.toISOString(),
          }))}
        />
      )}
    </div>
  );
}
