/** POST /api/admin/themes/[id]/publish — §3A.12 validation, then go live. */
import { NextResponse } from "next/server";
import { publishTheme } from "@ecommerce/db/themes";
import { requireAdmin } from "@/lib/admin-api";
import { invalidateLiveThemeCache } from "@/lib/theme-render";

export const runtime = "nodejs";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.publish");
  if ("error" in gate) return gate.error;
  const { id } = await ctx.params;
  try {
    const result = await publishTheme(id, gate.actor);
    if (!result.ok) {
      return NextResponse.json({ ok: false, check: result.check }, { status: 422 });
    }
    invalidateLiveThemeCache();
    return NextResponse.json({ ok: true, check: result.check, previousLive: result.previousLive ?? null });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Publish failed" }, { status: 400 });
  }
}
