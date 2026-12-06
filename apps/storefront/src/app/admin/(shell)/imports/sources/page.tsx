import Link from "next/link";
import { auth } from "@/lib/auth";
import { hasPermission } from "@ecommerce/core/rbac";
import { listSourceImportJobsAction } from "@/lib/admin-source-imports";
import { formatDhakaDateTime } from "@/lib/format-dhaka";
import { adapterLabel } from "@/lib/source-import-ui";
import { ProgressBar, StatusBadge } from "../ImportBits";

/** Source-import jobs list (spec §8.3) — filter by status / adapter,
 *  newest first, with progress and a link to the job detail. */
export default async function AdminSourceJobsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; adapter?: string }>;
}) {
  const params = await searchParams;
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role;
  if (!session?.user || !role || !hasPermission(role as never, "imports.review")) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Import sources</h1>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm">
          <p>You do not have permission to view imports.</p>
        </div>
      </div>
    );
  }
  const result = await listSourceImportJobsAction({
    status: params.status || undefined,
    adapterId: params.adapter || undefined,
  });
  const jobs = "jobs" in result ? result.jobs : [];
  const loadError = "error" in result ? result.error : null;
  const statuses = ["uploaded", "parsing", "paused", "completed", "failed"];
  const adapters = ["amazon-spapi", "1688-open", "manual-paste", "manual-csv", "generic-page"];

  return (
    <div>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <Link href="/admin/imports" className="text-sm underline text-[var(--color-text-muted)]">← All imports</Link>
          <h1 className="text-2xl font-extrabold">Import sources</h1>
        </div>
        <div className="flex gap-2 flex-wrap">
          <Link href="/admin/imports/sources/new" className="btn !py-2.5">New source import</Link>
          <Link href="/admin/imports/sources/mappings" className="btn btn--secondary !py-2.5">Mapping dictionary</Link>
          <Link href="/admin/imports/sources/settings" className="btn btn--secondary !py-2.5">Import sources settings</Link>
        </div>
      </div>

      <form method="get" className="flex gap-3 mt-6 flex-wrap items-end text-sm">
        <label className="flex flex-col gap-1">
          <span className="text-[var(--color-text-muted)]">Status</span>
          <select name="status" defaultValue={params.status ?? ""} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white">
            <option value="">All statuses</option>
            {statuses.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[var(--color-text-muted)]">Adapter</span>
          <select name="adapter" defaultValue={params.adapter ?? ""} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white">
            <option value="">All adapters</option>
            {adapters.map((a) => (
              <option key={a} value={a}>{adapterLabel(a)}</option>
            ))}
          </select>
        </label>
        <button type="submit" className="btn btn--secondary !py-2.5">Filter</button>
        {(params.status || params.adapter) && (
          <Link href="/admin/imports/sources" className="underline self-center">Clear filters</Link>
        )}
      </form>

      {loadError && (
        <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 mt-6 text-sm">{loadError}</div>
      )}

      {jobs.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center">
          <p className="font-semibold text-lg">No source imports yet</p>
          <p className="text-[var(--color-text-muted)] mt-1">Import a product from another website, or paste product data you already have.</p>
          <Link href="/admin/imports/sources/new" className="btn mt-4 inline-block">Start your first source import</Link>
        </div>
      ) : (
        <div className="bg-white border border-[#E5E5E5] rounded-lg mt-6 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                <th className="p-3">Job</th>
                <th className="p-3">Adapter</th>
                <th className="p-3">Duplicate rule</th>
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
                    <Link href={`/admin/imports/sources/${job.id}`} className="font-semibold hover:underline">
                      {job.totalRows} ref{job.totalRows === 1 ? "" : "s"} · {job.id.slice(0, 8)}
                    </Link>
                    <span className="block text-[var(--color-text-muted)] text-xs">{job.id}</span>
                  </td>
                  <td className="p-3">{adapterLabel(job.adapterId)}</td>
                  <td className="p-3">{job.onDuplicate === "prices" ? "Prices + stock" : job.onDuplicate === "everything" ? "Everything" : "Skip"}</td>
                  <td className="p-3"><StatusBadge status={job.status} /></td>
                  <td className="p-3 min-w-32"><ProgressBar pct={job.progressPct} /></td>
                  <td className="p-3 whitespace-nowrap">{formatDhakaDateTime(job.createdAt)}</td>
                  <td className="p-3 whitespace-nowrap">
                    <Link href={`/admin/imports/sources/${job.id}`} className="underline">View</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-sm text-[var(--color-text-muted)] mt-6">
        Spec §8: only import from sources that allow it, using their official APIs with the store&apos;s own
        credentials. The server never scrapes Amazon, 1688 or Shein, never bypasses login walls, CAPTCHAs
        or rate limits, and never auto-publishes imported content.
      </p>
    </div>
  );
}
