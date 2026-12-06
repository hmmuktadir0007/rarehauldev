/**
 * GET /api/admin/sources/mappings — attribute mappings (imports.review),
 * optional ?adapter= filter. POST — add or update one mapping
 * (imports.run). Uniqueness is adapter + source attribute + source
 * value; saving the same triple updates the store value.
 */
import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { requireAdminStatus, readJson } from "@/lib/admin-api";
import {
  listAttributeMappingsAction,
  upsertAttributeMappingAction,
} from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const gate = await requireAdminStatus("imports.review");
  if ("error" in gate) return gate.error;
  const adapterId = req.nextUrl.searchParams.get("adapter") ?? undefined;
  const result = await listAttributeMappingsAction(adapterId);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: 403 });
  return NextResponse.json({ mappings: result.mappings });
}

export async function POST(req: Request) {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const result = await upsertAttributeMappingAction(body);
  if (!result.ok) return NextResponse.json({ error: result.errors?.join(" ") ?? "Could not save the mapping." }, { status: 422 });
  return NextResponse.json({ ok: true, message: result.message }, { status: 201 });
}
