/**
 * PATCH /api/admin/settings/payments/[gateway] — save one payment gateway
 * (Owner-only: settings.payments). Body: { enabled?, testMode?,
 * minPaisa?, maxPaisa?, codFeePaisa?, credentials? } — validated and
 * audit-logged by setPaymentGateway; credentials are AES-256-GCM encrypted.
 */
import { NextResponse } from "next/server";
import { setPaymentGateway } from "@ecommerce/db/settings";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ gateway: string }> }) {
  const { gateway } = await params;
  const gate = await requireAdminStatus("settings.payments");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  try {
    await setPaymentGateway(gateway, body, gate.actor);
    return NextResponse.json({ ok: true, gateway });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not save gateway." }, { status: 422 });
  }
}
