/**
 * GET /api/redirects/lookup?path=/old — used by the storefront
 * middleware to enforce the 301 redirect table (spec §13 Domains).
 * Public: it only ever returns a destination path (or null), never
 * any stored data. The middleware caches the response for 60 seconds.
 */
import { NextResponse } from "next/server";
import { lookupRedirect } from "@ecommerce/db/legal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const path = new URL(req.url).searchParams.get("path") ?? "";
  if (!path.startsWith("/")) return NextResponse.json({ toPath: null });
  const toPath = await lookupRedirect(path).catch(() => null);
  return NextResponse.json(
    { toPath },
    { headers: { "Cache-Control": "public, max-age=60" } },
  );
}
