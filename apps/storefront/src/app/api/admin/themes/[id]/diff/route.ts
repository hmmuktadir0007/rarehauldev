/** GET /api/admin/themes/[id]/diff?from=1&to=2 — line diff between two versions. */
import { NextResponse } from "next/server";
import { diffThemeVersions } from "@ecommerce/db/themes";
import { requireAdmin } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  const url = new URL(req.url);
  const from = Number(url.searchParams.get("from"));
  const to = Number(url.searchParams.get("to"));
  if (!Number.isInteger(from) || from < 1 || !Number.isInteger(to) || to < 1) {
    return NextResponse.json({ error: "from and to must be positive integers" }, { status: 400 });
  }
  const { id } = await ctx.params;
  try {
    const diffs = await diffThemeVersions(id, from, to);
    return NextResponse.json({ diffs });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Diff failed" }, { status: 400 });
  }
}
