/**
 * POST /api/newsletter — newsletter sign-up (Phase 3).
 * { email, locale? } — upserts by email (update locale on re-sign-up).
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
    return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  }
  const raw = (body as { email?: unknown; locale?: unknown } | null) ?? {};
  const email = typeof raw.email === "string" ? normalizeEmail(raw.email) : "";
  const locale = raw.locale === "bn" ? "bn" : "en";
  if (!isValidEmail(email) || email.length > 254) {
    return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  }
  await prisma.newsletterSubscriber.upsert({
    where: { email },
    update: { locale },
    create: { email, locale },
  });
  return NextResponse.json({ ok: true });
}
