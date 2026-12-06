/**
 * POST /api/admin/imports/upload — bulk product file upload (spec §6.2).
 * Auth + `imports.run`, multipart form data, server-side size/type
 * validation. Returns the job id; the client polls the status route.
 * A failed upload can be retried without re-uploading: the client keeps
 * the file and re-POSTs, and a failed job offers Retry Parse on its page.
 */
import { NextResponse, after } from "next/server";
import { createImportJob, runPendingImportJobs, type OnExisting } from "@ecommerce/db/batch";
import { CatalogueValidationError } from "@ecommerce/db/catalogue";
import { requireAdminStatus } from "@/lib/admin-api";
import { validateImportFile } from "@/lib/import-guards";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const gate = await requireAdminStatus("imports.run");
  if ("error" in gate) return gate.error;

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Expected a multipart form upload" }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Choose a CSV or XLSX file to upload" }, { status: 400 });
  }
  const fileErrors = validateImportFile(file.name, file.size);
  if (fileErrors.length > 0) {
    return NextResponse.json({ error: fileErrors.join(" ") }, { status: 400 });
  }
  const onExistingRaw = String(form.get("onExisting") ?? "update");
  const onExisting: OnExisting = onExistingRaw === "skip" || onExistingRaw === "fail" ? onExistingRaw : "update";
  const createCategories = form.get("createCategories") === "on" || form.get("createCategories") === "true";
  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const job = await createImportJob({
      buffer,
      fileName: file.name,
      mimeType: file.type,
      onExisting,
      createCategories,
      actor: gate.actor as never,
    });
    after(() => runPendingImportJobs());
    return NextResponse.json({ jobId: job.id, duplicateOfFile: job.duplicateOfFile }, { status: 201 });
  } catch (e) {
    if (e instanceof CatalogueValidationError) {
      return NextResponse.json({ error: e.errors.join(" ") }, { status: 400 });
    }
    return NextResponse.json({ error: e instanceof Error ? e.message : "Upload failed" }, { status: 400 });
  }
}
