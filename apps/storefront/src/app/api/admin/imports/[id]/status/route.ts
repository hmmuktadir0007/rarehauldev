/**
 * GET /api/admin/imports/[id]/status — job progress JSON for polling
 * (spec §6.2). Auth + `imports.review`.
 */
import { NextResponse } from "next/server";
import { getImportJob } from "@ecommerce/db/batch";
import { requireAdminStatus } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("imports.review");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const job = await getImportJob(id);
  if (!job) return NextResponse.json({ error: "Import job not found" }, { status: 404 });
  return NextResponse.json(job);
}
