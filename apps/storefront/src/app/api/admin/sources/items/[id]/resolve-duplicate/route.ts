/**
 * POST /api/admin/sources/items/[id]/resolve-duplicate — apply one of
 * the three duplicate choices (imports.run). Body: { choice: "prices" |
 * "everything" | "skip" }. "prices" updates prices and stock only and
 * never touches title, description or images; a price move is recorded
 * as a price alert on the item.
 */
import { NextResponse } from "next/server";
import { requireAdminStatus, readJson } from "@/lib/admin-api";
import { resolveDuplicateAction } from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const result = await resolveDuplicateAction(id, body);
  if (!result.ok) return NextResponse.json({ error: result.errors?.join(" ") ?? "Could not resolve the duplicate." }, { status: 422 });
  return NextResponse.json({ ok: true, item: result.item, message: result.message });
}
