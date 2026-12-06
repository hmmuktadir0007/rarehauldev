/**
 * GET /api/checkout/stock?variantIds=a,b — live availability for bag
 * lines (spec §3.6/§9). The checkout page re-checks stock before the
 * customer places the order, so a line that sold out or shrank since
 * it was added can be corrected with an exact message instead of a
 * failed order.
 */
import { NextResponse } from "next/server";
import { getAvailable } from "@ecommerce/db/inventory";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const ids = (params.get("variantIds") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 100);
  if (ids.length === 0) {
    return NextResponse.json({ error: "variantIds query parameter is required" }, { status: 400 });
  }
  const levels = await Promise.all(ids.map((id) => getAvailable(id)));
  return NextResponse.json({
    levels: levels.map((l) => ({
      variantId: l.variantId,
      onHand: l.onHand,
      reserved: l.reserved,
      available: l.available,
      trackInventory: l.trackInventory,
      allowBackorder: l.allowBackorder,
    })),
  });
}
