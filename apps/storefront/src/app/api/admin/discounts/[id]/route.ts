/**
 * GET /api/admin/discounts/[id] — one discount (discounts.manage).
 * PATCH — update (discounts.manage). DELETE — delete, blocked while
 * the discount has been used on orders (discounts.manage).
 */
import { logError } from "@/lib/log";
import { NextResponse } from "next/server";
import {
  getDiscount,
  updateDiscount,
  deleteDiscount,
  DiscountValidationError,
} from "@ecommerce/db/discounts";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("discounts.manage");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const discount = await getDiscount(id);
  if (!discount) return NextResponse.json({ error: "Discount not found" }, { status: 404 });
  return NextResponse.json({ discount });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("discounts.manage");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  try {
    const updated = await updateDiscount(id, body, gate.actor);
    return NextResponse.json({ ok: true, discount: updated });
  } catch (e) {
    if (e instanceof DiscountValidationError) {
      return NextResponse.json({ error: e.errors.join(" "), errors: e.errors }, { status: 422 });
    }
    logError("PATCH /api/admin/discounts/[id] failed:", e);
    return NextResponse.json({ error: "Could not update the discount." }, { status: 500 });
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("discounts.manage");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  try {
    await deleteDiscount(id, gate.actor);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof DiscountValidationError) {
      return NextResponse.json({ error: e.errors.join(" "), errors: e.errors }, { status: 422 });
    }
    logError("DELETE /api/admin/discounts/[id] failed:", e);
    return NextResponse.json({ error: "Could not delete the discount." }, { status: 500 });
  }
}
