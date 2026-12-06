"use server";
/**
 * Admin server actions for §6.3 list work (Phase 5): bulk price-change
 * preview and inline variant edits. Bulk status/tags/collection/size
 * chart/archive/delete reuse the existing `bulkProductsAction` in
 * admin-actions.ts (same `bulkProducts` service, same `products.edit`
 * gate). Errors are returned as data, never thrown.
 */
import { revalidatePath } from "next/cache";
import {
  previewBulkPriceChange,
  updateVariantInline,
  CatalogueValidationError,
  type BulkOp,
} from "@ecommerce/db/catalogue";
import { toPaisa } from "@ecommerce/core/money";
import { actor, type ActionResult } from "./admin-actions";
import { validatePriceChangeOp } from "./bulk-price";

export interface PricePreviewResult extends ActionResult {
  rows?: Array<{ productId: string; sku: string; oldPaisa: number; newPaisa: number }>;
}

export interface InlineVariantResult extends ActionResult {
  /** Values before the edit, so the UI can offer undo. */
  previous?: { pricePaisa: number; stock: number; status: string };
}

function toResult(e: unknown): ActionResult {
  if (e instanceof CatalogueValidationError) {
    return { ok: false, errors: e.errors };
  }
  return { ok: false, errors: [e instanceof Error ? e.message : "Something went wrong. Please try again."] };
}

/** Preview a bulk price change without applying it (spec §6.3). */
export async function previewBulkPriceChangeAction(
  productIds: string[],
  op: Extract<BulkOp, { type: "priceChange" }>,
): Promise<PricePreviewResult> {
  const gate = await actor("products.edit");
  if ("error" in gate) return gate.error;
  const problem = validatePriceChangeOp(op);
  if (problem) return { ok: false, errors: [problem] };
  if (productIds.length === 0) return { ok: false, errors: ["Select at least one product."] };
  try {
    const rows = await previewBulkPriceChange(productIds, op);
    return { ok: true, rows };
  } catch (e) {
    return toResult(e);
  }
}

/**
 * Inline variant edit for the products list (§6.3): change a single
 * variant's price and/or total stock. Price arrives as a BDT decimal
 * string and is parsed to integer paisa on the string (never float
 * money math). Returns the previous values for undo.
 */
export async function updateVariantInlineAction(
  productId: string,
  variantId: string,
  patch: { priceBdt?: string; stock?: number },
): Promise<InlineVariantResult> {
  const gate = await actor("products.edit");
  if ("error" in gate) return gate.error;
  let pricePaisa: number | undefined;
  if (patch.priceBdt !== undefined) {
    try {
      pricePaisa = toPaisa(patch.priceBdt);
    } catch (e) {
      return { ok: false, errors: [e instanceof Error ? e.message : "Enter a valid price."] };
    }
  }
  if (patch.stock !== undefined && (!Number.isInteger(patch.stock) || patch.stock < 0 || patch.stock > 1_000_000)) {
    return { ok: false, errors: ["Stock must be a whole number from 0 to 1,000,000."] };
  }
  try {
    const previous = await updateVariantInline(
      productId,
      variantId,
      { pricePaisa, stock: patch.stock },
      gate.actor,
    );
    revalidatePath("/admin/products");
    revalidatePath("/admin/inventory");
    revalidatePath("/admin/audit");
    return { ok: true, previous, message: "Variant updated." };
  } catch (e) {
    return toResult(e);
  }
}
