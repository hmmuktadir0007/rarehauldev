/**
 * GET /api/admin/sources/jobs — list source-import jobs (imports.review),
 * optional ?status= & ?adapter= filters.
 * POST /api/admin/sources/jobs — create a source-import job (imports.run);
 * the worker is kicked with after(), so this returns immediately.
 */
import { NextResponse, after } from "next/server";
import { NextRequest } from "next/server";
import { runPendingSourceImportJobs } from "@ecommerce/db/source-imports";
import { requireAdminStatus, readJson } from "@/lib/admin-api";
import {
  createSourceImportJobAction,
  listSourceImportJobsAction,
} from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const gate = await requireAdminStatus("imports.review");
  if ("error" in gate) return gate.error;
  const status = req.nextUrl.searchParams.get("status") ?? undefined;
  const adapterId = req.nextUrl.searchParams.get("adapter") ?? undefined;
  const result = await listSourceImportJobsAction({ status, adapterId });
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: 403 });
  return NextResponse.json({ jobs: result.jobs });
}

export async function POST(req: Request) {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const result = await createSourceImportJobAction(body);
  if (!result.ok || !result.jobId) {
    return NextResponse.json({ error: result.errors?.join(" ") ?? "Could not create the import job." }, { status: 422 });
  }
  // The action already kicks the worker via after(); this is a belt-and-
  // braces kick so a job created through the API never sits unprocessed.
  after(() => runPendingSourceImportJobs());
  return NextResponse.json({ ok: true, jobId: result.jobId, message: result.message }, { status: 201 });
}
