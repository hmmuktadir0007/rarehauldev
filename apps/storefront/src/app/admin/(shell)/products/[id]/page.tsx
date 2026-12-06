import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { hasPermission } from "@ecommerce/core/rbac";
import { getProductForEdit, getSizeCharts, listCategories, listCollections } from "@ecommerce/db/catalogue";
import ProductForm, { type InitialProduct } from "../new/ProductForm";

/** Edit product (spec §6.1) — loads the DB product + version for optimistic locking. */
export default async function EditProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await auth();
  const role = (session?.user as unknown as { role?: string }).role ?? "Read-only";
  const canPublish = hasPermission(role as never, "products.publish");

  const product = await getProductForEdit(id).catch(() => null);
  if (!product || product.isDeleted) notFound();

  const [categories, sizeCharts, collections] = await Promise.all([
    listCategories().catch(() => []),
    getSizeCharts().catch(() => []),
    listCollections().catch(() => []),
  ]);

  const manualIds = collections
    .filter((c) => c.kind === "manual" && c.productIds.includes(product.id))
    .map((c) => c.id);

  const initial: InitialProduct = {
    id: product.id,
    version: product.version,
    title: product.title,
    handle: product.handle,
    description: product.description,
    status: product.status,
    brand: product.brand ?? "",
    vendor: product.vendor ?? "",
    productType: product.productType ?? "",
    tags: product.tags,
    gender: product.gender ?? "unisex",
    ageGroup: product.ageGroup ?? "",
    categoryId: product.categoryId,
    sizeChartId: product.sizeChartId,
    optionNames: product.optionNames,
    optionValues: (product.optionValues ?? {}) as InitialProduct["optionValues"],
    seoTitle: product.seoTitle ?? "",
    seoDescription: product.seoDescription ?? "",
    hsCode: product.hsCode ?? "",
    scheduledPublishAt: product.scheduledPublishAt ? product.scheduledPublishAt.toISOString() : null,
    collectionIds: manualIds,
    variants: product.variants.map((v) => ({
      id: v.id,
      variantKey: v.variantKey,
      optionValues: (v.optionValues ?? {}) as Record<string, string>,
      sku: v.sku,
      pricePaisa: v.pricePaisa,
      compareAtPaisa: v.compareAtPaisa,
      barcode: v.barcode,
      weightGrams: v.weightGrams,
      lengthCm: v.lengthCm,
      widthCm: v.widthCm,
      heightCm: v.heightCm,
      stock: v.inventory.reduce((n, l) => n + l.onHand, 0),
      status: v.status,
    })),
    images: product.images.map((img) => ({
      id: img.id,
      url: img.url,
      altText: img.altText,
      width: img.width,
      height: img.height,
      fileSize: img.fileSize,
      sortOrder: img.sortOrder,
    })),
  };

  return (
    <div>
      <h1 className="text-2xl font-extrabold">Edit product</h1>
      <p className="text-[var(--color-text-muted)] mt-1">
        {product.title} · version {product.version} · last updated{" "}
        {new Date(product.updatedAt).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })} (Asia/Dhaka)
      </p>
      <ProductForm
        mode="edit"
        initial={initial}
        categories={categories.map((c) => ({ id: c.id, name: c.name, slug: c.slug, parentId: c.parentId }))}
        sizeCharts={sizeCharts.map((s) => ({ id: s.id, name: s.name }))}
        collections={collections.map((c) => ({ id: c.id, title: c.title, handle: c.handle, kind: c.kind }))}
        canPublish={canPublish}
      />
    </div>
  );
}
