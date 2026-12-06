/**
 * GET /api/admin/sources/credentials — credential status per adapter
 * (settings.view). Returns only { configured, masked } — never the
 * stored secret.
 */
import { NextResponse } from "next/server";
import { requireAdminStatus } from "@/lib/admin-api";
import { getSourceCredentialStatusesAction } from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function GET() {
  const gate = await requireAdminStatus("settings.view");
  if ("error" in gate) return gate.error;
  const result = await getSourceCredentialStatusesAction();
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: 403 });
  return NextResponse.json({ credentials: result.statuses });
}
