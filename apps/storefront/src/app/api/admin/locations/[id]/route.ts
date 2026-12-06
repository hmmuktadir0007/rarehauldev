/**
 * PATCH /api/admin/locations/[id] — rename/re-address or activate/
 * deactivate a location (settings.edit). Body: { name?, address?,
 * isActive? }.
 */
import { NextResponse } from "next/server";
import { updateLocation, setLocationActive } from "@ecommerce/db/settings";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireAdminStatus("settings.edit");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  try {
    let location;
    if (typeof body.isActive === "boolean" && body.name === undefined && body.address === undefined) {
      location = await setLocationActive(id, body.isActive, gate.actor);
    } else {
      location = await updateLocation(id, body, gate.actor);
      if (typeof body.isActive === "boolean") location = await setLocationActive(id, body.isActive, gate.actor);
    }
    return NextResponse.json({ ok: true, location });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not save the location." }, { status: 422 });
  }
}
