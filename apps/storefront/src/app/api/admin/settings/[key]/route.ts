/**
 * GET /api/admin/settings/[key] — read one settings section (settings.view).
 * PATCH /api/admin/settings/[key] — merge a patch over it (settings.edit);
 * the body is a partial value, validated and audit-logged by the service.
 */
import { NextResponse } from "next/server";
import {
  getStoreDetails,
  updateStoreDetails,
  getCurrencySettings,
  updateCurrencySettings,
  getCatalogueSettings,
  updateCatalogueSettings,
  getSizeChartSettings,
  updateSizeChartSettings,
  getSeoSettings,
  updateSeoSettings,
  getPrivacySettings,
  updatePrivacySettings,
  getStaffSettings,
  updateStaffSettings,
  getBackupsSettings,
  updateBackupsSettings,
  getDomainsSettings,
  updateDomainsSettings,
  getCheckoutSettings,
  updateCheckoutSettings,
  getTaxSettings,
  updateTaxSettings,
  getNotificationSettings,
  updateNotificationSettings,
  getImportSettings,
  updateImportSettings,
  getDiscountSettings,
  updateDiscountSettings,
} from "@ecommerce/db/settings";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

const GETTERS: Record<string, () => Promise<unknown>> = {
  store_details: getStoreDetails,
  currency: getCurrencySettings,
  catalogue: getCatalogueSettings,
  size_charts: getSizeChartSettings,
  seo: getSeoSettings,
  privacy: getPrivacySettings,
  staff: getStaffSettings,
  backups: getBackupsSettings,
  domains: getDomainsSettings,
  checkout: getCheckoutSettings,
  tax: getTaxSettings,
  notifications: getNotificationSettings,
  import: getImportSettings,
  discounts: getDiscountSettings,
};

const UPDATERS: Record<string, (patch: never, actor: { id: string; email?: string; role?: string }) => Promise<unknown>> = {
  store_details: updateStoreDetails,
  currency: updateCurrencySettings,
  catalogue: updateCatalogueSettings,
  size_charts: updateSizeChartSettings,
  seo: updateSeoSettings,
  privacy: updatePrivacySettings,
  staff: updateStaffSettings,
  backups: updateBackupsSettings,
  domains: updateDomainsSettings,
  checkout: updateCheckoutSettings,
  tax: updateTaxSettings,
  notifications: updateNotificationSettings,
  import: updateImportSettings,
  discounts: updateDiscountSettings,
} as never;

export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const gate = await requireAdminStatus("settings.view");
  if ("error" in gate) return gate.error;
  const getter = GETTERS[key];
  if (!getter) return NextResponse.json({ error: `Unknown setting key: "${key}"` }, { status: 404 });
  const value = await getter();
  return NextResponse.json({ key, value });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const gate = await requireAdminStatus("settings.edit");
  if ("error" in gate) return gate.error;
  const updater = UPDATERS[key];
  if (!updater) return NextResponse.json({ error: `Setting key "${key}" is not editable through this route` }, { status: 404 });
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  try {
    const value = await updater(body as never, gate.actor);
    return NextResponse.json({ ok: true, key, value });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not save settings." }, { status: 422 });
  }
}
