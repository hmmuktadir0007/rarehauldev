/**
 * POST /api/admin/sources/jobs/[id]/resume — resume a paused job
 * (imports.run). Only a paused job can be resumed; the service kicks
 * the runner itself.
 */
import { NextResponse } from "next/server";
import { requireAdminStatus } from "@/lib/admin-api";
import { resumeSourceImportJobAction } from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const result = await resumeSourceImportJobAction(id);
  if (!result.ok || !result.jobId) {
    return NextResponse.json({ error: result.errors?.join(" ") ?? "Resume failed." }, { status: 422 });
  }
  return NextResponse.json({ ok: true, jobId: result.jobId, message: result.message });
}
