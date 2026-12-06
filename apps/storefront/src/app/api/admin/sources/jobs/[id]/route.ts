/**
 * GET /api/admin/sources/jobs/[id] — job + review-queue items + report
 * (imports.review). Poll this while the job is running for live progress.
 */
import { NextResponse } from "next/server";
import { requireAdminStatus } from "@/lib/admin-api";
import { getSourceImportJobAction } from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("imports.review");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const result = await getSourceImportJobAction(id);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: 404 });
  return NextResponse.json({ job: result.job, items: result.items, report: result.report });
}
