/**
 * GET /api/admin/imports/[id]/errors.csv — error report CSV: the original
 * rows plus one extra `error` column (spec §6.2). The worker stores the
 * report when a job has row errors; when the stored file is missing but
 * the job still carries errors, a plain error list CSV is returned
 * instead so the download never comes back empty-handed.
 */
import { NextResponse } from "next/server";
import { prisma } from "@ecommerce/db";
import { storageFromEnv } from "@ecommerce/db/storage";
import { requireAdminStatus } from "@/lib/admin-api";

export const runtime = "nodejs";

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("imports.review");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const job = await prisma.importJob.findUnique({
    where: { id },
    select: { id: true, fileName: true, errorReportKey: true, errors: true },
  });
  if (!job) return NextResponse.json({ error: "Import job not found" }, { status: 404 });

  if (job.errorReportKey) {
    try {
      const storage = storageFromEnv({ uploadsRoot: process.cwd() + "/public" });
      const csv = await storage.get(job.errorReportKey);
      return new NextResponse(csv as unknown as BodyInit, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="import-errors-${job.id}.csv"`,
        },
      });
    } catch {
      // Fall through to the error-list CSV below.
    }
  }
  const errors = (job.errors ?? []) as Array<{ row: number; column: string; value: string; rule: string; fix: string }>;
  if (errors.length === 0) {
    return NextResponse.json({ error: "This job has no error report" }, { status: 404 });
  }
  const lines = [["row", "column", "value", "rule", "fix"].map(csvEscape).join(",")];
  for (const e of errors) {
    lines.push([String(e.row), e.column, e.value, e.rule, e.fix].map(csvEscape).join(","));
  }
  return new NextResponse(lines.join("\n") + "\n", {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="import-errors-${job.id}.csv"`,
    },
  });
}
