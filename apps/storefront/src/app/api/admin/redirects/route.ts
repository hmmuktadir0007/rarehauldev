/**
 * GET /api/admin/redirects — list 301 redirects (settings.view).
 * POST /api/admin/redirects — create one (settings.edit).
 */
import { NextResponse } from "next/server";
import { listRedirects, createRedirect } from "@ecommerce/db/legal";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET() {
  const gate = await requireAdminStatus("settings.view");
  if ("error" in gate) return gate.error;
  return NextResponse.json({ redirects: await listRedirects() });
}

export async function POST(req: Request) {
  const gate = await requireAdminStatus("settings.edit");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  try {
    const redirect = await createRedirect(body, gate.actor);
    return NextResponse.json({ ok: true, redirect }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not create the redirect." }, { status: 422 });
  }
}
