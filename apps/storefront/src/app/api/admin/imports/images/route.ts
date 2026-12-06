/**
 * POST /api/admin/imports/images — batch image upload (spec §6.2).
 * Auth + `imports.run`, multipart multi-file. Each file is validated by
 * the service (non-image / oversize files are recorded as rejected and
 * the rest continue); the response lists the rejected files with their
 * reasons and the job id, whose page shows the match preview.
 */
import { NextResponse, after } from "next/server";
import { createImageBatchJob, runPendingImportJobs } from "@ecommerce/db/batch";
import { CatalogueValidationError } from "@ecommerce/db/catalogue";
import { prisma } from "@ecommerce/db";
import { requireAdminStatus } from "@/lib/admin-api";
import { validateImageBatchFiles } from "@/lib/import-guards";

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
  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  const batchErrors = validateImageBatchFiles(files.length);
  if (batchErrors.length > 0) {
    return NextResponse.json({ error: batchErrors.join(" ") }, { status: 400 });
  }
  try {
    const buffers = await Promise.all(
      files.map(async (f) => ({ buffer: Buffer.from(await f.arrayBuffer()), fileName: f.name, mimeType: f.type })),
    );
    const job = await createImageBatchJob({ files: buffers, actor: gate.actor as never });
    after(() => runPendingImportJobs());
    const row = await prisma.importJob.findUnique({ where: { id: job.id }, select: { parsedData: true } });
    const stored = ((row?.parsedData ?? {}) as { files?: Array<{ name: string; rejected?: string }> }).files ?? [];
    const rejected = stored
      .filter((f) => f.rejected)
      .map((f) => ({ name: f.name, reason: f.rejected as string }));
    return NextResponse.json({ jobId: job.id, rejected }, { status: 201 });
  } catch (e) {
    if (e instanceof CatalogueValidationError) {
      return NextResponse.json({ error: e.errors.join(" ") }, { status: 400 });
    }
    return NextResponse.json({ error: e instanceof Error ? e.message : "Upload failed" }, { status: 400 });
  }
}
