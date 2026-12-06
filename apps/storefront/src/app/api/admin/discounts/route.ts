/**
 * GET /api/admin/discounts — list discounts (discounts.manage).
 * POST /api/admin/discounts — create a discount (discounts.manage);
 * the body is the service-shaped input (ISO dates, integer paisa).
 */
import { logError } from "@/lib/log";
import { NextResponse } from "next/server";
import { listDiscounts, createDiscount, DiscountValidationError } from "@ecommerce/db/discounts";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET() {
  const gate = await requireAdminStatus("discounts.manage");
  if ("error" in gate) return gate.error;
  const discounts = await listDiscounts();
  return NextResponse.json({ discounts });
}

export async function POST(req: Request) {
  const gate = await requireAdminStatus("discounts.manage");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  try {
    const created = await createDiscount(body, gate.actor);
    return NextResponse.json({ ok: true, discount: created }, { status: 201 });
  } catch (e) {
    if (e instanceof DiscountValidationError) {
      return NextResponse.json({ error: e.errors.join(" "), errors: e.errors }, { status: 422 });
    }
    logError("POST /api/admin/discounts failed:", e);
    return NextResponse.json({ error: "Could not create the discount." }, { status: 500 });
  }
}
