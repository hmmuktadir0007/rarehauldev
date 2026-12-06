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
  defaultUnit = "cm", contact,
}: {
  chart: SeedSizeChart;
  selectedSize?: string;
  triggerLabel?: string;
  /** Default unit from the theme's size-chart settings (spec §7). */
  defaultUnit?: "cm" | "in";
  contact?: { whatsapp?: string; email?: string; phone?: string };
}) {
  const [open, setOpen] = useState(false);
  const [unit, setUnit] = useState<"cm" | "in">(defaultUnit);
  const [tab, setTab] = useState<"chart" | "measure" | "fit">("chart");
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
  const cellText = (measurement: string, size: string) => {
    const cell = cellFor(measurement, size);
    if (!cell) return "—";
    if (cell.maxCm === null || cell.maxCm === undefined) return fmt(cell.minCm);
    return `${fmt(cell.minCm)}–${fmt(cell.maxCm)}`;
  };
  const hasFitGuide = Boolean(chart.fitGuide?.trim());
  const waNumber = contact?.whatsapp?.replace(/[^0-9]/g, "");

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
        <div className="flex gap-2 mt-4 border-b border-[var(--color-border)]" role="tablist" aria-label="Size guide sections">
          {([
            ["chart", "Size chart"],
            ["measure", "How to measure"],
            ...(hasFitGuide ? [["fit", "Fit guide"]] as const : []),
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              aria-controls={`size-guide-panel-${key}`}
              onClick={() => setTab(key)}
              className={`px-3 py-2 text-sm font-semibold ${tab === key ? "border-b-2 border-[var(--color-primary)]" : "text-[var(--color-text-muted)]"}`}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === "chart" && (
          <div role="tabpanel" id="size-guide-panel-chart" aria-label="Size chart">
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
                    {chart.sizes.map((s) => (
                      <td key={s.label} className={`border border-[var(--color-border)] p-2 text-center ${selectedSize === s.label ? "bg-[var(--color-surface)] font-bold" : ""}`}>
                        {cellText(m.name, s.label)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {chart.sizes.filter((s) => s.fitNote).map((s) => (
              <p key={s.label} className="text-sm mt-2"><strong>{s.label}:</strong> {s.fitNote}</p>
            ))}
          </div>
        )}
        {tab === "measure" && (
          <div role="tabpanel" id="size-guide-panel-measure" aria-label="How to measure">
            <p className="text-sm mt-4">{chart.howToMeasure}</p>
            {chart.howToMeasureImage && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={chart.howToMeasureImage} alt="How to measure" className="mt-4 max-w-full" loading="lazy" />
            )}
            <ul className="text-sm mt-4 space-y-1 list-disc pl-5">
              {chart.measurements.filter((m) => m.howToMeasure).map((m) => (
                <li key={m.name}><strong>{m.name}:</strong> {m.howToMeasure}</li>
              ))}
            </ul>
          </div>
        )}
        {tab === "fit" && hasFitGuide && (
          <div role="tabpanel" id="size-guide-panel-fit" aria-label="Fit guide">
            <p className="text-sm mt-4">{chart.fitGuide}</p>
          </div>
        )}
        <p className="text-sm mt-6 text-[var(--color-text-muted)]">
          Not sure?{" "}
          {waNumber && <a className="underline" href={`https://wa.me/${waNumber}`} target="_blank" rel="noopener">Chat on WhatsApp</a>}
          {waNumber && contact?.email && " · "}
          {contact?.email && <a className="underline" href={`mailto:${contact.email}`}>Email us</a>}
          {contact?.phone && <> · <a className="underline" href={`tel:${contact.phone.replace(/[^0-9+]/g, "")}`}>{contact.phone}</a></>}
          {!waNumber && !contact?.email && !contact?.phone && "Contact details are in the footer."}
        </p>
      </div>
    </div>
  );
}
