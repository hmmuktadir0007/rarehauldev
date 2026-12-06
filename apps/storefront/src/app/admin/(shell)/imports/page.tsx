import Link from "next/link";
import { auth } from "@/lib/auth";
import { hasPermission } from "@ecommerce/core/rbac";
import { listImportJobsAction } from "@/lib/admin-imports";
import { formatDhakaDateTime } from "@/lib/format-dhaka";
import { ProgressBar, StatusBadge, kindLabel } from "./ImportBits";

/** Imports list (spec §6.2) — all jobs, newest first, with kind, file
 *  name, status, progress and created time (Asia/Dhaka). */
export default async function AdminImportsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role;
  if (!session?.user || !role || !hasPermission(role as never, "imports.review")) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Imports</h1>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm">
          <p>You do not have permission to view imports.</p>
        </div>
      </div>
    );
  }
  const result = await listImportJobsAction();
  const jobs = "jobs" in result ? result.jobs : [];
  const loadError = "error" in result ? result.error : null;

  return (
    <div>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <h1 className="text-2xl font-extrabold">Imports</h1>
        <div className="flex gap-2 flex-wrap">
          <Link href="/admin/imports/new" className="btn !py-2.5">New import</Link>
          <Link href="/admin/imports/images" className="btn btn--secondary !py-2.5">Batch images</Link>
        </div>
      </div>

      <div className="flex gap-4 mt-4 text-sm flex-wrap">
        <span>Template:</span>
        <a href="/api/admin/imports/template?format=csv" className="underline">Download CSV template</a>
        <a href="/api/admin/imports/template?format=xlsx" className="underline">Download XLSX template</a>
        <span className="text-[#E5E5E5]">|</span>
        <Link href="/admin/imports/sku-codes" className="underline">Item codes</Link>
        <span className="text-[#E5E5E5]">|</span>
        <Link href="/admin/imports/sources" className="underline">Import sources</Link>
        <Link href="/admin/imports/sources/new" className="underline">New source import</Link>
        <Link href="/admin/imports/sources/mappings" className="underline">Mapping dictionary</Link>
        <Link href="/admin/imports/sources/settings" className="underline">Import sources settings</Link>
      </div>

      {loadError && (
        <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 mt-6 text-sm">{loadError}</div>
      )}

      {jobs.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center">
          <p className="font-semibold text-lg">No imports yet</p>
          <p className="text-[var(--color-text-muted)] mt-1">Upload your first CSV or XLSX file to create products in bulk.</p>
          <Link href="/admin/imports/new" className="btn mt-4 inline-block">Upload your first file</Link>
        </div>
      ) : (
        <div className="bg-white border border-[#E5E5E5] rounded-lg mt-6 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                <th className="p-3">File</th>
                <th className="p-3">Kind</th>
                <th className="p-3">Status</th>
                <th className="p-3">Progress</th>
                <th className="p-3">Created</th>
                <th className="p-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.id} className="border-b border-[#E5E5E5] last:border-0">
                  <td className="p-3">
                    <Link href={job.kind === "source-import" ? `/admin/imports/sources/${job.id}` : `/admin/imports/${job.id}`} className="font-semibold hover:underline">{job.fileName}</Link>
                    <span className="block text-[var(--color-text-muted)] text-xs">{(job.fileSizeBytes / 1024).toFixed(1)} KB · {job.totalRows > 0 ? `${job.totalRows} rows` : "—"}</span>
                  </td>
                  <td className="p-3">{kindLabel(job.kind)}</td>
                  <td className="p-3"><StatusBadge status={job.status} /></td>
                  <td className="p-3 min-w-32"><ProgressBar pct={job.progressPct} /></td>
                  <td className="p-3 whitespace-nowrap">{formatDhakaDateTime(job.createdAt)}</td>
                  <td className="p-3 whitespace-nowrap">
                    <Link href={job.kind === "source-import" ? `/admin/imports/sources/${job.id}` : `/admin/imports/${job.id}`} className="underline">View</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-sm text-[var(--color-text-muted)] mt-6">
        Spec §8: only import from sources that allow it, using their official APIs with the store&apos;s own
        credentials. The server never scrapes a site, never bypasses login walls, CAPTCHAs or rate limits.
        Import from a website or paste product data at{" "}
        <Link href="/admin/imports/sources" className="underline">Import sources</Link> — every import lands
        as a draft in the review queue and is only published after the rights confirmation.
      </p>
    </div>
  );
}
