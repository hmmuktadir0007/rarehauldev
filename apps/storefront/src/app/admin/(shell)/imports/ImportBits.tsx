/** Shared import-job presentation (Phase 5, spec §6.2). Client-safe. */

export function kindLabel(kind: string): string {
  if (kind === "bulk-images") return "Batch images";
  if (kind === "bulk-upload-images") return "Product images";
  if (kind === "source-import") return "Source import";
  return "Bulk upload";
}

const STATUS_STYLES: Record<string, string> = {
  uploaded: "bg-[#757575]/10 text-[#555]",
  parsing: "bg-[#FFB703]/15 text-[#7A5B00]",
  awaiting_review: "bg-[#FFB703]/15 text-[#7A5B00]",
  committing: "bg-[#0E7C7B]/10 text-[#0E7C7B]",
  completed: "bg-[#007D48]/10 text-[#007D48]",
  failed: "bg-[#D30005]/10 text-[#D30005]",
  rolled_back: "bg-[#757575]/10 text-[#555]",
};

export function statusLabel(status: string): string {
  return status
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`px-2 py-1 rounded-full text-xs font-bold ${STATUS_STYLES[status] ?? "bg-[#757575]/10 text-[#555]"}`}>
      {statusLabel(status)}
    </span>
  );
}

export function ProgressBar({ pct }: { pct: number }) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 h-2 bg-[#E5E5E5] rounded-full overflow-hidden" role="progressbar" aria-valuenow={clamped} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full bg-[#111] rounded-full" style={{ width: `${clamped}%` }} />
      </div>
      <span className="text-xs font-semibold whitespace-nowrap">{clamped}%</span>
    </div>
  );
}
