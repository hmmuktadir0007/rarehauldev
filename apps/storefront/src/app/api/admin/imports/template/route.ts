/**
 * GET /api/admin/imports/template?format=csv|xlsx — downloadable batch
 * template with example rows (CSV) or example rows + a column guide
 * sheet (XLSX). Auth + `imports.review`.
 */
import { NextResponse } from "next/server";
import { buildBatchTemplateCsv } from "@ecommerce/core/batch";
import { buildBatchTemplateXlsx } from "@ecommerce/db/batch";
import { requireAdminStatus } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const gate = await requireAdminStatus("imports.review");
  if ("error" in gate) return gate.error;
  const format = new URL(req.url).searchParams.get("format") ?? "csv";
  if (format === "xlsx") {
    const buffer = buildBatchTemplateXlsx();
    return new NextResponse(buffer as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="rarehaul-batch-template.xlsx"',
      },
    });
  }
  if (format !== "csv") {
    return NextResponse.json({ error: "format must be csv or xlsx" }, { status: 400 });
  }
  return new NextResponse(buildBatchTemplateCsv(), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="rarehaul-batch-template.csv"',
    },
  });
}
