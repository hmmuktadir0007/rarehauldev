"use client";
/**
 * Import job detail (Phase 5, spec §6.2): live status with polling while
 * parsing/committing, preview + error table + commit when awaiting
 * review, report + rollback when completed, retry when failed. Image
 * batches show the match preview and a confirm step instead.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ImportJobView } from "@ecommerce/db/batch";
import {
  requestCommitAction,
  requestImageBatchCommitAction,
  retryParseJobAction,
  rollbackImportJobAction,
} from "@/lib/admin-imports";
import { formatDhakaDateTime, formatDuration } from "@/lib/format-dhaka";
import { ProgressBar, StatusBadge, kindLabel } from "../ImportBits";

const POLLING = new Set(["uploaded", "parsing", "committing"]);

interface PreviewCounts {
  totalRows: number;
  totalProducts: number;
  productsToCreate: number;
  productsToUpdate: number;
  productsToSkip: number;
  productsToFail: number;
  variantsToCreate: number;
  variantsToUpdate: number;
  rowsWithErrors: number;
}

interface PreviewProduct {
  handle: string;
  title: string;
  action: string;
  variants: number;
  rows: number[];
  hasErrors: boolean;
}

interface ImageMatch {
  fileName: string;
  stem: string;
  match: { type: "variant" | "product"; sku?: string; handle?: string; productId: string; productTitle: string } | null;
  reason: string | null;
  rejected?: string;
}

interface ReportEntry {
  handle: string;
  title: string;
  productId?: string;
  reason?: string;
  /** Item codes auto-generated for blank-SKU rows (e.g. RH-TSH-0001). */
  generatedSkus?: string[];
}

interface ImageReportEntry {
  handle: string;
  url: string;
  ok: boolean;
  error?: string;
}

const ROLLBACK_WINDOW_MS = 24 * 60 * 60 * 1000;

