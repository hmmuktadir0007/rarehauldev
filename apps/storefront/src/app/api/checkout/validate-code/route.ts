/**
 * POST /api/checkout/validate-code — preview discounts for a bag.
 * Server-side evaluation (never trust the client's total): resolves
 * variant prices from the DB, re-validates the code and the automatic
 * discounts, and returns the discount that would apply at order time.
 * Nothing is recorded here — usage is only written when the order is
 * created. An invalid code returns the spec's exact message (§15),
 * with no hints.
 */
import { logError } from "@/lib/log";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@ecommerce/db/client";
import { evaluateDiscountsForOrder, DiscountValidationError } from "@ecommerce/db/discounts";
import { auth } from "@/lib/auth";

const bodySchema = z.object({
  code: z.string().trim().max(30).optional(),
  lines: z
    .array(z.object({ variantId: z.string().min(1), quantity: z.number().int().min(1).max(10) }))
    .min(1)
    .max(100),
  customerEmail: z.string().email().max(200).optional(),
});

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, message: "Request body is not valid JSON" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, message: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400 }
    );
  }
  const { code, lines } = parsed.data;

  // Signed-in customers get their own first-order / per-customer checks.
  const session = await auth().catch(() => null);
  const sessionUser = session?.user as unknown as { id?: string; accountType?: string; email?: string } | undefined;
  const customerId = sessionUser?.accountType === "customer" ? sessionUser.id : undefined;
  const customerEmail = parsed.data.customerEmail ?? sessionUser?.email;

  const variants = await prisma.variant.findMany({
    where: { id: { in: lines.map((l) => l.variantId) } },
    select: { id: true, productId: true, pricePaisa: true, status: true, product: { select: { status: true, isDeleted: true } } },
  });
  if (variants.length !== lines.length) {
    return NextResponse.json({ ok: false, message: "One of the items in your bag is no longer available" }, { status: 400 });
  }
  const byId = new Map(variants.map((v) => [v.id, v]));
  const merged = new Map<string, number>();
  for (const line of lines) merged.set(line.variantId, (merged.get(line.variantId) ?? 0) + line.quantity);
  const evalLines = [...merged.entries()].map(([variantId, quantity]) => {
    const v = byId.get(variantId)!;
    return { variantId, productId: v.productId, unitPricePaisa: v.pricePaisa, quantity };
  });
  const unavailable = variants.find((v) => v.status !== "active" || v.product.status !== "active" || v.product.isDeleted);
  if (unavailable) {
    return NextResponse.json({ ok: false, message: "One of the items in your bag is no longer available" }, { status: 400 });
  }

  try {
    const { result } = await evaluateDiscountsForOrder({
      lines: evalLines,
      shippingPaisa: 0,
      customerId: customerId ?? null,
      customerEmail: customerEmail ?? null,
      code: code ?? null,
    });
    return NextResponse.json({
      ok: true,
      code: result.codeDiscount?.code ?? null,
      discountPaisa: result.discountPaisa,
      freeShipping: result.freeShipping,
      applied: result.applied.map((a) => ({
        name: a.name,
        type: a.type,
        code: a.code,
        amountPaisa: a.amountPaisa,
        freeShipping: a.freeShipping,
      })),
    });
  } catch (e) {
    if (e instanceof DiscountValidationError) {
      return NextResponse.json({ ok: false, message: e.errors[0] ?? "This code is not valid for your order." }, { status: 200 });
    }
    logError("POST /api/checkout/validate-code failed:", e);
    return NextResponse.json({ ok: false, message: "Could not check the code. Please try again." }, { status: 500 });
  }
}
