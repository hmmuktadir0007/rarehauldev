/**
 * GET /api/admin/sources/settings — import pricing settings
 * (settings.view). PATCH — save import pricing settings (settings.edit):
 * { markupPct?, fixedFeePaisa?, rounding?, exchangeRates?, crawlerContact?,
 *   defaultAdapter? }. Exchange rates are manual only — there is no
 * rate-provider integration; the admin sets each rate and its date.
 */
import { NextResponse } from "next/server";
import { requireAdminStatus, readJson } from "@/lib/admin-api";
import {
  getImportSettingsAction,
  saveImportSettingsAction,
} from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function GET() {
  const gate = await requireAdminStatus("settings.view");
  if ("error" in gate) return gate.error;
  const result = await getImportSettingsAction();
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: 403 });
  return NextResponse.json({ settings: result.settings });
}

export async function PATCH(req: Request) {
  const gate = await requireAdminStatus("settings.edit");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const result = await saveImportSettingsAction(body);
  if (!result.ok) return NextResponse.json({ error: result.errors?.join(" ") ?? "Could not save the import settings." }, { status: 422 });
  return NextResponse.json({ ok: true, settings: result.settings, message: result.message });
}
