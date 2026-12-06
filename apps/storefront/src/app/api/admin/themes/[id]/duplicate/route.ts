/** POST /api/admin/themes/[id]/duplicate — copy to a new draft theme. */
import { NextResponse } from "next/server";
import { duplicateTheme } from "@ecommerce/db/themes";
import { requireAdmin, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const { id } = await ctx.params;
  try {
    const newId = await duplicateTheme(id, gate.actor, typeof body.name === "string" ? body.name : undefined);
    return NextResponse.json({ id: newId }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Duplicate failed" }, { status: 400 });
  }
}
