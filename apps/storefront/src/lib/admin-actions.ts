"use server";
/**
 * Admin server actions (Phase 2, spec §6.1/§9). Every action authenticates
 * via Auth.js and enforces RBAC server-side before touching the catalogue
 * service; the service writes the audit entries. Errors are returned as
 * data (never thrown to the client) so the form can show inline errors
 * and keep the user's edits — including on optimistic-lock conflicts.
 */
import { revalidatePath } from "next/cache";
import { hasPermission, type Permission, type Role } from "@ecommerce/core/rbac";
import { getEffectivePermissions } from "@ecommerce/db/staff";
import { type StockAdjustReason } from "@ecommerce/core/inventory";
import {
  adjustInventory,
  bulkProducts,
  CatalogueValidationError,
  createCategory,
  createCollection,
  createProduct,
  deleteCategory,
  deleteCollection,
  deleteProduct,
  duplicateProduct,
  getDefaultLocation,
  listCollections,
  publishProduct,
  restoreProduct,
  updateCategory,
  updateCollection,
  updateProduct,
  VersionConflictError,
  type Actor,
  type BulkOp,
  type ProductSaveInput,
} from "@ecommerce/db/catalogue";
import { auth } from "./auth";

export interface ActionResult {
  ok: boolean;
  errors?: string[];
  /** Optimistic-lock conflict: the product changed since the form loaded. */
  conflict?: boolean;
  message?: string;
  productId?: string;
  updated?: number;
}

export async function actor(permission: Permission): Promise<{ actor: Actor; role: Role } | { error: ActionResult }> {
  const session = await auth();
  const role = (session?.user as unknown as { role?: Role } | undefined)?.role;
  const userId = (session?.user as unknown as { id?: string } | undefined)?.id;
  const email = session?.user?.email;
  if (!session?.user || !role || !userId) {
    return { error: { ok: false, errors: ["You must be signed in to do that."] } };
  }
  // Built-in role first; a custom role assigned in Settings → Staff can
  // add permissions on top (Phase 8, spec §4.2).
  const allowed =
    hasPermission(role, permission) ||
    (await getEffectivePermissions(userId).catch(() => [] as never[])).includes(permission as never);
  if (!allowed) {
    return { error: { ok: false, errors: ["You do not have permission to do that."] } };
  }
  return { actor: { id: userId, email: email ?? "", role }, role };
}

function toResult(e: unknown): ActionResult {
  if (e instanceof VersionConflictError) {
    return { ok: false, conflict: true, message: "This product changed. Reload to see changes", errors: [e.message] };
  }
  if (e instanceof CatalogueValidationError) {
    return { ok: false, errors: e.errors };
  }
  return { ok: false, errors: [e instanceof Error ? e.message : "Something went wrong. Please try again."] };
}

function revalidateCatalogue() {
  revalidatePath("/admin/products");
  revalidatePath("/admin/categories");
  revalidatePath("/admin/collections");
  revalidatePath("/admin/inventory");
  revalidatePath("/admin/audit");
  revalidatePath("/");
}

/** Create or update a product. `expectedVersion` + `productId` are required
 *  for updates (optimistic locking, spec §6.1). `collectionIds` syncs the
 *  product's membership of manual collections (automated collections pick
 *  it up by their rules). */
export async function saveProduct(
  input: ProductSaveInput,
  expectedVersion: number | null,
  productId?: string | null,
  collectionIds?: string[]
): Promise<ActionResult> {
  const gate = await actor(expectedVersion == null ? "products.create" : "products.edit");
  if ("error" in gate) return gate.error;
  try {
    const product =
      expectedVersion == null
        ? await createProduct(input, gate.actor)
        : await updateProduct(productId!, input, gate.actor, expectedVersion);
    if (collectionIds) await syncProductCollections(product.id, collectionIds, gate.actor);
    revalidateCatalogue();
    return { ok: true, productId: product.id, message: expectedVersion == null ? "Product created" : "Product saved" };
  } catch (e) {
    return toResult(e);
  }
}

/** Add/remove a product from manual collections. */
async function syncProductCollections(productId: string, wanted: string[], actor: Actor): Promise<void> {
  const all = await listCollections();
  for (const c of all) {
    if (c.kind !== "manual") continue;
    const has = c.productIds.includes(productId);
    const want = wanted.includes(c.id);
    if (has === want) continue;
    const next = want ? [...c.productIds, productId] : c.productIds.filter((id) => id !== productId);
    await updateCollection(c.id, { productIds: next }, actor);
  }
}

/** Autosave a draft (spec §6.1): same save path, always as a draft, so a
 *  half-finished product never goes live by accident. */
export async function autosaveProduct(
  input: ProductSaveInput,
  expectedVersion: number | null,
  productId?: string | null,
  collectionIds?: string[]
): Promise<ActionResult> {
  const draft = { ...input, status: "draft" as const };
  return saveProduct(draft, expectedVersion, productId, collectionIds);
}

