/**
 * GET /uploads/[...path] — disk-streaming route for locally stored
 * uploads (Phase 8 carried fix, spec §6.1/§14).
 *
 * Problem (Phase 5 finding): Next.js serves `public/` as of server
 * startup, so files written to `public/uploads/` while the production
 * server runs returned 404 until a restart. This route handler streams
 * the file from disk on every request, so an image uploaded while the
 * server runs serves 200 immediately, with no restart.
 *
 * On S3/R2 the existing path stays: those URLs never hit this route.
 * Safety: only image extensions, path-traversal protection (the
 * resolved path must stay under the uploads dir), content sniffing by
 * extension allow-list, and a 1-day public cache header.
 */
import { readFile, stat } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

export async function GET(_req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const uploadsDir = resolve(process.cwd(), "public", "uploads");
  const requested = resolve(uploadsDir, ...path);
  // Path-traversal protection: the resolved file must stay inside uploads/.
  if (requested !== uploadsDir && !requested.startsWith(uploadsDir + "/")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const ext = extname(requested).toLowerCase();
  const mime = MIME[ext];
  if (!mime) return NextResponse.json({ error: "Not found" }, { status: 404 });
  let info;
  try {
    info = await stat(requested);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!info.isFile()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const buffer = await readFile(requested);
  return new NextResponse(buffer, {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(info.size),
      "Cache-Control": "public, max-age=86400",
    },
  });
}
