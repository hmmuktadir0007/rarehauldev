/**
 * GET /api/admin/locations — list stock locations (settings.view).
 * POST /api/admin/locations — create one (settings.edit).
 */
import { NextResponse } from "next/server";
import { listLocations, createLocation } from "@ecommerce/db/settings";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET() {
  const gate = await requireAdminStatus("settings.view");
  if ("error" in gate) return gate.error;
  return NextResponse.json({ locations: await listLocations() });
}

export async function POST(req: Request) {
  const gate = await requireAdminStatus("settings.edit");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  try {
    const location = await createLocation(body, gate.actor);
    return NextResponse.json({ ok: true, location }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not create the location." }, { status: 422 });
  }
}
