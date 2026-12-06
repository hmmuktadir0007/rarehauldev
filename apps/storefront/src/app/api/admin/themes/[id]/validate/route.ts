/** POST /api/admin/themes/[id]/validate — run the §3A.12 pass without publishing. */
import { NextResponse } from "next/server";
import { getTheme, validateThemeForPublish } from "@ecommerce/db/themes";
import { requireAdmin } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  const { id } = await ctx.params;
  const theme = await getTheme(id);
  if (!theme) return NextResponse.json({ error: "Theme not found" }, { status: 404 });
  const check = await validateThemeForPublish(theme.files);
  return NextResponse.json({ ...check });
}
