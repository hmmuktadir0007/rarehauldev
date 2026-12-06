"use client";
import { useEffect, useRef, useState } from "react";
import { cmToInches, type SeedSizeChart } from "@/lib/catalog";

/**
 * Size guide modal (spec §7.4): cm/in toggle (remembered per visitor),
 * selected size row/column highlighted, keyboard accessible (Esc closes,
 * focus trapped, focus returns to the trigger).
 */
export default function SizeGuideModal({
  chart, selectedSize, triggerLabel = "Size guide",
}: {
  chart: SeedSizeChart;
  selectedSize?: string;
  triggerLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [unit, setUnit] = useState<"cm" | "in">("cm");
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("rarehaul-size-unit");
      if (saved === "cm" || saved === "in") setUnit(saved);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
      if (e.key === "Tab" && dialogRef.current) {
        // Simple focus trap: keep focus inside the dialog.
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>("button, a[href], [tabindex]:not([tabindex='-1'])");
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    dialogRef.current?.querySelector<HTMLElement>("button")?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      triggerRef.current?.focus();
    };
  }, [open ]);

  if (!open) {
    return (
      <button type="button" ref={triggerRef} onClick={() => setOpen(true)} className="underline text-sm">
        {triggerLabel}
      </button>
    );
  }

  const fmt = (cm: number) => (unit === "cm" ? `${cm}` : `${cmToInches(cm)}`);
  const cellFor = (measurement: string, size: string) =>
    chart.cells.find((c) => c.measurement === measurement && c.size === size);

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label="Size guide">
      <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
      <div ref={dialogRef} className="relative bg-white w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 sm:rounded-lg">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold uppercase">{chart.name} — Size Guide</h2>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close size guide" className="text-2xl leading-none">×</button>
        </div>
        <p className="text-sm text-[var(--color-text-muted)] mt-2">{chart.description}</p>
        <div className="flex gap-2 mt-4" role="group" aria-label="Unit">
          {(["cm", "in"] as const).map((u) => (
            <button
              key={u}
              type="button"
              aria-pressed={unit === u}
              onClick={() => { setUnit(u); try { localStorage.setItem("rarehaul-size-unit", u); } catch { /* ignore */ } }}
              className={`px-4 py-2 rounded-full border ${unit === u ? "bg-[var(--color-primary)] text-white border-[var(--color-primary)]" : "border-[var(--color-border)]"}`}
            >
              {u === "cm" ? "Centimetres (cm)" : "Inches (in)"}
            </button>
          ))}
        </div>
        <table className="w-full mt-4 text-sm border-collapse">
          <thead>
            <tr>
              <th className="border border-[var(--color-border)] p-2 text-left bg-[var(--color-surface)]">Measurement ({unit})</th>
              {chart.sizes.map((s) => (
                <th key={s.label} className={`border border-[var(--color-border)] p-2 ${selectedSize === s.label ? "bg-[var(--color-primary)] text-white" : "bg-[var(--color-surface)]"}`}>
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {chart.measurements.map((m) => (
              <tr key={m.name}>
                <td className="border border-[var(--color-border)] p-2 font-semibold">{m.name}</td>
                {chart.sizes.map((s) => {
                  const cell = cellFor(m.name, s.label);
                  return (
                    <td key={s.label} className={`border border-[var(--color-border)] p-2 text-center ${selectedSize === s.label ? "bg-[var(--color-surface)] font-bold" : ""}`}>
                      {cell ? `${fmt(cell.minCm)}–${fmt(cell.maxCm)}` : "—"}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <h3 className="font-bold mt-6">How to measure</h3>
        <p className="text-sm mt-1">{chart.howToMeasure}</p>
        <p className="text-sm mt-4 text-[var(--color-text-muted)]">
          Not sure? Contact us on WhatsApp or email — details in the footer.
        </p>
      </div>
    </div>
  );
}
