/** GET /api/admin/themes/[id]/versions/[version] — one version's file snapshot. */
import { NextResponse } from "next/server";
import { getThemeVersion } from "@ecommerce/db/themes";
import { requireAdmin } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; version: string }> }) {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  const { id, version } = await ctx.params;
  const n = Number(version);
  if (!Number.isInteger(n) || n < 1) return NextResponse.json({ error: "version must be a positive integer" }, { status: 400 });
  const v = await getThemeVersion(id, n);
  if (!v) return NextResponse.json({ error: "Version not found" }, { status: 404 });
  return NextResponse.json({
    version: v.version,
    summary: v.summary,
    files: v.files,
    createdBy: v.createdBy,
    createdAt: v.createdAt,
  });
}
