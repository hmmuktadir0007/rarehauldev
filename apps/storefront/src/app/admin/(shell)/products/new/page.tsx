import { auth } from "@/lib/auth";
import { hasPermission } from "@ecommerce/core/rbac";
import { getSizeCharts, listCategories, listCollections } from "@ecommerce/db/catalogue";
import ProductForm from "./ProductForm";

/** Add product (spec §6.1) — Phase 2: saves to Postgres via server actions. */
export default async function NewProductPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string }).role ?? "Read-only";
  const canPublish = hasPermission(role as never, "products.publish");
  const [categories, sizeCharts, collections] = await Promise.all([
    listCategories().catch(() => []),
    getSizeCharts().catch(() => []),
    listCollections().catch(() => []),
  ]);

  return (
    <div>
      <h1 className="text-2xl font-extrabold">Add product</h1>
      <p className="text-[var(--color-text-muted)] mt-1">Title, media, pricing, options and variants — validated on the client and again on the server, saved to Postgres.</p>
      <ProductForm
        mode="create"
        initial={null}
        categories={categories.map((c) => ({ id: c.id, name: c.name, slug: c.slug, parentId: c.parentId }))}
        sizeCharts={sizeCharts.map((s) => ({ id: s.id, name: s.name }))}
        collections={collections.map((c) => ({ id: c.id, title: c.title, handle: c.handle, kind: c.kind }))}
        canPublish={canPublish}
      />
    </div>
  );
}
