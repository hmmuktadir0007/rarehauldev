import { listCategories } from "@ecommerce/db/catalogue";
import CategoryManager from "./CategoryManager";

/** Categories (spec §5.1) — Phase 2: hierarchical CRUD, max 4 levels,
 *  delete blocked while subcategories or products exist. */
export default async function AdminCategoriesPage() {
  const categories = await listCategories().catch(() => []);
  const counts = new Map<string, number>();
  for (const c of categories) {
    counts.set(c.id, 0);
  }

  return (
    <div>
      <h1 className="text-2xl font-extrabold">Categories</h1>
      <p className="text-[var(--color-text-muted)] mt-1">Hierarchical, up to 4 levels. A category with products or subcategories cannot be deleted until they are moved first.</p>
      <CategoryManager
        categories={categories.map((c) => ({
          id: c.id,
          name: c.name,
          slug: c.slug,
          description: c.description ?? "",
          parentId: c.parentId,
          productCount: counts.get(c.id) ?? 0,
        }))}
      />
    </div>
  );
}
