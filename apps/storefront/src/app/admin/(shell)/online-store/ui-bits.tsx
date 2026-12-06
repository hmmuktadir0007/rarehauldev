"use client";
/** Small shared UI bits for the theme admin pages (modal, notices, check results). */
import type { ReactNode } from "react";
import type { CheckResult } from "./theme-lib";

export function Notice({ kind, children }: { kind: "error" | "ok" | "warn"; children: ReactNode }) {
  const cls =
    kind === "error"
      ? "bg-[#D30005]/5 border-[#D30005] text-[#D30005]"
      : kind === "ok"
        ? "bg-[#007D48]/5 border-[#007D48]"
        : "bg-[#FFF8EC] border-[#FFB703]";
  return (
    <div role={kind === "error" ? "alert" : "status"} className={`border rounded p-3 mt-4 text-sm ${cls}`}>
      {children}
    </div>
  );
}

export function Modal({
  title,
  children,
  onClose,
  wide,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className={`relative bg-white rounded-lg p-6 w-full mx-4 shadow-xl max-h-[85vh] overflow-y-auto ${wide ? "max-w-2xl" : "max-w-md"}`}>
        <h2 className="text-lg font-bold pr-8">{title}</h2>
        <button type="button" onClick={onClose} aria-label="Close dialog" className="absolute top-4 right-4 text-xl font-bold leading-none">
          ×
        </button>
        {children}
      </div>
    </div>
  );
}

/** Render a validate/publish check: errors, warnings and per-template test renders. */
export function CheckResults({ check }: { check: CheckResult }) {
  return (
    <div className="text-sm mt-3 space-y-3">
      {check.errors.length > 0 && (
        <div>
          <p className="font-semibold text-[#D30005]">Errors ({check.errors.length})</p>
          <ul className="list-disc pl-5 mt-1 space-y-1">
            {check.errors.map((e, i) => (
              <li key={i} className="break-words">{e}</li>
            ))}
          </ul>
        </div>
      )}
      {check.warnings.length > 0 && (
        <div>
          <p className="font-semibold">Warnings ({check.warnings.length})</p>
          <ul className="list-disc pl-5 mt-1 space-y-1 text-[var(--color-text-muted)]">
            {check.warnings.map((w, i) => (
              <li key={i} className="break-words">{w}</li>
            ))}
          </ul>
        </div>
      )}
      {check.testRenders.length > 0 && (
        <div>
          <p className="font-semibold">Test renders</p>
          <ul className="mt-1 space-y-1">
            {check.testRenders.map((r) => (
              <li key={r.template} className="flex gap-2 items-baseline">
                <span className={r.ok ? "text-[#007D48] font-semibold" : "text-[#D30005] font-semibold"}>
                  {r.ok ? "✓" : "✗"}
                </span>
                <span className="font-mono text-xs">{r.template}</span>
                <span className="text-[var(--color-text-muted)] text-xs">{r.durationMs} ms</span>
                {!r.ok && r.error && <span className="text-[#D30005] text-xs break-words">{r.error}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {check.errors.length === 0 && check.warnings.length === 0 && check.testRenders.length === 0 && (
        <p className="text-[#007D48] font-semibold">No errors or warnings.</p>
      )}
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const cls =
    status === "LIVE"
      ? "bg-[#007D48]/10 text-[#007D48]"
      : status === "ARCHIVED"
        ? "bg-[#757575]/10 text-[var(--color-text-muted)]"
        : "bg-[#FFB703]/15 text-[#7a5b00]";
  return <span className={`px-2 py-1 rounded-full text-xs font-bold ${cls}`}>{status}</span>;
}
