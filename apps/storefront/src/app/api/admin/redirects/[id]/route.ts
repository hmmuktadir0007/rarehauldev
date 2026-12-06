/**
 * PATCH /api/admin/redirects/[id] — activate/deactivate (settings.edit).
 * DELETE /api/admin/redirects/[id] — remove (settings.edit).
 */
import { NextResponse } from "next/server";
import { setRedirectActive, deleteRedirect } from "@ecommerce/db/legal";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireAdminStatus("settings.edit");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  if (typeof body.isActive !== "boolean") return NextResponse.json({ error: "isActive (boolean) is required" }, { status: 400 });
  try {
    const redirect = await setRedirectActive(id, body.isActive, gate.actor);
    return NextResponse.json({ ok: true, redirect });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not save the redirect." }, { status: 422 });
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireAdminStatus("settings.edit");
  if ("error" in gate) return gate.error;
  try {
    await deleteRedirect(id, gate.actor);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not delete the redirect." }, { status: 422 });
  }
}
