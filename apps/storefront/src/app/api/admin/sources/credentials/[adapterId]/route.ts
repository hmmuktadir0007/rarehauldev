/**
 * POST /api/admin/sources/credentials/[adapterId] — save credentials
 * (settings.payments, Owner-only). Body: { plainJson: "{...}" }. The
 * JSON is validated and encrypted server-side; the response carries
 * only the masked value. DELETE — remove the stored credentials.
 */
import { NextResponse } from "next/server";
import { requireAdminStatus, readJson } from "@/lib/admin-api";
import {
  deleteSourceCredentialAction,
  saveSourceCredentialAction,
} from "@/lib/admin-source-imports";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ adapterId: string }> }) {
  const gate = await requireAdminStatus("settings.payments");
  if ("error" in gate) return gate.error;
  const { adapterId } = await params;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const result = await saveSourceCredentialAction({ adapterId, plainJson: body.plainJson });
  if (!result.ok) return NextResponse.json({ error: result.errors?.join(" ") ?? "Could not save the credentials." }, { status: 422 });
  return NextResponse.json({ ok: true, masked: result.masked, message: result.message });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ adapterId: string }> }) {
  const gate = await requireAdminStatus("settings.payments");
  if ("error" in gate) return gate.error;
  const { adapterId } = await params;
  const result = await deleteSourceCredentialAction(adapterId);
  if (!result.ok) return NextResponse.json({ error: result.errors?.join(" ") ?? "Could not delete the credentials." }, { status: 422 });
  return NextResponse.json({ ok: true, message: result.message });
}
