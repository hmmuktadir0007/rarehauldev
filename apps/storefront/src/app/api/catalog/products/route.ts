/**
 * Public catalogue lookup for client components (bag drawer / bag page).
 * GET /api/catalog/products?handles=a,b — returns the SeedProduct shape
 * for the requested handles, DB first with the seed fallback.
 */
import { NextResponse } from "next/server";
import { getProducts } from "@/lib/catalog-server";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const handles = (searchParams.get("handles") ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean)
    .slice(0, 50);
  if (handles.length === 0) return NextResponse.json([]);
  const all = await getProducts();
  const wanted = new Set(handles);
  return NextResponse.json(all.filter((p) => wanted.has(p.handle)));
}
