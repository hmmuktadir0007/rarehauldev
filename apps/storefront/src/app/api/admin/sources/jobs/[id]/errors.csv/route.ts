/**
 * GET /api/admin/sources/jobs/[id]/errors.csv — the job's error report
 * (imports.review). The worker stores the CSV at
 * imports/<jobId>/source-errors.csv when any item failed or was
 * blocked; 404 when the job has no error report.
 */
import { NextResponse } from "next/server";
import { prisma } from "@ecommerce/db";
import { storageFromEnv } from "@ecommerce/db/storage";
import { requireAdminStatus } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("imports.review");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const job = await prisma.importJob.findUnique({
    where: { id },
    select: { id: true, kind: true, errorReportKey: true },
  });
  if (!job || job.kind !== "source-import") {
    return NextResponse.json({ error: "Source import job not found" }, { status: 404 });
  }
  if (!job.errorReportKey) {
    return NextResponse.json({ error: "This job has no error report" }, { status: 404 });
  }
  try {
    const storage = storageFromEnv({ uploadsRoot: process.cwd() + "/public" });
    const csv = await storage.get(job.errorReportKey);
    return new NextResponse(csv as unknown as BodyInit, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="source-import-errors-${job.id}.csv"`,
      },
    });
  } catch {
    return NextResponse.json({ error: "The error report could not be read." }, { status: 404 });
  }
}
