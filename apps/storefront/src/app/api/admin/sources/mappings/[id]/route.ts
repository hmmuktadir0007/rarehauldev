/**
 * DELETE /api/admin/sources/mappings/[id] — delete one attribute
 * mapping (imports.run).
 */
import { NextResponse } from "next/server";
import { requireAdminStatus } from "@/lib/admin-api";
import { deleteAttributeMappingAction } from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const result = await deleteAttributeMappingAction(id);
  if (!result.ok) return NextResponse.json({ error: result.errors?.join(" ") ?? "Could not delete the mapping." }, { status: 422 });
  return NextResponse.json({ ok: true, message: result.message });
}