/** Publish now, or schedule a future publish (Asia/Dhaka datetime is
 *  converted to UTC by the form before it reaches this action). */
export async function publishProductAction(productId: string, scheduledAtIso?: string | null): Promise<ActionResult> {
  const gate = await actor("products.publish");
  if ("error" in gate) return gate.error;
  try {
    await publishProduct(productId, gate.actor, scheduledAtIso ? new Date(scheduledAtIso) : null);
    revalidateCatalogue();
    return { ok: true, message: scheduledAtIso ? "Publish scheduled" : "Product published" };
  } catch (e) {
    return toResult(e);
  }
}

export async function deleteProductAction(productId: string): Promise<ActionResult> {
  const gate = await actor("products.delete");
  if ("error" in gate) return gate.error;
  try {
    await deleteProduct(productId, gate.actor);
    revalidateCatalogue();
    return { ok: true, message: "Product moved to trash. You have 30 days to restore it." };
  } catch (e) {
    return toResult(e);
  }
}

export async function restoreProductAction(productId: string): Promise<ActionResult> {
  const gate = await actor("products.edit");
  if ("error" in gate) return gate.error;
  try {
    await restoreProduct(productId, gate.actor);
    revalidateCatalogue();
    return { ok: true, message: "Product restored" };
  } catch (e) {
    return toResult(e);
  }
}

export async function duplicateProductAction(productId: string): Promise<ActionResult> {
  const gate = await actor("products.create");
  if ("error" in gate) return gate.error;
  try {
    const copy = await duplicateProduct(productId, gate.actor);
    revalidateCatalogue();
    return { ok: true, productId: copy.id, message: "Product duplicated as a draft" };
  } catch (e) {
    return toResult(e);
  }
}

export async function bulkProductsAction(productIds: string[], op: BulkOp): Promise<ActionResult> {
  const gate = await actor("products.edit");
  if ("error" in gate) return gate.error;
  try {
    const { updated } = await bulkProducts(productIds, op, gate.actor);
    revalidateCatalogue();
    return { ok: true, updated, message: `${updated} product${updated === 1 ? "" : "s"} updated` };
  } catch (e) {
    return toResult(e);
  }
}

export async function adjustStockAction(input: {
  variantId: string;
  delta: number;
  reason: StockAdjustReason;
}): Promise<ActionResult> {
  const gate = await actor("inventory.adjust");
  if ("error" in gate) return gate.error;
  try {
    const location = await getDefaultLocation();
    await adjustInventory({ variantId: input.variantId, locationId: location.id, delta: input.delta, reason: input.reason, actor: gate.actor });
    revalidateCatalogue();
    return { ok: true, message: "Stock updated" };
  } catch (e) {
    return toResult(e);
  }
}

export async function saveCategory(input: {
  id?: string;
  name: string;
  slug?: string;
  description?: string;
  parentId?: string | null;
}): Promise<ActionResult> {
  const gate = await actor(input.id ? "products.edit" : "products.create");
  if ("error" in gate) return gate.error;
  try {
    if (input.id) {
      await updateCategory(input.id, { name: input.name, description: input.description, parentId: input.parentId ?? null }, gate.actor);
    } else {
      await createCategory({ name: input.name, slug: input.slug, description: input.description, parentId: input.parentId ?? null }, gate.actor);
    }
    revalidateCatalogue();
    return { ok: true, message: "Category saved" };
  } catch (e) {
    return toResult(e);
  }
}

export async function deleteCategoryAction(categoryId: string): Promise<ActionResult> {
  const gate = await actor("products.delete");
  if ("error" in gate) return gate.error;
  try {
    await deleteCategory(categoryId, gate.actor);
    revalidateCatalogue();
    return { ok: true, message: "Category deleted" };
  } catch (e) {
    return toResult(e);
  }
}

export async function saveCollection(input: {
  id?: string;
  title: string;
  handle?: string;
  kind: "manual" | "automated";
  rules?: unknown;
  productIds?: string[];
}): Promise<ActionResult> {
  const gate = await actor(input.id ? "products.edit" : "products.create");
  if ("error" in gate) return gate.error;
  try {
    if (input.id) {
      await updateCollection(input.id, { title: input.title, kind: input.kind, rules: input.rules, productIds: input.productIds }, gate.actor);
    } else {
      await createCollection({ title: input.title, handle: input.handle, kind: input.kind, rules: input.rules, productIds: input.productIds }, gate.actor);
    }
    revalidateCatalogue();
    return { ok: true, message: "Collection saved" };
  } catch (e) {
    return toResult(e);
  }
}

export async function deleteCollectionAction(collectionId: string): Promise<ActionResult> {
  const gate = await actor("products.delete");
  if ("error" in gate) return gate.error;
  try {
    await deleteCollection(collectionId, gate.actor);
    revalidateCatalogue();
    return { ok: true, message: "Collection deleted" };
  } catch (e) {
    return toResult(e);
  }
}
