"use server";
/**
 * Admin server actions for batch imports (Phase 5, spec §6.2). Every
 * action authenticates via Auth.js and enforces `imports.run` (upload /
 * commit / rollback / retry) or `imports.review` (read / preview)
 * server-side before touching the batch service; the service validates,
 * runs the work and writes the audit entries. Errors are returned as
 * data (never thrown) so the forms can show inline errors.
 *
 * The background worker is kicked with Next.js `after()` so the request
 * returns immediately and the job runs with progress on its row — never
 * awaited in a request.
 */
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import {
  createImageBatchJob,
  createImportJob,
  getImportJob,
  jobToView,
  requestCommit,
  requestImageBatchCommit,
  retryParseJob,
  rollbackImportJob,
  runPendingImportJobs,
  type ImportJobView,
  type OnExisting,
} from "@ecommerce/db/batch";
import { CatalogueValidationError } from "@ecommerce/db/catalogue";
import { prisma } from "@ecommerce/db";
import { actor } from "./admin-actions";
import { validateImageBatchFiles, validateImportFile } from "./import-guards";

export interface ImportActionResult {
  ok: boolean;
  errors?: string[];
  message?: string;
  jobId?: string;
  /** Image batch: files rejected at upload time (non-image / oversize). */
  rejected?: Array<{ name: string; reason: string }>;
  rolledBack?: number;
  skipped?: Array<{ handle: string; reason: string }>;
}

function toResult(e: unknown): ImportActionResult {
  if (e instanceof CatalogueValidationError) {
    return { ok: false, errors: e.errors };
  }
  return { ok: false, errors: [e instanceof Error ? e.message : "Something went wrong. Please try again."] };
}

function revalidateImports(jobId?: string) {
  revalidatePath("/admin/imports");
  if (jobId) revalidatePath(`/admin/imports/${jobId}`);
  revalidatePath("/admin/audit");
}

/**
 * All import jobs, newest first — every kind (bulk-upload, bulk-images
 * and the per-product bulk-upload-images children). The service's
 * listImportJobs() only returns bulk-upload jobs, so this lists from
 * Prisma directly and reuses the service's jobToView shape.
 */
export async function listImportJobsAction(): Promise<
  { jobs: ImportJobView[] } | { error: string }
> {
  const gate = await actor("imports.review");
  if ("error" in gate) return { error: gate.error.errors?.join(" ") ?? "Not authorised." };
  const jobs = await prisma.importJob.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  return { jobs: jobs.map((j) => jobToView(j)) };
}

export async function getImportJobAction(id: string): Promise<
  { job: ImportJobView } | { error: string }
> {
  const gate = await actor("imports.review");
  if ("error" in gate) return { error: gate.error.errors?.join(" ") ?? "Not authorised." };
  const job = await getImportJob(id);
  if (!job) return { error: "Import job not found." };
  return { job };
}

/** Create an import job from a multipart upload (CSV/XLSX). */
export async function createImportJobAction(formData: FormData): Promise<ImportActionResult> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  const file = formData.get("file");
  if (!(file instanceof File)) {
    return { ok: false, errors: ["Choose a CSV or XLSX file to upload."] };
  }
  const fileErrors = validateImportFile(file.name, file.size);
  if (fileErrors.length > 0) return { ok: false, errors: fileErrors };
  const onExistingRaw = String(formData.get("onExisting") ?? "update");
  const onExisting: OnExisting = onExistingRaw === "skip" || onExistingRaw === "fail" ? onExistingRaw : "update";
  const createCategories = formData.get("createCategories") === "on" || formData.get("createCategories") === "true";
  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const job = await createImportJob({
      buffer,
      fileName: file.name,
      mimeType: file.type,
      onExisting,
      createCategories,
      actor: gate.actor,
    });
    after(() => runPendingImportJobs());
    revalidateImports(job.id);
    return { ok: true, jobId: job.id, message: "Upload received — parsing started." };
  } catch (e) {
    return toResult(e);
  }
}

/** Re-parse a failed job without re-uploading (spec §6.2). */
export async function retryParseJobAction(jobId: string): Promise<ImportActionResult> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  try {
    await retryParseJob(jobId, gate.actor);
    after(() => runPendingImportJobs());
    revalidateImports(jobId);
    return { ok: true, message: "Parsing started again." };
  } catch (e) {
    return toResult(e);
  }
}

/** Ask the worker to commit a reviewed job. `validOnly` imports only the
 *  rows without errors; without it a job with any error cannot commit. */
export async function requestCommitAction(jobId: string, validOnly: boolean): Promise<ImportActionResult> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  try {
    await requestCommit(jobId, gate.actor, validOnly);
    after(() => runPendingImportJobs());
    revalidateImports(jobId);
    return { ok: true, message: validOnly ? "Committing the valid rows." : "Committing the import." };
  } catch (e) {
    return toResult(e);
  }
}

/** Roll a completed batch back (within 24h, blocked when ordered). */
export async function rollbackImportJobAction(jobId: string): Promise<ImportActionResult> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  try {
    const { rolledBack, skipped } = await rollbackImportJob(jobId, gate.actor);
    revalidateImports(jobId);
    return {
      ok: true,
      rolledBack,
      skipped,
      message:
        skipped.length > 0
          ? `Rolled back ${rolledBack} product${rolledBack === 1 ? "" : "s"}; ${skipped.length} left as-is.`
          : `Rolled back ${rolledBack} product${rolledBack === 1 ? "" : "s"}.`,
    };
  } catch (e) {
    return toResult(e);
  }
}

/** Create a batch image job from a multipart multi-file upload. */
export async function createImageBatchJobAction(formData: FormData): Promise<ImportActionResult> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  const files = formData.getAll("files").filter((f): f is File => f instanceof File);
  const batchErrors = validateImageBatchFiles(files.length);
  if (batchErrors.length > 0) return { ok: false, errors: batchErrors };
  try {
    const buffers = await Promise.all(
      files.map(async (f) => ({ buffer: Buffer.from(await f.arrayBuffer()), fileName: f.name, mimeType: f.type })),
    );
    const job = await createImageBatchJob({ files: buffers, actor: gate.actor });
    after(() => runPendingImportJobs());
    revalidateImports(job.id);
    const row = await prisma.importJob.findUnique({ where: { id: job.id }, select: { parsedData: true } });
    const stored = ((row?.parsedData ?? {}) as { files?: Array<{ name: string; rejected?: string }> }).files ?? [];
    const rejected = stored
      .filter((f) => f.rejected)
      .map((f) => ({ name: f.name, reason: f.rejected as string }));
    return { ok: true, jobId: job.id, rejected, message: "Images uploaded — matching started." };
  } catch (e) {
    return toResult(e);
  }
}

/** Confirm a reviewed image batch — the worker attaches the matches. */
export async function requestImageBatchCommitAction(jobId: string): Promise<ImportActionResult> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  try {
    await requestImageBatchCommit(jobId, gate.actor);
    after(() => runPendingImportJobs());
    revalidateImports(jobId);
    return { ok: true, message: "Attaching the matched images." };
  } catch (e) {
    return toResult(e);
  }
}
