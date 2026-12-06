/**
 * POST /api/admin/sources/items/publish — publish several reviewed items
 * (imports.run). Body: { ids: string[], rightsConfirmed: true }. Each
 * item is published independently — one failure stops no other — and
 * the response lists the failures. Without the rights tick the whole
 * publish is refused.
 */
import { NextResponse } from "next/server";
import { requireAdminStatus, readJson } from "@/lib/admin-api";
import { publishSourceImportItemsAction } from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const ids = Array.isArray(body.ids) ? body.ids.filter((v): v is string => typeof v === "string") : [];
  const result = await publishSourceImportItemsAction(ids, body.rightsConfirmed === true);
  if (!result.ok && (result.published ?? 0) === 0) {
    return NextResponse.json({ error: result.errors?.join(" ") ?? "Publish failed." }, { status: 422 });
  }
  return NextResponse.json({
    ok: result.ok,
    published: result.published ?? 0,
    failed: result.failed ?? [],
    message: result.message,
  });
}
