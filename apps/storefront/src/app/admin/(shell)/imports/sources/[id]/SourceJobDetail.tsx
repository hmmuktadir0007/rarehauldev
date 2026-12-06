"use client";
/**
 * Source-import job detail (spec §8.3/§8.6): live progress (polls the
 * job route every 2 s while the job is active), totals + duration from
 * the report, per-item statuses + reasons, retry-failed (with the
 * retry-limit state), resume for paused jobs, error-CSV download, and
 * bulk publish of imported items behind the rights tick.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { adapterLabel, formatBdt, sourceItemStatusLabel } from "@/lib/source-import-ui";
import { formatDhakaDateTime, formatDuration } from "@/lib/format-dhaka";
import { ProgressBar, StatusBadge } from "../../ImportBits";
import type { SourceImportItemView, SourceImportJobReport, SourceImportJobView } from "@/lib/admin-source-imports";

const ACTIVE_STATUSES = ["uploaded", "parsing", "paused"];

interface JobData {
  job: SourceImportJobView;
  items: SourceImportItemView[];
  report: SourceImportJobReport;
}

export default function SourceJobDetail({ initial, canRun }: { initial: JobData; canRun: boolean }) {
  const [data, setData] = useState<JobData>(initial);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rights, setRights] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const { job, items, report } = data;
  const active = ACTIVE_STATUSES.includes(job.status);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/sources/jobs/${job.id}`);
      if (!res.ok) return;
      setData(await res.json());
    } catch {
      // Polling failure is not fatal — the next tick retries.
    }
  }, [job.id]);

  useEffect(() => {
    if (!active) return;
    timer.current = setInterval(refresh, 2000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [active, refresh]);

  async function post(path: string, body?: unknown) {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { ok: res.ok, json: await res.json().catch(() => ({})) as Record<string, unknown> };
  }

  async function doRetry() {
    setBusy("retry");
    setError(null);
    const { ok, json } = await post(`/api/admin/sources/jobs/${job.id}/retry`);
    setBusy(null);
    if (!ok) setError(String(json.error ?? "Retry failed."));
    else {
      setNotice(String(json.message ?? "Retry started."));
      await refresh();
    }
  }

  async function doResume() {
    setBusy("resume");
    setError(null);
    const { ok, json } = await post(`/api/admin/sources/jobs/${job.id}/resume`);
    setBusy(null);
    if (!ok) setError(String(json.error ?? "Resume failed."));
    else {
      setNotice(String(json.message ?? "Job resumed."));
      await refresh();
    }
  }

  async function doBulkPublish() {
    if (!rights) {
      setError("Tick 'I have the rights to publish these images and text' before publishing.");
      return;
    }
    const ids = [...selected];
    if (ids.length === 0) {
      setError("Select at least one imported item to publish.");
      return;
    }
    setBusy("publish");
    setError(null);
    const { ok, json } = await post("/api/admin/sources/items/publish", { ids, rightsConfirmed: true });
    setBusy(null);
    if (!ok && (json.published as number | undefined) === 0) {
      setError(String(json.error ?? "Publish failed."));
    } else {
      setNotice(String(json.message ?? "Published."));
      setSelected(new Set());
      setRights(false);
      await refresh();
    }
  }

  const failedItems = items.filter((i) => i.status === "failed");
  const maxRetryUsed = failedItems.length > 0 && failedItems.every((i) => i.retryCount >= 3);
  const publishable = items.filter((i) => i.status === "imported");
  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 text-sm">{error}</div>
      )}
      {notice && (
        <div role="status" className="bg-[#007D48]/5 border border-[#007D48] rounded p-3 text-sm">{notice}</div>
      )}

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <p className="text-sm text-[var(--color-text-muted)]">Adapter: <strong className="text-[#111]">{adapterLabel(job.adapterId)}</strong> · Duplicate rule: <strong className="text-[#111]">{job.onDuplicate === "prices" ? "Update prices and stock only" : job.onDuplicate === "everything" ? "Update everything" : "Skip duplicates"}</strong></p>
            <p className="text-sm text-[var(--color-text-muted)] mt-1">Created {formatDhakaDateTime(job.createdAt)}{job.startedAt ? ` · started ${formatDhakaDateTime(job.startedAt)}` : ""}{job.completedAt ? ` · finished ${formatDhakaDateTime(job.completedAt)}` : ""}</p>
          </div>
          <StatusBadge status={job.status} />
        </div>
        <div className="mt-4"><ProgressBar pct={job.progressPct} /></div>
        <p className="text-sm text-[var(--color-text-muted)] mt-2">
          {job.processedRows} of {job.totalRows} refs processed
          {report.durationMs !== null ? ` · took ${formatDuration(report.durationMs)}` : ""}
          {active ? " · updating live" : ""}
        </p>
        <div className="flex gap-2 mt-4 flex-wrap">
          {job.status === "paused" && canRun && (
            <button type="button" className="btn !py-2" disabled={busy === "resume"} onClick={doResume}>
              {busy === "resume" ? "Resuming…" : "Resume job"}
            </button>
          )}
          {failedItems.length > 0 && canRun && (
            <button type="button" className="btn btn--secondary !py-2" disabled={busy === "retry"} onClick={doRetry}>
              {busy === "retry" ? "Retrying…" : `Retry ${failedItems.length} failed item${failedItems.length === 1 ? "" : "s"}`}
            </button>
          )}
          {job.errorReportKey && (
            <a href={`/api/admin/sources/jobs/${job.id}/errors.csv`} className="btn btn--secondary !py-2">Download error CSV</a>
          )}
        </div>
        {failedItems.length > 0 && (
          <p className="text-sm text-[var(--color-text-muted)] mt-3">
            Retry limit: 3 per item, with a delay between tries (60s, then 120s, then 240s).{" "}
            {maxRetryUsed
              ? "Every failed item has reached the retry limit — they stay failed with “retry limit reached”."
              : `Retries used so far: ${failedItems.map((i) => `${i.ref.slice(0, 24)}: ${i.retryCount}/3`).join(", ")}.`}
          </p>
        )}
        {job.status === "paused" && (
          <p className="text-sm mt-3 bg-[#FFB703]/10 border border-[#FFB703]/40 rounded p-3">
            This job ran longer than 30 minutes, so it stopped after the current item and saved its progress.
            Resume it to continue where it left off.
          </p>
        )}
      </div>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold">Report</h2>
        <div className="flex gap-4 mt-2 text-sm flex-wrap">
          {Object.entries(report.totals).map(([key, value]) => (
            <span key={key}>{sourceItemStatusLabel(key)}: <strong>{value}</strong></span>
          ))}
        </div>
      </div>

      {publishable.length > 0 && canRun && (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
          <h2 className="font-bold">Publish imported items</h2>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">
            {selected.size} of {publishable.length} imported item{publishable.length === 1 ? "" : "s"} selected.
            Publishing makes the draft product live on the storefront.
          </p>
          <label className="flex gap-2 items-start mt-3 text-sm">
            <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} className="mt-1" />
            <span>I have the rights to publish these images and text</span>
          </label>
          <button type="button" className="btn mt-3 !py-2" disabled={busy === "publish"} onClick={doBulkPublish}>
            {busy === "publish" ? "Publishing…" : `Publish selected (${selected.size})`}
          </button>
        </div>
      )}

      <div className="bg-white border border-[#E5E5E5] rounded-lg overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
              {publishable.length > 0 && canRun && <th className="p-3"><span className="sr-only">Select</span></th>}
              <th className="p-3">Reference</th>
              <th className="p-3">Status</th>
              <th className="p-3">Reason</th>
              <th className="p-3">Price alert</th>
              <th className="p-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} className="border-b border-[#E5E5E5] last:border-0">
                {publishable.length > 0 && canRun && (
                  <td className="p-3">
                    {item.status === "imported" && (
                      <input type="checkbox" aria-label={`Select ${item.ref}`} checked={selected.has(item.id)} onChange={() => toggle(item.id)} />
                    )}
                  </td>
                )}
                <td className="p-3">
                  <Link href={`/admin/imports/sources/items/${item.id}`} className="font-semibold hover:underline break-all">
                    {item.draft?.title ?? item.ref}
                  </Link>
                  <span className="block text-[var(--color-text-muted)] text-xs break-all">{item.ref.length > 120 ? `${item.ref.slice(0, 120)}…` : item.ref}</span>
                  {item.draft && (
                    <span className="block text-[var(--color-text-muted)] text-xs mt-1">
                      {item.draft.variants.length} variant{item.draft.variants.length === 1 ? "" : "s"}
                      {item.draft.variants[0] ? ` · from ${formatBdt(item.draft.variants[0].finalPaisa)}` : ""}
                    </span>
                  )}
                </td>
                <td className="p-3"><StatusBadge status={item.status} /></td>
                <td className="p-3 max-w-md">{item.reason ?? "—"}</td>
                <td className="p-3">{item.priceAlert ? <span className="font-bold text-[#D30005]">Price changed</span> : "—"}</td>
                <td className="p-3 whitespace-nowrap">
                  <Link href={`/admin/imports/sources/items/${item.id}`} className="underline">Review</Link>
                  {item.product && (
                    <>
                      {" · "}
                      <Link href={`/products/${item.product.handle}`} className="underline">View product</Link>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {items.length === 0 && <p className="p-5 text-sm text-[var(--color-text-muted)]">No items in this job yet.</p>}
      </div>
    </div>
  );
}
