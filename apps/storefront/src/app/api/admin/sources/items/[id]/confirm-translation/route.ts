/**
 * POST /api/admin/sources/items/[id]/confirm-translation — human
 * confirmation that a machine-translated draft was reviewed
 * (imports.run). Clears the machine-translated flag on the item.
 */
import { NextResponse } from "next/server";
import { requireAdminStatus } from "@/lib/admin-api";
import { confirmTranslationAction } from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const result = await confirmTranslationAction(id);
  if (!result.ok) return NextResponse.json({ error: result.errors?.join(" ") ?? "Could not confirm the translation." }, { status: 422 });
  return NextResponse.json({ ok: true, message: result.message });
}
