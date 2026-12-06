/**
 * GET /api/admin/legal/[key] — legal page + version history (settings.view).
 * PATCH /api/admin/legal/[key] — save a new version (settings.edit).
 * POST /api/admin/legal/[key] — restore a version: { version } (settings.edit).
 */
import { NextResponse } from "next/server";
import { getLegalPage, listLegalPageVersions, saveLegalPage, restoreLegalPageVersion } from "@ecommerce/db/legal";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const gate = await requireAdminStatus("settings.view");
  if ("error" in gate) return gate.error;
  try {
    const [page, versions] = await Promise.all([getLegalPage(key), listLegalPageVersions(key)]);
    return NextResponse.json({ page, versions });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Not found" }, { status: 404 });
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const gate = await requireAdminStatus("settings.edit");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  try {
    const page = await saveLegalPage(key, body, gate.actor);
    return NextResponse.json({ ok: true, page });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not save the page." }, { status: 422 });
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const gate = await requireAdminStatus("settings.edit");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  if (typeof body.version !== "number") return NextResponse.json({ error: "version (number) is required" }, { status: 400 });
  try {
    const page = await restoreLegalPageVersion(key, body.version, gate.actor);
    return NextResponse.json({ ok: true, page });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not restore the version." }, { status: 422 });
  }
}
