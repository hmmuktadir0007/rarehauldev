/**
 * GET /api/admin/sources/items/[id] — one review-queue item (imports.review).
 * PATCH /api/admin/sources/items/[id] — save draft edits (imports.run):
 * { title?, description?, prices?: { sku: paisa }, variants?: [...],
 *   sizeChartId?: string | null, machineTranslated?: boolean }.
 * Entering a price for every variant of a priceless item creates its
 * draft product (see the service's updateSourceImportDraft).
 */
import { NextResponse } from "next/server";
import { requireAdminStatus, readJson } from "@/lib/admin-api";
import {
  getSourceImportItemAction,
  updateSourceImportDraftAction,
} from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("imports.review");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const result = await getSourceImportItemAction(id);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: 404 });
  return NextResponse.json(result);
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const result = await updateSourceImportDraftAction(id, body);
  if (!result.ok) return NextResponse.json({ error: result.errors?.join(" ") ?? "Could not save the draft." }, { status: 422 });
  return NextResponse.json({ ok: true, item: result.item, message: result.message });
}
