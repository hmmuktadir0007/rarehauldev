/** POST /api/admin/themes/[id]/rollback — restore a version (new version created). */
import { NextResponse } from "next/server";
import { rollbackTheme } from "@ecommerce/db/themes";
import { requireAdmin, readJson } from "@/lib/admin-api";
import { invalidateLiveThemeCache } from "@/lib/theme-render";

export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.publish");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const version = Number(body.version);
  if (!Number.isInteger(version) || version < 1) {
    return NextResponse.json({ error: "version must be a positive integer" }, { status: 400 });
  }
  const { id } = await ctx.params;
  try {
    const result = await rollbackTheme(id, version, gate.actor);
    invalidateLiveThemeCache();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Rollback failed" }, { status: 400 });
  }
}
