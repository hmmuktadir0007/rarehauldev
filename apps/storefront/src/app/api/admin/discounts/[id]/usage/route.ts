/**
 * GET /api/admin/discounts/[id]/usage — usage history for one discount
 * (discounts.manage): order number, customer, amount, date.
 */
import { NextResponse } from "next/server";
import { getDiscount, listDiscountUsage } from "@ecommerce/db/discounts";
import { requireAdminStatus } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAdminStatus("discounts.manage");
  if ("error" in gate) return gate.error;
  const { id } = await params;
  const discount = await getDiscount(id);
  if (!discount) return NextResponse.json({ error: "Discount not found" }, { status: 404 });
  const usage = await listDiscountUsage(id);
  return NextResponse.json({ discount: { id: discount.id, code: discount.code, name: discount.name }, usage });
}
