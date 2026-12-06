/** GET /api/admin/themes/[id]/download — export the theme as a ZIP. */
import { NextResponse } from "next/server";
import { getTheme } from "@ecommerce/db/themes";
import { exportThemeZip } from "@ecommerce/theme-engine";
import { requireAdmin } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  const { id } = await ctx.params;
  const theme = await getTheme(id);
  if (!theme) return NextResponse.json({ error: "Theme not found" }, { status: 404 });
  const zip = await exportThemeZip(theme.files, theme.name);
  const body = new Uint8Array(zip);
  return new NextResponse(body, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${theme.name.replace(/[^a-z0-9-]/gi, "-").toLowerCase() || "theme"}.zip"`,
    },
  });
}
