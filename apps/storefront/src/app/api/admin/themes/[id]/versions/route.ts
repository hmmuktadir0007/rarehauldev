/** GET /api/admin/themes/[id]/versions — version history (newest first). */
import { NextResponse } from "next/server";
import { getTheme } from "@ecommerce/db/themes";
import { requireAdmin } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  const { id } = await ctx.params;
  const theme = await getTheme(id);
  if (!theme) return NextResponse.json({ error: "Theme not found" }, { status: 404 });
  return NextResponse.json({ versions: theme.versions });
}
