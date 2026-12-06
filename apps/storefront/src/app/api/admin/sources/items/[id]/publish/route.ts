/**
 * POST /api/admin/sources/items/[id]/publish — publish one reviewed item
 * (imports.run). Body: { rightsConfirmed: true }. Without the tick the
 * publish is refused with a clear error — imported images and text are
 * never published without it (spec §8.1).
 */
import { NextResponse } from "next/server";
import { requireAdminStatus, readJson } from "@/lib/admin-api";
import { publishSourceImportItemAction } from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const result = await publishSourceImportItemAction(id, body.rightsConfirmed === true);
  if (!result.ok) return NextResponse.json({ error: result.errors?.join(" ") ?? "Publish failed." }, { status: 422 });
  return NextResponse.json({ ok: true, productId: result.productId, message: result.message });
}
