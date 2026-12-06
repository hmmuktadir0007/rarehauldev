/**
 * GET /api/admin/reports/sales.csv?from=YYYY-MM-DD&to=YYYY-MM-DD —
 * sales report as a CSV download (orders.export, spec §10).
 */
import { NextResponse } from "next/server";
import { getSalesReport, salesReportCsv } from "@ecommerce/db/reporting";
import { requireAdminStatus } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const gate = await requireAdminStatus("orders.export");
  if ("error" in gate) return gate.error;
  const q = new URL(req.url).searchParams;
  const from = q.get("from") ?? new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
  const to = q.get("to") ?? from;
  try {
    const report = await getSalesReport({ from, to });
    const csv = salesReportCsv(report);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="sales-${from}_to_${to}.csv"`,
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not load the report." }, { status: 422 });
  }
}
