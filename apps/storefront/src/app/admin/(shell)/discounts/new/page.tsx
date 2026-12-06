import Link from "next/link";
import { listCollections, listProducts } from "@ecommerce/db/catalogue";
import DiscountForm, { type PickerProduct, type PickerCollection } from "../DiscountForm";

async function pickerData(): Promise<{ products: PickerProduct[]; collections: PickerCollection[] }> {
  const [{ items }, collections] = await Promise.all([
    listProducts({ pageSize: 500 }).catch(() => ({ items: [], total: 0, page: 1, pageSize: 500, pages: 1 })),
    listCollections().catch(() => []),
  ]);
  return {
    products: items.map((p) => ({
      id: p.id,
      title: p.title,
      variants: p.variants.map((v) => ({
        id: v.id,
        sku: v.sku,
        label: Object.values(v.optionValues as Record<string, string>).join(" / "),
      })),
    })),
    collections: collections.map((c) => ({ id: c.id, title: c.title })),
  };
}

export default async function NewDiscountPage() {
  const { products, collections } = await pickerData();
  return (
    <div>
      <div className="flex items-center gap-3">
        <Link href="/admin/discounts" className="underline text-sm">← Discounts</Link>
      </div>
      <h1 className="text-2xl font-extrabold mt-2">New discount</h1>
      <DiscountForm initial={null} products={products} collections={collections} />
    </div>
  );
}
