/** POST /api/admin/themes/[id]/archive — archive a non-live theme. */
import { NextResponse } from "next/server";
import { archiveTheme } from "@ecommerce/db/themes";
import { requireAdmin } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  const { id } = await ctx.params;
  try {
    await archiveTheme(id, gate.actor);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Archive failed" }, { status: 400 });
  }
}
