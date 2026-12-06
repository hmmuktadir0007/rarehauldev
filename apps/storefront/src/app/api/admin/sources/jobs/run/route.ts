/**
 * POST /api/admin/sources/jobs/run — manual worker kick (imports.run).
 * The worker runs after the response, so this returns immediately.
 */
import { NextResponse } from "next/server";
import { requireAdminStatus } from "@/lib/admin-api";
import { runSourceImportJobsAction } from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function POST() {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;
  const result = await runSourceImportJobsAction();
  if (!result.ok) return NextResponse.json({ error: result.errors?.join(" ") ?? "Could not start the worker." }, { status: 422 });
  return NextResponse.json({ ok: true, message: result.message });
}
