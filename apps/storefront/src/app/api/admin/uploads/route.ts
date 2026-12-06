/**
 * POST /api/admin/uploads — image upload (spec §6.1/§8).
 * Auth + `products.create`/`products.edit` permission, multipart form
 * data, per-file content-sniff validation, sharp resizing via the DB
 * image pipeline, JSON response with per-file success/error so the form
 * can retry failed files only. Client uses XHR for progress.
 */
import { NextResponse } from "next/server";
import { hasPermission } from "@ecommerce/core/rbac";
import { processImage } from "@ecommerce/db/image-processing";
import { storageFromEnv } from "@ecommerce/db/storage";
import { auth } from "@/lib/auth";

export const runtime = "nodejs";

const MAX_FILES = 20;

export async function POST(req: Request) {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role;
  if (!session?.user || !role || (!hasPermission(role as never, "products.create") && !hasPermission(role as never, "products.edit"))) {
    return NextResponse.json({ error: "Not authorised" }, { status: 403 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Expected a multipart form upload" }, { status: 400 });
  }
  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (files.length === 0) return NextResponse.json({ error: "No files uploaded" }, { status: 400 });
  if (files.length > MAX_FILES) {
    return NextResponse.json({ error: `At most ${MAX_FILES} files per upload` }, { status: 400 });
  }

  const uploadsRoot = process.cwd() + "/public";
  const storage = storageFromEnv({ uploadsRoot });
  const results: Array<
    | { ok: true; name: string; url: string; width: number; height: number; fileSize: number; warning?: string }
    | { ok: false; name: string; error: string }
  > = [];

  for (const file of files) {
    try {
      const buffer = Buffer.from(await file.arrayBuffer());
      const processed = await processImage(
        { buffer, filename: file.name, existingCount: 0, prefix: `tmp/${Date.now()}` },
        storage
      );
      results.push({
        ok: true,
        name: file.name,
        url: processed.url,
        width: processed.width,
        height: processed.height,
        fileSize: processed.bytes,
        warning: processed.warning ?? undefined,
      });
    } catch (e) {
      results.push({ ok: false, name: file.name, error: e instanceof Error ? e.message : "Upload failed" });
    }
  }
  return NextResponse.json({ results });
}
