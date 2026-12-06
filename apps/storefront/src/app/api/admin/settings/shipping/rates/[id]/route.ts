/**
 * PATCH /api/admin/settings/shipping/rates/[id] — save one shipping rate
 * (settings.edit). Body is a partial rate patch, validated and
 * audit-logged by updateShippingRate (§12).
 */
import { NextResponse } from "next/server";
import { updateShippingRate } from "@ecommerce/db/settings";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireAdminStatus("settings.edit");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  try {
    await updateShippingRate(id, body, gate.actor);
    return NextResponse.json({ ok: true, id });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not save rate." }, { status: 422 });
  }
}
