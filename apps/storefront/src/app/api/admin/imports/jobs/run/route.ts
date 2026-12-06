/**
 * POST /api/admin/imports/jobs/run — manual worker kick (spec §6.2).
 * Auth + `imports.run`. The worker runs after the response, so this
 * returns immediately.
 */
import { NextResponse, after } from "next/server";
import { runPendingImportJobs } from "@ecommerce/db/batch";
import { requireAdminStatus } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function POST() {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;
  after(() => runPendingImportJobs());
  return NextResponse.json({ ok: true, message: "Import worker started." });
}
