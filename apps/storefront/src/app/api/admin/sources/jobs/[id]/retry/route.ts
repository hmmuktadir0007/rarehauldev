/**
 * POST /api/admin/sources/jobs/[id]/retry — re-queue the job's failed
 * items (imports.run). Retry limit is 3 per item, with a delay between
 * tries; items at the limit stay failed with "retry limit reached".
 */
import { NextResponse } from "next/server";
import { requireAdminStatus } from "@/lib/admin-api";
import { retryFailedSourceImportItemsAction } from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const result = await retryFailedSourceImportItemsAction(id);
  if (!result.ok) return NextResponse.json({ error: result.errors?.join(" ") ?? "Retry failed." }, { status: 422 });
  return NextResponse.json({ ok: true, requeued: result.requeued ?? 0, atLimit: result.atLimit ?? 0, message: result.message });
}
