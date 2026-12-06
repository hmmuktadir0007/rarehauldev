import Link from "next/link";
import { notFound } from "next/navigation";
import { getDiscount } from "@ecommerce/db/discounts";
import { listCollections, listProducts } from "@ecommerce/db/catalogue";
import { dhakaToLocalInput } from "@ecommerce/core/time";
import DiscountForm, { type PickerProduct, type PickerCollection } from "../DiscountForm";
import type { DiscountFormInput } from "@/lib/admin-discounts";

export default async function EditDiscountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [discount, { items }, collections] = await Promise.all([
    getDiscount(id),
    listProducts({ pageSize: 500 }).catch(() => ({ items: [], total: 0, page: 1, pageSize: 500, pages: 1 })),
    listCollections().catch(() => []),
  ]);
  if (!discount) notFound();
  const products: PickerProduct[] = items.map((p) => ({
    id: p.id,
    title: p.title,
    variants: p.variants.map((v) => ({
      id: v.id,
      sku: v.sku,
      label: Object.values(v.optionValues as Record<string, string>).join(" / "),
    })),
  }));
  const pickerCollections: PickerCollection[] = collections.map((c) => ({ id: c.id, title: c.title }));
  const initial: DiscountFormInput = {
    id: discount.id,
    code: discount.code ?? "",
    name: discount.name,
    description: discount.description ?? "",
    type: discount.type,
    valuePercent: discount.valueBps != null ? String(discount.valueBps / 100) : "",
    valueAmount: discount.valuePaisa != null ? String(discount.valuePaisa / 100) : "",
    buyQty: discount.buyQty != null ? String(discount.buyQty) : "",
    getQty: discount.getQty != null ? String(discount.getQty) : "",
    scope: discount.scope,
    productIds: discount.productIds,
    collectionIds: discount.collectionIds,
    variantIds: discount.variantIds,
    minSubtotal: discount.minSubtotalPaisa > 0 ? String(discount.minSubtotalPaisa / 100) : "",
    minQuantity: discount.minQuantity > 0 ? String(discount.minQuantity) : "",
    customerGroup: discount.customerGroup,
    firstOrderOnly: discount.firstOrderOnly,
    usageLimitTotal: discount.usageLimitTotal != null ? String(discount.usageLimitTotal) : "",
    usageLimitPerCustomer: discount.usageLimitPerCustomer != null ? String(discount.usageLimitPerCustomer) : "",
    startsAt: dhakaToLocalInput(discount.startsAt),
    endsAt: dhakaToLocalInput(discount.endsAt),
    isAutomatic: discount.isAutomatic,
    isActive: discount.isActive,
  };
  return (
    <div>
      <div className="flex items-center gap-3">
        <Link href="/admin/discounts" className="underline text-sm">← Discounts</Link>
        {discount.usageCount > 0 && (
          <Link href={`/admin/discounts/${discount.id}/usage`} className="underline text-sm">
            View usage ({discount.usageCount})
          </Link>
        )}
      </div>
      <h1 className="text-2xl font-extrabold mt-2">Edit discount — {discount.code ?? discount.name}</h1>
      {discount.usageCount > 0 && (
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Used on {discount.usageCount} order{discount.usageCount === 1 ? "" : "s"} — it cannot be deleted while in use, but its settings can still change.
        </p>
      )}
      <DiscountForm initial={initial} products={products} collections={pickerCollections} />
    </div>
  );
}
