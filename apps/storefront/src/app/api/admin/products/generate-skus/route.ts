/**
 * GET /api/admin/products/generate-skus — preview: how many variants are
 * missing SKUs (products.edit). Accepts ?productIds=a,b.
 * POST /api/admin/products/generate-skus — generate them (products.edit).
 * Body: { productIds?: string[] }. Returns the generated codes.
 */
import { NextResponse } from "next/server";
import { countMissingSkus, generateMissingSkus } from "@ecommerce/db/skucodes";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

function parseIds(req: Request): string[] | undefined {
  const raw = new URL(req.url).searchParams.get("productIds");
  if (!raw) return undefined;
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

export async function GET(req: Request) {
  const gate = await requireAdminStatus("products.edit");
  if ("error" in gate) return gate.error;
  const missing = await countMissingSkus(parseIds(req));
  return NextResponse.json({ missing });
}

export async function POST(req: Request) {
  const gate = await requireAdminStatus("products.edit");
  if ("error" in gate) return gate.error;
  let productIds: string[] | undefined;
  try {
    const body = await readJson(req);
    if (!("error" in body) && Array.isArray(body.productIds)) productIds = body.productIds as string[];
  } catch {
    // No body is fine — generate for all products.
  }
  const result = await generateMissingSkus(gate.actor, productIds);
  return NextResponse.json({ ok: true, ...result });
}
