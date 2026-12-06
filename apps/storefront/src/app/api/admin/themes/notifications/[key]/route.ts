/**
 * PUT /api/admin/themes/notifications/[key] — save a notification template
 * (Liquid is validated before saving).
 * POST /api/admin/themes/notifications/[key]/test-render — render with sample scope.
 */
import { NextResponse } from "next/server";
import { saveNotificationTemplate, renderNotificationTemplate } from "@ecommerce/db/themes";
import { requireAdmin, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function PUT(req: Request, ctx: { params: Promise<{ key: string }> }) {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  if (typeof body.bodyLiquid !== "string" || !body.bodyLiquid.trim()) {
    return NextResponse.json({ error: "bodyLiquid is required" }, { status: 400 });
  }
  if (body.subject !== undefined && body.subject !== null && typeof body.subject !== "string") {
    return NextResponse.json({ error: "subject must be a string" }, { status: 400 });
  }
  const { key } = await ctx.params;
  try {
    await saveNotificationTemplate(key, body.bodyLiquid, gate.actor, (body.subject as string | null) ?? null);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Save failed" }, { status: 400 });
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ key: string }> }) {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const { key } = await ctx.params;
  try {
    const rendered = await renderNotificationTemplate(key, (body.scope ?? {}) as Record<string, unknown>);
    return NextResponse.json({ ...rendered });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Render failed" }, { status: 400 });
  }
}
