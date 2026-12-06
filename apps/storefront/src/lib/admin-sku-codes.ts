"use server";
/**
 * Admin server actions for the item code (SKU) generator (Phase 5).
 * - `generateSkuAction(typeName)`: the Generate button next to the SKU
 *   field in the single-product form. Gated on products.create/edit
 *   (whichever the caller has) — it is part of editing a product.
 * - `saveSkuCodeSettingsAction` / `getSkuCodeSettingsAction`: the
 *   type-code mapping editor under /admin/imports/sku-codes. Gated on
 *   `imports.run` — the editor lives in the import area Phase 5 owns,
 *   and Catalogue Managers (who run imports) need it; Owner/Admin have
 *   it too. The mapping is settings data, but `settings.edit` is
 *   Owner/Admin-only and would lock Catalogue Managers out of
 *   generating codes for new types.
 * Errors are returned as data (never thrown) so the UI can show them
 * inline. Counters are consumed even when the admin abandons the form
 * — gaps in the sequence are expected (see DECISIONS.md).
 */
import { revalidatePath } from "next/cache";
import { hasPermission, type Role } from "@ecommerce/core/rbac";
import {
  generateSku,
  getSkuCodeSettings,
  listSkuCounters,
  peekNextSkuNumber,
  updateSkuCodeSettings,
  type SkuCodeSettings,
} from "@ecommerce/db/skucodes";
import { CatalogueValidationError } from "@ecommerce/db/catalogue";
import { auth } from "./auth";

export interface SkuActionResult {
  ok: boolean;
  errors?: string[];
  sku?: string;
  typeCode?: string;
  typeName?: string;
  settings?: SkuCodeSettings;
  next?: Array<{ prefix: string; nextNumber: number; nextSku: string }>;
}

async function sessionRole(): Promise<{ userId: string; email: string; role: Role } | null> {
  const session = await auth();
  const role = (session?.user as unknown as { role?: Role } | undefined)?.role;
  const userId = (session?.user as unknown as { id?: string } | undefined)?.id;
  const email = session?.user?.email;
  if (!session?.user || !role || !userId) return null;
  return { userId, email: email ?? "", role };
}

function toResult(e: unknown): SkuActionResult {
  if (e instanceof CatalogueValidationError) return { ok: false, errors: e.errors };
  return { ok: false, errors: [e instanceof Error ? e.message : "Something went wrong. Please try again."] };
}

export async function generateSkuAction(typeName: string): Promise<SkuActionResult> {
  const s = await sessionRole();
  if (!s) return { ok: false, errors: ["You must be signed in to do that."] };
  if (!hasPermission(s.role, "products.create") && !hasPermission(s.role, "products.edit")) {
    return { ok: false, errors: ["You do not have permission to do that."] };
  }
  try {
    const g = await generateSku(typeName);
    return { ok: true, sku: g.sku, typeCode: g.typeCode, typeName: g.typeName };
  } catch (e) {
    return toResult(e);
  }
}

export async function getSkuCodeSettingsAction(): Promise<SkuActionResult> {
  const s = await sessionRole();
  if (!s) return { ok: false, errors: ["You must be signed in to do that."] };
  if (!hasPermission(s.role, "imports.run")) {
    return { ok: false, errors: ["You do not have permission to do that."] };
  }
  try {
    const settings = await getSkuCodeSettings();
    const counters = await listSkuCounters();
    const next = await Promise.all(
      settings.typeCodes.map(async (t) => {
        const n = await peekNextSkuNumber(settings.storeShort, t.code);
        return {
          prefix: `${settings.storeShort}-${t.code}`,
          nextNumber: n,
          nextSku: `${settings.storeShort}-${t.code}-${String(n).padStart(4, "0")}`,
        };
      }),
    );
    return { ok: true, settings, next };
  } catch (e) {
    return toResult(e);
  }
}

export async function saveSkuCodeSettingsAction(input: SkuCodeSettings): Promise<SkuActionResult> {
  const s = await sessionRole();
  if (!s) return { ok: false, errors: ["You must be signed in to do that."] };
  if (!hasPermission(s.role, "imports.run")) {
    return { ok: false, errors: ["You do not have permission to do that."] };
  }
  try {
    const settings = await updateSkuCodeSettings(input, { id: s.userId, email: s.email, role: s.role });
    revalidatePath("/admin/imports/sku-codes");
    revalidatePath("/admin/imports");
    return { ok: true, settings };
  } catch (e) {
    return toResult(e);
  }
}
