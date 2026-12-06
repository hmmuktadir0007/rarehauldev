/**
 * POST /api/notify-me — back-in-stock notification request (Phase 3).
 * { email, variantId, productHandle } — records the request only.
 * No email is sent: sending arrives in a later phase.
 */
import { NextResponse } from "next/server";
import { prisma } from "@ecommerce/db/client";
import { isValidEmail, normalizeEmail } from "@/lib/customers";

export async function POST(req: Request) {
  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const raw = (body as { email?: unknown; variantId?: unknown; productHandle?: unknown } | null) ?? {};
  const email = typeof raw.email === "string" ? normalizeEmail(raw.email) : "";
  const variantId = typeof raw.variantId === "string" ? raw.variantId.trim() : "";
  const productHandle = typeof raw.productHandle === "string" ? raw.productHandle.trim() : "";
  if (!isValidEmail(email)) {
    return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  }
  if (!variantId || !productHandle) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  await prisma.stockNotifyRequest.create({
    data: { email, variantId, productHandle },
  });
  return NextResponse.json({ ok: true });
}
