/**
 * GET /api/admin/reports/sales?from=YYYY-MM-DD&to=YYYY-MM-DD — sales
 * report as JSON (orders.view). Dates are Asia/Dhaka calendar days.
 */
import { NextResponse } from "next/server";
import { getSalesReport } from "@ecommerce/db/reporting";
import { requireAdminStatus } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const gate = await requireAdminStatus("orders.view");
  if ("error" in gate) return gate.error;
  const q = new URL(req.url).searchParams;
  const from = q.get("from") ?? new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
  const to = q.get("to") ?? from;
  try {
    const report = await getSalesReport({ from, to });
    return NextResponse.json({ report });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not load the report." }, { status: 422 });
  }
}
