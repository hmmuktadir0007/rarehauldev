/** POST /api/admin/themes/[id]/preview-token — shareable draft preview link (7 days). */
import { NextResponse } from "next/server";
import { createPreviewToken, getTheme } from "@ecommerce/db/themes";
import { requireAdmin } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  const { id } = await ctx.params;
  const theme = await getTheme(id);
  if (!theme) return NextResponse.json({ error: "Theme not found" }, { status: 404 });
  const { token, expiresAt } = await createPreviewToken(id, gate.actor);
  return NextResponse.json({ token, expiresAt: expiresAt.toISOString(), url: `/?preview_theme=${token}` });
}
