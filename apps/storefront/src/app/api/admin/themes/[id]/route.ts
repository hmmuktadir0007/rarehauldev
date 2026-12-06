/**
 * GET /api/admin/themes/[id] — theme detail (files + version list).
 * PATCH — rename. DELETE — delete (never the live theme).
 */
import { NextResponse } from "next/server";
import { getTheme, renameTheme, deleteTheme } from "@ecommerce/db/themes";
import { requireAdmin, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  const { id } = await ctx.params;
  const theme = await getTheme(id);
  if (!theme) return NextResponse.json({ error: "Theme not found" }, { status: 404 });
  return NextResponse.json({ theme });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const { id } = await ctx.params;
  try {
    await renameTheme(id, String(body.name ?? ""), gate.actor);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Rename failed" }, { status: 400 });
  }
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.edit_code");
  if ("error" in gate) return gate.error;
  const { id } = await ctx.params;
  try {
    await deleteTheme(id, gate.actor);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Delete failed" }, { status: 400 });
  }
}
