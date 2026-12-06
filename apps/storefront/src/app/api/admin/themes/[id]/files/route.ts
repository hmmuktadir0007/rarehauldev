/** PUT /api/admin/themes/[id]/files — save draft files (creates a version). */
import { NextResponse } from "next/server";
import { saveThemeFiles } from "@ecommerce/db/themes";
import { requireAdmin, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin("themes.edit_code");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const files = body.files as Record<string, string> | undefined;
  if (!files || typeof files !== "object" || Array.isArray(files) || Object.keys(files).length === 0) {
    return NextResponse.json({ error: "files must be a non-empty object of path → contents" }, { status: 400 });
  }
  for (const [path, content] of Object.entries(files)) {
    if (typeof content !== "string") return NextResponse.json({ error: `File ${path} must be a string` }, { status: 400 });
    if (path.includes("..") || path.startsWith("/")) return NextResponse.json({ error: `Forbidden path: ${path}` }, { status: 400 });
    if (Buffer.byteLength(content, "utf8") > 512 * 1024) {
      return NextResponse.json({ error: `File ${path} exceeds the 512 KB limit` }, { status: 400 });
    }
  }
  const { id } = await ctx.params;
  try {
    const result = await saveThemeFiles(id, files, gate.actor, typeof body.summary === "string" ? body.summary : undefined);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Save failed" }, { status: 400 });
  }
}