export default function ImportJobDetail({ initialJob }: { initialJob: ImportJobView }) {
  const router = useRouter();
  const [job, setJob] = useState<ImportJobView>(initialJob);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pollError, setPollError] = useState(false);
  const [validOnly, setValidOnly] = useState(false);
  const [confirmRollback, setConfirmRollback] = useState(false);
  const jobRef = useRef(job);
  jobRef.current = job;

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/imports/${initialJob.id}/status`);
      if (!res.ok) {
        setPollError(true);
        return;
      }
      const data = (await res.json()) as ImportJobView;
      setPollError(false);
      setJob(data);
    } catch {
      setPollError(true);
    }
  }, [initialJob.id]);

  useEffect(() => {
    if (!POLLING.has(jobRef.current.status)) return;
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [job.status, refresh]);

  const run = async (fn: () => Promise<{ ok: boolean; errors?: string[]; message?: string; skipped?: Array<{ handle: string; reason: string }> }>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await fn();
    setBusy(false);
    if (res.ok) {
      setNotice(res.message ?? "Done.");
      if (res.skipped && res.skipped.length > 0) {
        setNotice(`${res.message ?? "Done."} Left as-is: ${res.skipped.map((s) => `${s.handle} (${s.reason})`).join("; ")}`);
      }
      await refresh();
      router.refresh();
    } else {
      setError((res.errors ?? ["Something went wrong."]).join(" "));
    }
  };

  const preview = (job.preview ?? null) as unknown as { counts: PreviewCounts; products: PreviewProduct[]; generatedSkus?: Array<{ handle: string; variantKey: string; sku: string }> } | null;
  const imagePreview = (job.preview ?? null) as unknown as { files: ImageMatch[]; counts: { total: number; matchedVariant: number; matchedProduct: number; unmatched: number; rejected: number } } | null;
  const report = (job.report ?? null) as unknown as
    | {
        durationMs: number;
        created: ReportEntry[];
        updated: ReportEntry[];
        skipped: ReportEntry[];
        failed: ReportEntry[];
        images: ImageReportEntry[];
        validOnly: boolean;
        attached?: number;
        results?: Array<{ name: string; stem: string; match: ImageMatch["match"]; ok: boolean; error?: string; imageUrl?: string; productId?: string }>;
      }
    | null;
  const errors = job.errors ?? [];
  const isImageBatch = job.kind === "bulk-images";
  const completedAt = job.completedAt ? new Date(job.completedAt) : null;
  const rollbackOpen = job.status === "completed" && !isImageBatch && completedAt !== null && Date.now() - completedAt.getTime() <= ROLLBACK_WINDOW_MS;

  return (
    <div>
      {notice && <div role="status" className="bg-[#007D48]/5 border border-[#007D48] rounded p-3 mt-6 text-sm">{notice}</div>}
      {error && <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 mt-6 text-sm">{error}</div>}
      {pollError && (
        <div role="status" className="bg-[#FFF8EC] border border-[#FFB703] rounded p-3 mt-6 text-sm">
          Live updates paused — the status could not be refreshed. Reload the page to see the latest status.
        </div>
      )}

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm space-y-2">
        <div className="flex items-center gap-3 flex-wrap">
          <StatusBadge status={job.status} />
          <span className="text-[var(--color-text-muted)]">{kindLabel(job.kind)}</span>
          {job.duplicateOfFile && (
            <span className="text-[#7A5B00] bg-[#FFB703]/15 rounded-full px-2 py-1 text-xs font-semibold">Same file imported before</span>
          )}
        </div>
        <div className="max-w-md"><ProgressBar pct={job.progressPct} /></div>
        <p>
          {job.status === "uploaded" && "Upload received — waiting for the parser."}
          {job.status === "parsing" && `Parsing row ${job.currentRow} of ${job.totalRows || "…"}…`}
          {job.status === "committing" && `Committing… ${job.processedRows} of ${job.totalRows || "…"} rows processed.`}
          {job.status === "awaiting_review" && "Parsing finished — review the preview below, then commit."}
          {job.status === "failed" && "This job failed. See the errors below — you can re-parse the stored file without uploading again."}
          {job.status === "rolled_back" && "This batch was rolled back."}
        </p>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 max-w-lg">
          <dt className="text-[var(--color-text-muted)]">Created</dt><dd>{formatDhakaDateTime(job.createdAt)}</dd>
          {job.startedAt && <><dt className="text-[var(--color-text-muted)]">Started</dt><dd>{formatDhakaDateTime(job.startedAt)}</dd></>}
          {job.completedAt && <><dt className="text-[var(--color-text-muted)]">Completed</dt><dd>{formatDhakaDateTime(job.completedAt)}</dd></>}
          {job.rolledBackAt && <><dt className="text-[var(--color-text-muted)]">Rolled back</dt><dd>{formatDhakaDateTime(job.rolledBackAt)}</dd></>}
          <dt className="text-[var(--color-text-muted)]">When a product exists</dt><dd>{job.onExisting}</dd>
          <dt className="text-[var(--color-text-muted)]">Create missing categories</dt><dd>{job.createCategories ? "Yes" : "No"}</dd>
          {job.fileSizeBytes > 0 && <><dt className="text-[var(--color-text-muted)]">File size</dt><dd>{(job.fileSizeBytes / 1024).toFixed(1)} KB</dd></>}
        </dl>
      </div>

      {/* ---- Generated item codes (blank-SKU rows, any status once parsed) ---- */}
      {preview?.generatedSkus && preview.generatedSkus.length > 0 && (
        <div className="mt-6">
          <h2 className="text-lg font-bold">Generated item codes</h2>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">
            These rows had no SKU in the file, so an item code was generated for each variant. These are the codes that will be — or were — committed.
          </p>
          <div className="bg-white border border-[#E5E5E5] rounded-lg mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                  <th className="p-3">Product</th><th className="p-3">Variant</th><th className="p-3">Item code</th>
                </tr>
              </thead>
              <tbody>
                {preview.generatedSkus.map((g) => (
                  <tr key={`${g.handle}-${g.variantKey}`} className="border-b border-[#E5E5E5] last:border-0">
                    <td className="p-3">{g.handle}</td>
                    <td className="p-3">{g.variantKey}</td>
                    <td className="p-3"><code className="font-semibold">{g.sku}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ---- Failed: errors + retry ---- */}
      {job.status === "failed" && (
        <div className="mt-6">
          <ErrorTable errors={errors} />
          <button type="button" disabled={busy} onClick={() => run(() => retryParseJobAction(job.id))} className="btn !py-2.5 mt-4">
            Retry parse
          </button>
          <p className="text-sm text-[var(--color-text-muted)] mt-2">Re-parses the file you already uploaded — no need to upload it again.</p>
        </div>
      )}

      {/* ---- Awaiting review: bulk upload preview ---- */}
      {job.status === "awaiting_review" && !isImageBatch && (
        <div className="mt-6">
          {preview ? (
            <>
              <h2 className="text-lg font-bold">Preview</h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3 text-sm">
                <Stat label="Products to create" value={preview.counts.productsToCreate} />
                <Stat label="Products to update" value={preview.counts.productsToUpdate} />
                <Stat label="Variants to create" value={preview.counts.variantsToCreate} />
                <Stat label="Variants to update" value={preview.counts.variantsToUpdate} />
                <Stat label="Products to skip" value={preview.counts.productsToSkip} />
                <Stat label="Products to fail" value={preview.counts.productsToFail} />
                <Stat label="Rows with errors" value={preview.counts.rowsWithErrors} />
                <Stat label="Total rows" value={preview.counts.totalRows} />
              </div>
              {preview.products.length > 0 && (
                <div className="bg-white border border-[#E5E5E5] rounded-lg mt-4 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                        <th className="p-3">Product</th><th className="p-3">Action</th><th className="p-3">Variants</th><th className="p-3">Rows</th><th className="p-3">Errors</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.products.map((p) => (
                        <tr key={p.handle} className="border-b border-[#E5E5E5] last:border-0">
                          <td className="p-3"><span className="font-semibold">{p.title || p.handle}</span><span className="block text-[var(--color-text-muted)] text-xs">{p.handle}</span></td>
                          <td className="p-3">{p.action}</td>
                          <td className="p-3">{p.variants}</td>
                          <td className="p-3">{p.rows.join(", ")}</td>
                          <td className="p-3">{p.hasErrors ? <span className="text-[#D30005] font-semibold">Yes</span> : "No"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ) : (
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm">
              <p>The preview is not ready yet — it appears once parsing finishes.</p>
            </div>
          )}

          <div className="mt-6">
            <ErrorTable errors={errors} jobId={job.id} />
          </div>

          <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm space-y-3">
            <h2 className="font-bold text-base">Commit this import</h2>
            {errors.length > 0 && !validOnly && (
              <p role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3">
                This file has {errors.length} row error{errors.length === 1 ? "" : "s"}. Commit is blocked until the file
                is fixed and uploaded again, or you tick “Import valid rows only” below — rows with errors are then
                skipped, and a product whose own rows error is left out entirely.
              </p>
            )}
            {errors.length > 0 && validOnly && (
              <p className="bg-[#FFF8EC] border border-[#FFB703] rounded p-3">
                “Import valid rows only” is on: {preview?.counts.rowsWithErrors ?? 0} row{preview?.counts.rowsWithErrors === 1 ? "" : "s"} with
                errors will be skipped, and products whose own rows error will be left out entirely.
              </p>
            )}
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={validOnly} onChange={(e) => setValidOnly(e.target.checked)} className="mt-0.5" />
              <span><span className="font-semibold">Import valid rows only</span>
                <span className="block text-[var(--color-text-muted)]">Skip the rows with errors and import the rest.</span>
              </span>
            </label>
            <button
              type="button"
              disabled={busy || (errors.length > 0 && !validOnly)}
              onClick={() => run(() => requestCommitAction(job.id, validOnly))}
              className="btn !py-2.5"
            >
              {busy ? "Committing…" : "Commit import"}
            </button>
          </div>
        </div>
      )}

      {/* ---- Awaiting review: image batch match preview ---- */}
      {job.status === "awaiting_review" && isImageBatch && (
        <div className="mt-6">
          <h2 className="text-lg font-bold">Match preview</h2>
          {imagePreview ? (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3 text-sm">
                <Stat label="Files" value={imagePreview.counts.total} />
                <Stat label="Matched to a variant" value={imagePreview.counts.matchedVariant} />
                <Stat label="Matched to a product" value={imagePreview.counts.matchedProduct} />
                <Stat label="Unmatched" value={imagePreview.counts.unmatched} />
                <Stat label="Rejected" value={imagePreview.counts.rejected} />
              </div>
              <div className="bg-white border border-[#E5E5E5] rounded-lg mt-4 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                      <th className="p-3">File</th><th className="p-3">Matched to</th><th className="p-3">Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {imagePreview.files.map((f) => (
                      <tr key={f.fileName} className="border-b border-[#E5E5E5] last:border-0">
                        <td className="p-3 font-semibold">{f.fileName}</td>
                        <td className="p-3">
                          {f.match ? (
                            f.match.type === "variant" ? (
                              <>Variant SKU <code>{f.match.sku}</code> — {f.match.productTitle} (<Link href={`/admin/products/${f.match.productId}`} className="underline">view product</Link>)</>
                            ) : (
                              <>Product <Link href={`/admin/products/${f.match.productId}`} className="underline">{f.match.productTitle}</Link></>
                            )
                          ) : (
                            <span className="text-[#D30005] font-semibold">Unmatched</span>
                          )}
                        </td>
                        <td className="p-3 text-[var(--color-text-muted)]">{f.rejected ?? f.reason ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-sm text-[var(--color-text-muted)] mt-3">
                File names are matched against variant SKUs first, then product handles (case-insensitive).
                Unmatched and rejected files are skipped — nothing is attached for them.
              </p>
              <button type="button" disabled={busy} onClick={() => run(() => requestImageBatchCommitAction(job.id))} className="btn !py-2.5 mt-4">
                Confirm — attach matched images
              </button>
            </>
          ) : (
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-3 text-sm">
              <p>The match preview is not ready yet — it appears once matching finishes.</p>
            </div>
          )}
        </div>
      )}

      {/* ---- Completed: report ---- */}
      {job.status === "completed" && report && (
        <div className="mt-6">
          <h2 className="text-lg font-bold">Report</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3 text-sm">
            {report.created && <Stat label="Created" value={report.created.length} />}
            {report.updated && <Stat label="Updated" value={report.updated.length} />}
            {report.skipped && <Stat label="Skipped" value={report.skipped.length} />}
            {report.failed && <Stat label="Failed" value={report.failed.length} />}
            {report.attached !== undefined && <Stat label="Images attached" value={report.attached} />}
            <Stat label="Duration" value={formatDuration(report.durationMs)} />
          </div>
          {report.validOnly && (
            <p className="text-sm text-[var(--color-text-muted)] mt-3">Committed with “Import valid rows only” — rows with errors were skipped.</p>
          )}
          <ReportList title="Created" entries={report.created ?? []} tone="ok" />
          <ReportList title="Updated" entries={report.updated ?? []} tone="ok" />
          <ReportList title="Skipped" entries={report.skipped ?? []} tone="muted" />
          <ReportList title="Failed" entries={report.failed ?? []} tone="bad" />
          {report.results && report.results.length > 0 && (
            <div className="mt-6">
              <h3 className="font-bold">Image results</h3>
              <div className="bg-white border border-[#E5E5E5] rounded-lg mt-2 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                      <th className="p-3">File</th><th className="p-3">Matched to</th><th className="p-3">Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.results.map((r) => (
                      <tr key={r.name} className="border-b border-[#E5E5E5] last:border-0">
                        <td className="p-3 font-semibold">{r.name}</td>
                        <td className="p-3">
                          {r.match
                            ? r.match.type === "variant"
                              ? <>Variant SKU <code>{r.match.sku}</code> — {r.match.productTitle}</>
                              : <>{r.match.productTitle}</>
                            : "—"}
                        </td>
                        <td className="p-3">
                          {r.ok ? (
                            <span className="text-[#007D48] font-semibold">Attached{r.imageUrl ? " ✓" : ""}</span>
                          ) : (
                            <span className="text-[#D30005]">{r.error ?? "Failed"}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {report.images && report.images.length > 0 && (
            <div className="mt-6">
              <h3 className="font-bold">Images from the file</h3>
              <ul className="bg-white border border-[#E5E5E5] rounded-lg mt-2 divide-y divide-[#E5E5E5] text-sm">
                {report.images.map((img, i) => (
                  <li key={`${img.handle}-${i}`} className="p-3">
                    {img.ok ? <span className="text-[#007D48] font-semibold">Downloaded</span> : <span className="text-[#D30005] font-semibold">Failed</span>}
                    {" — "}{img.handle} · <span className="text-[var(--color-text-muted)] break-all">{img.url}</span>
                    {img.error && <span className="block text-[#D30005]">{img.error}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {errors.length > 0 && (
            <div className="mt-6">
              <ErrorTable errors={errors} jobId={job.id} />
            </div>
          )}

          {/* Rollback */}
          {!isImageBatch && (
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm space-y-3">
              <h2 className="font-bold text-base">Roll back this batch</h2>
              {rollbackOpen ? (
                <>
                  <p className="text-[var(--color-text-muted)]">
                    Created products are deleted and updated products are restored to how they were before the import.
                    Rollback is blocked if an order has been placed for any variant in this batch — in that case the
                    rollback fails with that reason and nothing is changed.
                  </p>
                  {!confirmRollback ? (
                    <button type="button" disabled={busy} onClick={() => setConfirmRollback(true)} className="btn btn--secondary !py-2.5">
                      Roll back this import
                    </button>
                  ) : (
                    <div className="flex gap-3 items-center flex-wrap">
                      <span className="font-semibold">Roll back {report.created.length + report.updated.length} product{(report.created.length + report.updated.length) === 1 ? "" : "s"}?</span>
                      <button type="button" disabled={busy} onClick={() => { setConfirmRollback(false); run(() => rollbackImportJobAction(job.id)); }} className="btn !py-2.5">Yes, roll back</button>
                      <button type="button" disabled={busy} onClick={() => setConfirmRollback(false)} className="btn btn--secondary !py-2.5">Cancel</button>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-[var(--color-text-muted)]">
                  Batches can only be rolled back within 24 hours of completion — that window has passed for this batch.
                </p>
              )}
            </div>
          )}
        </div>
      )}
      {job.status === "completed" && !report && (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm">
          <p>The report is not available for this job.</p>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-3">
      <p className="text-2xl font-extrabold">{value}</p>
      <p className="text-[var(--color-text-muted)]">{label}</p>
    </div>
  );
}

function ErrorTable({ errors, jobId }: { errors: ImportJobView["errors"]; jobId?: string }) {
  if (errors.length === 0) {
    return (
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 text-sm">
        <p className="font-semibold">No row errors</p>
        <p className="text-[var(--color-text-muted)] mt-1">Every row passed validation.</p>
      </div>
    );
  }
  return (
    <div>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <h3 className="font-bold">Row errors ({errors.length})</h3>
        {jobId && (
          <a href={`/api/admin/imports/${jobId}/errors.csv`} className="underline text-sm">Download error report (CSV)</a>
        )}
      </div>
      <div className="bg-white border border-[#E5E5E5] rounded-lg mt-2 overflow-x-auto max-h-96 overflow-y-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)] sticky top-0 bg-white">
              <th className="p-3">Row</th><th className="p-3">Column</th><th className="p-3">Value</th><th className="p-3">Rule broken</th><th className="p-3">How to fix</th>
            </tr>
          </thead>
          <tbody>
            {errors.map((e, i) => (
              <tr key={`${e.row}-${e.column}-${i}`} className="border-b border-[#E5E5E5] last:border-0">
                <td className="p-3">{e.row === 0 ? "File" : e.row}</td>
                <td className="p-3"><code>{e.column || "—"}</code></td>
                <td className="p-3 break-all">{e.value || "—"}</td>
                <td className="p-3">{e.rule}</td>
                <td className="p-3">{e.fix}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ReportList({ title, entries, tone }: { title: string; entries: ReportEntry[]; tone: "ok" | "muted" | "bad" }) {
  if (entries.length === 0) return null;
  const color = tone === "ok" ? "text-[#007D48]" : tone === "bad" ? "text-[#D30005]" : "text-[var(--color-text-muted)]";
  return (
    <div className="mt-6">
      <h3 className={`font-bold ${color}`}>{title} ({entries.length})</h3>
      <ul className="bg-white border border-[#E5E5E5] rounded-lg mt-2 divide-y divide-[#E5E5E5] text-sm">
        {entries.map((e) => (
          <li key={e.handle} className="p-3">
            {e.productId ? (
              <Link href={`/admin/products/${e.productId}`} className="font-semibold hover:underline">{e.title}</Link>
            ) : (
              <span className="font-semibold">{e.title}</span>
            )}
            <span className="text-[var(--color-text-muted)]"> · {e.handle}</span>
            {e.generatedSkus && e.generatedSkus.length > 0 && (
              <span className="block text-[var(--color-text-muted)]">Item codes: <code className="font-semibold text-[#111]">{e.generatedSkus.join(", ")}</code></span>
            )}
            {e.reason && <span className="block text-[#D30005]">{e.reason}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
