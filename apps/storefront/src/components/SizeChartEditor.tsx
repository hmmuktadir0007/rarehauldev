"use client";
/**
 * Size chart editor (spec §7.3): visual table editor with drag reorder,
 * paste-from-spreadsheet, CSV/XLSX import with error preview, customer
 * preview in cm/in at desktop/mobile widths, assignment (individual and
 * by rule), version history with restore, duplicate and delete.
 *
 * Values are entered in the chosen unit and sent to the server in that
 * unit; the service converts and stores canonical centimetres (spec §7.2).
 * Every save is validated client-side first, then server-side, with
 * optimistic locking (expectedVersion) when editing an existing chart.
 */
import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  cmToInches,
  fromCm,
  gridToChartDraft,
  parseCellText,
  parsePastedGrid,
  toCm,
  validateSizeChart,
  type SizeChartInput,
  type SizeUnit,
} from "@ecommerce/core/sizecharts";
import type { SizeChartImportPreview } from "@ecommerce/db/sizecharts";
import {
  assignSizeChartAction,
  assignSizeChartByRuleAction,
  commitSizeChartImportAction,
  deleteSizeChartAction,
  duplicateSizeChartAction,
  previewSizeChartImportAction,
  restoreSizeChartVersionAction,
  saveSizeChartAction,
  unassignSizeChartAction,
} from "@/lib/admin-size-charts";

export interface EditorProduct {
  id: string; title: string; handle: string; sizeChartId: string | null;
  hasSizeAxis: boolean; sizes: string[];
}
export interface EditorCategory { id: string; name: string; parentId: string | null }
export interface EditorCollection { id: string; title: string; handle: string }
export interface EditorChartVersion {
  version: number; createdAt: string; createdBy: string;
  snapshot: {
    measurements: Array<{ name: string; howToMeasure?: string | null }>;
    sizes: Array<{ label: string; fitNote?: string | null }>;
    cells: Array<{ measurement: string; size: string; minCm: number | null; maxCm: number | null }>;
  };
}
export interface EditorChart {
  id: string; name: string; category: string | null; description: string | null;
  howToMeasure: string | null; howToMeasureImage: string | null; fitGuide: string | null;
  status: string; version: number;
  measurements: Array<{ name: string; howToMeasure: string | null; order: number }>;
  sizes: Array<{ label: string; order: number; fitNote?: string | null }>;
  cells: Array<{ measurement: string; size: string; minCm: number | null; maxCm: number | null }>;
  products: Array<{ id: string; title: string; handle: string }>;
  versions: EditorChartVersion[];
}

interface Row { key: string; name: string; howToMeasure: string }
interface Col { key: string; label: string; fitNote: string }

let keyCounter = 0;
function nextKey() { keyCounter += 1; return `k${Date.now()}-${keyCounter}`; }

/** Format a cell's min/max (in the given unit) as editable text. */
function cellInputString(min: number | null, max: number | null): string {
  if (min === null || min === undefined) return "";
  if (max === null || max === undefined) return String(min);
  return `${min}–${max}`;
}

export default function SizeChartEditor({
  chart, products, categories, collections, defaultHowToMeasure,
}: {
  chart: EditorChart | null;
  products: EditorProduct[];
  categories: EditorCategory[];
  collections: EditorCollection[];
  defaultHowToMeasure: string;
}) {
  const router = useRouter();
  const [unit, setUnit] = useState<SizeUnit>("cm");
  const [name, setName] = useState(chart?.name ?? "");
  const [category, setCategory] = useState(chart?.category ?? "");
  const [description, setDescription] = useState(chart?.description ?? "");
  const [howToMeasure, setHowToMeasure] = useState(chart?.howToMeasure ?? "");
  const [howToMeasureImage, setHowToMeasureImage] = useState(chart?.howToMeasureImage ?? "");
  const [fitGuide, setFitGuide] = useState(chart?.fitGuide ?? "");
  const [status, setStatus] = useState<"active" | "draft">((chart?.status as "active" | "draft") ?? "draft");
  const [rows, setRows] = useState<Row[]>(() =>
    chart?.measurements?.length
      ? chart.measurements.map((m) => ({ key: nextKey(), name: m.name, howToMeasure: m.howToMeasure ?? "" }))
      : [{ key: nextKey(), name: "", howToMeasure: "" }],
  );
  const [cols, setCols] = useState<Col[]>(() =>
    chart?.sizes?.length
      ? chart.sizes.map((s) => ({ key: nextKey(), label: s.label, fitNote: s.fitNote ?? "" }))
      : [{ key: nextKey(), label: "", fitNote: "" }],
  );
  // Cells are keyed by measurement name + size label (stable across
  // reorders; names/labels are the chart's own identifiers). Renaming a
  // row/column moves its cells with it via renameCellKeys().
  const [cells, setCells] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const c of chart?.cells ?? []) {
      out[`${c.measurement}|${c.size}`] = cellInputString(c.minCm, c.maxCm);
    }
    return out;
  });
  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [importName, setImportName] = useState("");
  const [importUnit, setImportUnit] = useState<SizeUnit>("cm");
  const [importPreview, setImportPreview] = useState<SizeChartImportPreview | null>(null);
  const [previewUnit, setPreviewUnit] = useState<"cm" | "in">("cm");
  const [previewMobile, setPreviewMobile] = useState(false);
  const [assignSearch, setAssignSearch] = useState("");
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [ruleKind, setRuleKind] = useState<"" | "category" | "collection">("");
  const [ruleId, setRuleId] = useState("");
  const [confirmNoSizeAxis, setConfirmNoSizeAxis] = useState(false);
  const [viewVersion, setViewVersion] = useState<EditorChartVersion | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const cellKey = (rowName: string, colLabel: string) => `${rowName}|${colLabel}`;
  const cellText = (rowName: string, colLabel: string) => cells[cellKey(rowName, colLabel)] ?? "";
  const setCellText = (rowName: string, colLabel: string, value: string) =>
    setCells((prev) => ({ ...prev, [cellKey(rowName, colLabel)]: value }));

  function renameCellKeys(oldName: string, newName: string, isRow: boolean) {
    setCells((prev) => {
      const rebuilt: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        const sep = k.indexOf("|");
        const m = k.slice(0, sep);
        const s = k.slice(sep + 1);
        rebuilt[`${isRow && m === oldName ? newName : m}|${!isRow && s === oldName ? newName : s}`] = v;
      }
      return rebuilt;
    });
  }

  function moveRow(index: number, dir: -1 | 1) {
    const next = index + dir;
    if (next < 0 || next >= rows.length) return;
    setRows((prev) => {
      const copy = [...prev];
      [copy[index], copy[next]] = [copy[next], copy[index]];
      return copy;
    });
  }
  function moveCol(index: number, dir: -1 | 1) {
    const next = index + dir;
    if (next < 0 || next >= cols.length) return;
    setCols((prev) => {
      const copy = [...prev];
      [copy[index], copy[next]] = [copy[next], copy[index]];
      return copy;
    });
  }

  /** Switch the entry unit, converting every entered value. */
  function switchUnit(next: SizeUnit) {
    if (next === unit) return;
    setCells((prev) => {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        const parsed = parseCellText(v);
        if (parsed.min === null) { out[k] = v; continue; }
        const to = (n: number) => fromCm(toCm(n, unit), next);
        out[k] = cellInputString(to(parsed.min), parsed.max === null ? null : to(parsed.max));
      }
      return out;
    });
    setUnit(next);
  }

  function buildInput(): { input: SizeChartInput; parseErrors: string[] } {
    const parseErrors: string[] = [];
    const inputCells: SizeChartInput["cells"] = [];
    for (const row of rows) {
      for (const col of cols) {
        const raw = cellText(row.name, col.label);
        const parsed = parseCellText(raw);
        if (parsed.error) parseErrors.push(`${row.name || "Unnamed measurement"} / ${col.label || "Unnamed size"}: ${parsed.error}`);
        else inputCells.push({ measurement: row.name, size: col.label, min: parsed.min, max: parsed.max, unit });
      }
    }
    return {
      input: {
        name,
        category: category || undefined,
        description: description || undefined,
        howToMeasure: howToMeasure || undefined,
        howToMeasureImage: howToMeasureImage || null,
        fitGuide: fitGuide || undefined,
        status,
        measurements: rows.map((r, i) => ({ name: r.name, howToMeasure: r.howToMeasure || undefined, order: i })),
        sizes: cols.map((c, i) => ({ label: c.label, order: i, fitNote: c.fitNote || undefined })),
        cells: inputCells,
      },
      parseErrors,
    };
  }

  async function save() {
    setErrors([]);
    setNotice(null);
    setConflict(false);
    const { input, parseErrors } = buildInput();
    const check = validateSizeChart(input);
    const all = [...parseErrors, ...check.errors];
    if (all.length > 0) { setErrors(all); return; }
    setBusy(true);
    const result = await saveSizeChartAction({ ...input, id: chart?.id, expectedVersion: chart?.version });
    setBusy(false);
    if (result.ok) {
      setNotice(`${result.message ?? "Saved."}${check.warnings.length > 0 ? ` Warnings: ${check.warnings.join(" ")}` : ""}`);
      if (result.chartId && !chart) router.push(`/admin/size-charts/${result.chartId}`);
      else router.refresh();
    } else if (result.conflict) {
      setConflict(true);
      setErrors(result.errors ?? ["This size chart changed. Reload to see changes."]);
    } else {
      setErrors(result.errors ?? ["Something went wrong."]);
    }
  }

  function applyPaste() {
    const grid = parsePastedGrid(pasteText);
    const draft = gridToChartDraft(grid, unit);
    if (draft.errors.length > 0) { setErrors(draft.errors); return; }
    if (draft.measurements.length === 0 || draft.sizes.length === 0) {
      setErrors(["Nothing to paste — copy a grid with size labels in the first row and measurements in the first column."]);
      return;
    }
    setRows(draft.measurements.map((m) => ({ key: nextKey(), name: m.name, howToMeasure: m.howToMeasure ?? "" })));
    setCols(draft.sizes.map((s) => ({ key: nextKey(), label: s.label, fitNote: s.fitNote ?? "" })));
    const next: Record<string, string> = {};
    for (const c of draft.cells) {
      next[`${c.measurement}|${c.size}`] = cellInputString(c.min, c.max);
    }
    setCells(next);
    setErrors([]);
    setNotice(`Pasted ${draft.measurements.length} measurements × ${draft.sizes.length} sizes. Review the grid, then save.`);
  }

  async function onImportFile(file: File) {
    setErrors([]);
    setImportPreview(null);
    const isXlsx = /\.xlsx?$/i.test(file.name);
    const kind = isXlsx ? "xlsx" : "csv";
    let result;
    if (isXlsx) {
      const buf = await file.arrayBuffer();
      const base64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
      result = await previewSizeChartImportAction({ kind, name: importName || file.name.replace(/\.[^.]+$/, ""), unit: importUnit, base64 });
    } else {
      const text = await file.text();
      result = await previewSizeChartImportAction({ kind, name: importName || file.name.replace(/\.[^.]+$/, ""), unit: importUnit, text });
    }
    if (!result.ok || !result.preview) { setErrors(result.errors ?? ["Import preview failed."]); return; }
    setImportPreview(result.preview);
  }

  async function commitImport() {
    if (!importPreview) return;
    setBusy(true);
    const result = await commitSizeChartImportAction(importPreview);
    setBusy(false);
    if (result.ok && result.chartId) {
      router.push(`/admin/size-charts/${result.chartId}`);
    } else {
      setErrors(result.errors ?? ["Import failed."]);
    }
  }

  // Assignment warnings for the selected products (spec §7.3: warning,
  // not error, when a product's option value has no matching size column).
  const chartLabels = useMemo(() => new Set(cols.map((c) => c.label.toLowerCase()).filter(Boolean)), [cols]);
  const assignWarnings = useMemo(() => {
    const out: string[] = [];
    for (const p of products.filter((p) => selectedProductIds.includes(p.id))) {
      if (!p.hasSizeAxis) {
        out.push(`${p.title} has no Size option — assignment is blocked unless you confirm below.`);
        continue;
      }
      const missing = p.sizes.filter((s) => !chartLabels.has(s.toLowerCase()));
      if (missing.length > 0) out.push(`${p.title} has sizes with no column in this chart: ${missing.join(", ")}.`);
    }
    return out;
  }, [products, selectedProductIds, chartLabels]);
  const filteredProducts = useMemo(
    () => products.filter((p) => p.title.toLowerCase().includes(assignSearch.toLowerCase())),
    [products, assignSearch],
  );

  function previewCell(rowName: string, colLabel: string): string {
    const parsed = parseCellText(cellText(rowName, colLabel));
    if (parsed.min === null) return "—";
    const conv = (n: number) => (previewUnit === "in" ? cmToInches(toCm(n, unit)) : toCm(n, unit));
    if (parsed.max === null) return String(conv(parsed.min));
    return `${conv(parsed.min)}–${conv(parsed.max)}`;
  }

  async function doAssign() {
    setErrors([]);
    setNotice(null);
    setBusy(true);
    const result = await assignSizeChartAction(chart!.id, selectedProductIds, confirmNoSizeAxis);
    setBusy(false);
    if (result.ok) {
      setNotice(result.message ?? "Assigned.");
      if (result.warnings?.length) setNotice(`${result.message ?? "Assigned."} Warnings: ${result.warnings.join(" ")}`);
      setSelectedProductIds([]);
      router.refresh();
    } else setErrors(result.errors ?? ["Assignment failed."]);
  }

  async function doAssignByRule() {
    if (!chart || !ruleKind || !ruleId) return;
    setErrors([]);
    setNotice(null);
    setBusy(true);
    const result = await assignSizeChartByRuleAction(
      chart.id,
      ruleKind === "category" ? { categoryId: ruleId } : { collectionId: ruleId },
      confirmNoSizeAxis,
    );
    setBusy(false);
    if (result.ok) {
      setNotice(result.message ?? "Assigned.");
      if (result.warnings?.length) setNotice(`${result.message ?? "Assigned."} Warnings: ${result.warnings.join(" ")}`);
      router.refresh();
    } else setErrors(result.errors ?? ["Assignment failed."]);
  }

  const inputCls = "border border-[#E5E5E5] rounded-lg px-3 py-2 bg-white w-full";
  const btnCls = "px-4 py-2 rounded-full border border-[#E5E5E5] text-sm";
  const [dragRow, setDragRow] = useState<string | null>(null);
  const [dragCol, setDragCol] = useState<string | null>(null);

  return (
    <div>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <h1 className="text-2xl font-extrabold">{chart ? `Edit: ${chart.name}` : "New size chart"}</h1>
        <div className="flex items-center gap-3">
          {chart && <span className="text-sm text-[var(--color-text-muted)]">v{chart.version}</span>}
          <label className="text-sm flex items-center gap-2">
            Status
            <select value={status} onChange={(e) => setStatus(e.target.value as "active" | "draft")} className="border border-[#E5E5E5] rounded-full px-3 py-2 bg-white">
              <option value="draft">Draft</option>
              <option value="active">Active</option>
            </select>
          </label>
          <button type="button" disabled={busy} onClick={save} className="btn !py-2.5">{busy ? "Saving…" : "Save chart"}</button>
        </div>
      </div>

      {conflict && (
        <div role="alert" className="bg-[#FFF3E0] border border-[#FFB74D] rounded-lg p-4 mt-4 text-sm">
          <strong>This size chart changed since you opened it.</strong> Your edits are kept on this page.
          <button type="button" onClick={() => router.refresh()} className="underline ml-2">Reload to see the latest version</button>
        </div>
      )}
      {notice && <p role="status" className="bg-[#E8F5E9] border border-[#A5D6A7] rounded-lg p-4 mt-4 text-sm font-semibold">{notice}</p>}
      {errors.length > 0 && (
        <div role="alert" className="bg-[#FDECEA] border border-[#F5C6CB] rounded-lg p-4 mt-4 text-sm">
          <strong>Couldn’t save:</strong>
          <ul className="list-disc pl-5 mt-1 space-y-1">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </div>
      )}

      {/* Details */}
      <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6" aria-label="Chart details">
        <h2 className="font-bold">Details</h2>
        <div className="grid md:grid-cols-2 gap-4 mt-3">
          <label className="text-sm font-semibold">Name (required, unique, max 100 characters)
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} className={`${inputCls} mt-1 font-normal`} placeholder="Men's Tops" />
          </label>
          <label className="text-sm font-semibold">Category (optional)
            <input value={category} onChange={(e) => setCategory(e.target.value)} className={`${inputCls} mt-1 font-normal`} placeholder="Tops" />
          </label>
        </div>
        <label className="text-sm font-semibold block mt-4">Description (shown above the table)
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} className={`${inputCls} mt-1 font-normal`} placeholder="Body measurements in centimetres. Measure over a light shirt." />
        </label>
        <label className="text-sm font-semibold block mt-4">How to measure (rich text)
          <textarea value={howToMeasure} onChange={(e) => setHowToMeasure(e.target.value)} rows={3} className={`${inputCls} mt-1 font-normal`} placeholder="Measure over a light shirt with the tape level." />
        </label>
        <div className="flex gap-3 mt-2 items-center flex-wrap">
          <button type="button" onClick={() => setHowToMeasure(defaultHowToMeasure)} className={btnCls}>Use default “how to measure” text</button>
          <label className="text-sm flex items-center gap-2">How-to-measure image URL (optional)
            <input value={howToMeasureImage} onChange={(e) => setHowToMeasureImage(e.target.value)} className="border border-[#E5E5E5] rounded-lg px-3 py-2 bg-white w-72" placeholder="https://…" />
          </label>
        </div>
        <label className="text-sm font-semibold block mt-4">Fit guide (optional — shown as its own tab only when set)
          <textarea value={fitGuide} onChange={(e) => setFitGuide(e.target.value)} rows={2} className={`${inputCls} mt-1 font-normal`} placeholder="Relaxed fit — if you are between sizes, take the smaller one." />
        </label>
      </section>

      {/* Grid editor */}
      <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6" aria-label="Size table">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <h2 className="font-bold">Size table</h2>
          <label className="text-sm flex items-center gap-2">I measured in
            <select value={unit} onChange={(e) => switchUnit(e.target.value as SizeUnit)} className="border border-[#E5E5E5] rounded-full px-3 py-2 bg-white">
              <option value="cm">Centimetres (cm)</option>
              <option value="in">Inches (in)</option>
            </select>
            <span className="text-[var(--color-text-muted)]">— stored as cm</span>
          </label>
        </div>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">Cells accept a single value (“68”) or a range (“96–100”). Empty means “not applicable” and shows as a dash. Drag rows and columns by the ⋮⋮ handle, or use the ↑ ↓ buttons.</p>
        <div className="overflow-x-auto mt-4">
          <table className="text-sm border-collapse">
            <thead>
              <tr>
                <th className="p-1 w-8" aria-label="Drag" />
                <th className="p-1 text-left">Measurement</th>
                {cols.map((col, ci) => (
                  <th key={col.key} className="p-1">
                    <div className="flex items-center gap-1">
                      <span draggable onDragStart={() => setDragCol(col.key)} onDragOver={(e) => e.preventDefault()} onDrop={() => {
                        if (dragCol && dragCol !== col.key) {
                          setCols((prev) => {
                            const from = prev.findIndex((c) => c.key === dragCol);
                            const to = prev.findIndex((c) => c.key === col.key);
                            if (from < 0 || to < 0) return prev;
                            const copy = [...prev];
                            const [moved] = copy.splice(from, 1);
                            copy.splice(to, 0, moved);
                            return copy;
                          });
                        }
                        setDragCol(null);
                      }} className="cursor-grab text-[#9E9E9E]" title="Drag to reorder" aria-label={`Drag ${col.label || "size column"} to reorder`}>⋮⋮</span>
                      <input
                        value={col.label}
                        onChange={(e) => {
                          const old = col.label;
                          const next = e.target.value;
                          setCols((prev) => prev.map((c) => (c.key === col.key ? { ...c, label: next } : c)));
                          if (old) renameCellKeys(old, next, false);
                        }}
                        aria-label={`Size label ${ci + 1}`}
                        placeholder="S"
                        className="border border-[#E5E5E5] rounded px-2 py-1 w-20"
                      />
                      <button type="button" onClick={() => moveCol(ci, -1)} disabled={ci === 0} aria-label={`Move ${col.label || "size"} left`} className="px-1 disabled:opacity-30">←</button>
                      <button type="button" onClick={() => moveCol(ci, 1)} disabled={ci === cols.length - 1} aria-label={`Move ${col.label || "size"} right`} className="px-1 disabled:opacity-30">→</button>
                      <button type="button" onClick={() => {
                        setCols((prev) => prev.filter((c) => c.key !== col.key));
                        setCells((prev) => {
                          const out: Record<string, string> = {};
                          for (const [k, v] of Object.entries(prev)) {
                            if (!k.endsWith(`|${col.label}`)) out[k] = v;
                          }
                          return out;
                        });
                      }} disabled={cols.length <= 1} aria-label={`Remove size ${col.label || ci + 1}`} className="px-1 text-[#D30005] disabled:opacity-30">✕</button>
                    </div>
                    <input
                      value={col.fitNote}
                      onChange={(e) => setCols((prev) => prev.map((c) => (c.key === col.key ? { ...c, fitNote: e.target.value } : c)))}
                      aria-label={`Fit note for ${col.label || `size ${ci + 1}`}`}
                      placeholder="Fit note (e.g. Relaxed fit)"
                      className="border border-[#E5E5E5] rounded px-2 py-1 w-full mt-1 font-normal"
                    />
                  </th>
                ))}
                <th className="p-1">
                  <button type="button" onClick={() => setCols((prev) => [...prev, { key: nextKey(), label: "", fitNote: "" }])} className={btnCls}>+ Size</button>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={row.key}>
                  <td className="p-1">
                    <span draggable onDragStart={() => setDragRow(row.key)} onDragOver={(e) => e.preventDefault()} onDrop={() => {
                      if (dragRow && dragRow !== row.key) {
                        setRows((prev) => {
                          const from = prev.findIndex((r) => r.key === dragRow);
                          const to = prev.findIndex((r) => r.key === row.key);
                          if (from < 0 || to < 0) return prev;
                          const copy = [...prev];
                          const [moved] = copy.splice(from, 1);
                          copy.splice(to, 0, moved);
                          return copy;
                        });
                      }
                      setDragRow(null);
                    }} className="cursor-grab text-[#9E9E9E]" title="Drag to reorder" aria-label={`Drag ${row.name || "measurement"} to reorder`}>⋮⋮</span>
                  </td>
                  <td className="p-1">
                    <input
                      value={row.name}
                      onChange={(e) => {
                        const old = row.name;
                        const next = e.target.value;
                        setRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, name: next } : r)));
                        if (old) renameCellKeys(old, next, true);
                      }}
                      aria-label={`Measurement ${ri + 1} name`}
                      placeholder="Chest"
                      className="border border-[#E5E5E5] rounded px-2 py-1 w-32"
                    />
                    <input
                      value={row.howToMeasure}
                      onChange={(e) => setRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, howToMeasure: e.target.value } : r)))}
                      aria-label={`How to measure ${row.name || `measurement ${ri + 1}`}`}
                      placeholder="How to measure (optional)"
                      className="border border-[#E5E5E5] rounded px-2 py-1 w-48 mt-1 block"
                    />
                    <div className="flex gap-1 mt-1">
                      <button type="button" onClick={() => moveRow(ri, -1)} disabled={ri === 0} aria-label={`Move ${row.name || "measurement"} up`} className="px-1 disabled:opacity-30">↑</button>
                      <button type="button" onClick={() => moveRow(ri, 1)} disabled={ri === rows.length - 1} aria-label={`Move ${row.name || "measurement"} down`} className="px-1 disabled:opacity-30">↓</button>
                      <button type="button" onClick={() => setRows((prev) => prev.filter((r) => r.key !== row.key))} disabled={rows.length <= 1} aria-label={`Remove measurement ${row.name || ri + 1}`} className="px-1 text-[#D30005] disabled:opacity-30">Remove</button>
                    </div>
                  </td>
                  {cols.map((col) => (
                    <td key={col.key} className="p-1">
                      <input
                        value={cellText(row.name, col.label)}
                        onChange={(e) => setCellText(row.name, col.label, e.target.value)}
                        aria-label={`${row.name || "Measurement"} in size ${col.label || "?"}`}
                        placeholder="—"
                        className="border border-[#E5E5E5] rounded px-2 py-1 w-24 text-center"
                      />
                    </td>
                  ))}
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button type="button" onClick={() => setRows((prev) => [...prev, { key: nextKey(), name: "", howToMeasure: "" }])} className={`${btnCls} mt-3`}>+ Measurement</button>
      </section>

      {/* Paste */}
      <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6" aria-label="Paste from spreadsheet">
        <h2 className="font-bold">Paste from a spreadsheet</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">Copy a grid from Excel or Google Sheets and paste it here — first row holds the size labels, first column the measurements. Values are read in the entry unit selected above.</p>
        <textarea value={pasteText} onChange={(e) => setPasteText(e.target.value)} rows={4} className={`${inputCls} mt-3 font-mono text-sm`} placeholder={"\tS\tM\nChest\t96–100\t101–105\nLength\t68\t70"} />
        <button type="button" onClick={applyPaste} disabled={!pasteText.trim()} className={`${btnCls} mt-3 disabled:opacity-50`}>Parse paste into the grid</button>
      </section>

      {/* Import */}
      <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6" aria-label="Import from file">
        <h2 className="font-bold">Import from CSV or XLSX</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">Same layout as a paste: first row size labels, first column measurements. Errors are listed before anything is saved.</p>
        <div className="flex gap-3 mt-3 flex-wrap items-end">
          <label className="text-sm font-semibold">Chart name
            <input value={importName} onChange={(e) => setImportName(e.target.value)} className={`${inputCls} mt-1`} placeholder="New chart name" />
          </label>
          <label className="text-sm font-semibold">Values are in
            <select value={importUnit} onChange={(e) => setImportUnit(e.target.value as SizeUnit)} className="border border-[#E5E5E5] rounded-full px-3 py-2 bg-white mt-1 block">
              <option value="cm">Centimetres (cm)</option>
              <option value="in">Inches (in)</option>
            </select>
          </label>
          <label className={`${btnCls} cursor-pointer`}>Choose file…
            <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onImportFile(f);
              e.target.value = "";
            }} />
          </label>
        </div>
        {importPreview && (
          <div className="mt-4">
            {importPreview.errors.length > 0 ? (
              <div role="alert" className="bg-[#FDECEA] border border-[#F5C6CB] rounded-lg p-4 text-sm">
                <strong>{importPreview.errors.length} problem{importPreview.errors.length === 1 ? "" : "s"} — nothing was imported:</strong>
                <ul className="list-disc pl-5 mt-1 space-y-1">
                  {importPreview.errors.map((e, i) => <li key={i}>{e.row > 0 ? `Row ${e.row}: ` : ""}{e.message}</li>)}
                </ul>
              </div>
            ) : (
              <div>
                <p className="text-sm font-semibold">Preview: {importPreview.name} — {importPreview.measurements.length} measurements × {importPreview.sizes.length} sizes, ready to import.</p>
                <table className="text-sm border-collapse mt-2">
                  <thead><tr><th className="border border-[#E5E5E5] p-2 text-left bg-[#F5F5F5]">Measurement</th>{importPreview.sizes.map((s) => <th key={s.label} className="border border-[#E5E5E5] p-2 bg-[#F5F5F5]">{s.label}</th>)}</tr></thead>
                  <tbody>
                    {importPreview.measurements.map((m) => (
                      <tr key={m.name}>
                        <td className="border border-[#E5E5E5] p-2 font-semibold">{m.name}</td>
                        {importPreview.sizes.map((s) => {
                          const c = importPreview.cells.find((x) => x.measurement === m.name && x.size === s.label);
                          return <td key={s.label} className="border border-[#E5E5E5] p-2 text-center">{c && c.min !== null ? cellInputString(c.min, c.max) : "—"}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <button type="button" disabled={busy} onClick={commitImport} className="btn !py-2.5 mt-3">Import chart</button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Customer preview */}
      <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6" aria-label="Customer preview">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <h2 className="font-bold">Preview — exactly as the customer sees it</h2>
          <div className="flex gap-2">
            <div role="group" aria-label="Preview unit" className="flex gap-1">
              {(["cm", "in"] as const).map((u) => (
                <button key={u} type="button" aria-pressed={previewUnit === u} onClick={() => setPreviewUnit(u)} className={`px-3 py-1.5 rounded-full border text-sm ${previewUnit === u ? "bg-black text-white border-black" : "border-[#E5E5E5]"}`}>{u}</button>
              ))}
            </div>
            <div role="group" aria-label="Preview width" className="flex gap-1">
              <button type="button" aria-pressed={!previewMobile} onClick={() => setPreviewMobile(false)} className={`px-3 py-1.5 rounded-full border text-sm ${!previewMobile ? "bg-black text-white border-black" : "border-[#E5E5E5]"}`}>Desktop</button>
              <button type="button" aria-pressed={previewMobile} onClick={() => setPreviewMobile(true)} className={`px-3 py-1.5 rounded-full border text-sm ${previewMobile ? "bg-black text-white border-black" : "border-[#E5E5E5]"}`}>Mobile (360px)</button>
            </div>
          </div>
        </div>
        <div className={previewMobile ? "mx-auto mt-4 border border-[#E5E5E5] rounded-lg p-4" : "mt-4"} style={previewMobile ? { maxWidth: 360 } : undefined}>
          {description && <p className="text-sm text-[var(--color-text-muted)]">{description}</p>}
          <table className="w-full text-sm border-collapse mt-2">
            <thead><tr><th className="border border-[#E5E5E5] p-2 text-left bg-[#F5F5F5]">Measurement ({previewUnit})</th>{cols.map((c) => <th key={c.key} className="border border-[#E5E5E5] p-2 bg-[#F5F5F5]">{c.label || "?"}</th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td className="border border-[#E5E5E5] p-2 font-semibold">{r.name || "—"}</td>
                  {cols.map((c) => <td key={c.key} className="border border-[#E5E5E5] p-2 text-center">{previewCell(r.name, c.label)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          {cols.filter((c) => c.fitNote).map((c) => (
            <p key={c.key} className="text-sm mt-2"><strong>{c.label}:</strong> {c.fitNote}</p>
          ))}
          {howToMeasure && <><h3 className="font-bold mt-4">How to measure</h3><p className="text-sm mt-1">{howToMeasure}</p></>}
          {fitGuide && <><h3 className="font-bold mt-4">Fit guide</h3><p className="text-sm mt-1">{fitGuide}</p></>}
        </div>
      </section>

      {chart && (
        <>
          {/* Assignment */}
          <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6" aria-label="Assign to products">
            <h2 className="font-bold">Assign to products</h2>
            <p className="text-sm text-[var(--color-text-muted)] mt-1">Currently assigned to {chart.products.length} product{chart.products.length === 1 ? "" : "s"}. Assigning replaces the product’s current chart.</p>
            {chart.products.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm">
                {chart.products.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 border border-[#F0F0F0] rounded px-3 py-2">
                    <span>{p.title}</span>
                    <button type="button" disabled={busy} onClick={async () => {
                      setBusy(true);
                      const r = await unassignSizeChartAction([p.id]);
                      setBusy(false);
                      if (r.ok) { setNotice(r.message ?? "Removed."); router.refresh(); }
                      else setErrors(r.errors ?? ["Could not remove."]);
                    }} className="underline text-[#D30005]">Remove</button>
                  </li>
                ))}
              </ul>
            )}
            <label className="text-sm font-semibold block mt-4">Search products
              <input value={assignSearch} onChange={(e) => setAssignSearch(e.target.value)} className={`${inputCls} mt-1 font-normal`} placeholder="Search by title" />
            </label>
            <div className="mt-3 max-h-64 overflow-y-auto border border-[#F0F0F0] rounded-lg divide-y divide-[#F0F0F0]">
              {filteredProducts.length === 0 && <p className="text-sm text-[var(--color-text-muted)] p-3">No products match.</p>}
              {filteredProducts.map((p) => (
                <label key={p.id} className="flex items-start gap-2 p-3 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedProductIds.includes(p.id)}
                    onChange={(e) => setSelectedProductIds((prev) => e.target.checked ? [...prev, p.id] : prev.filter((x) => x !== p.id))}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="font-semibold">{p.title}</span>
                    <span className="text-[var(--color-text-muted)]"> — {p.hasSizeAxis ? `sizes: ${p.sizes.join(", ") || "none"}` : "no Size option"}</span>
                    {p.sizeChartId === chart.id && <span className="text-[#2E7D32]"> (already assigned)</span>}
                    {p.sizeChartId && p.sizeChartId !== chart.id && <span className="text-[var(--color-text-muted)]"> (has another chart)</span>}
                  </span>
                </label>
              ))}
            </div>
            {assignWarnings.length > 0 && (
              <div role="alert" className="bg-[#FFF8E1] border border-[#FFE082] rounded-lg p-4 mt-3 text-sm">
                <strong>Warnings:</strong>
                <ul className="list-disc pl-5 mt-1 space-y-1">{assignWarnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
              </div>
            )}
            <label className="flex items-center gap-2 text-sm mt-3">
              <input type="checkbox" checked={confirmNoSizeAxis} onChange={(e) => setConfirmNoSizeAxis(e.target.checked)} />
              Assign anyway to products with no Size option
            </label>
            <div className="flex gap-3 mt-3 flex-wrap">
              <button type="button" disabled={busy || selectedProductIds.length === 0} onClick={doAssign} className="btn !py-2.5 disabled:opacity-50">
                Assign to {selectedProductIds.length} selected product{selectedProductIds.length === 1 ? "" : "s"}
              </button>
            </div>
            <div className="flex gap-3 mt-4 flex-wrap items-end">
              <label className="text-sm font-semibold">Assign by rule
                <select value={ruleKind} onChange={(e) => { setRuleKind(e.target.value as "" | "category" | "collection"); setRuleId(""); }} className="border border-[#E5E5E5] rounded-full px-3 py-2 bg-white mt-1 block font-normal">
                  <option value="">Choose…</option>
                  <option value="category">All products in a category</option>
                  <option value="collection">All products in a collection</option>
                </select>
              </label>
              {ruleKind === "category" && (
                <select value={ruleId} onChange={(e) => setRuleId(e.target.value)} className="border border-[#E5E5E5] rounded-full px-3 py-2 bg-white">
                  <option value="">Choose a category…</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              )}
              {ruleKind === "collection" && (
                <select value={ruleId} onChange={(e) => setRuleId(e.target.value)} className="border border-[#E5E5E5] rounded-full px-3 py-2 bg-white">
                  <option value="">Choose a collection…</option>
                  {collections.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                </select>
              )}
              <button type="button" disabled={busy || !ruleKind || !ruleId} onClick={doAssignByRule} className="btn !py-2.5 disabled:opacity-50">Assign by rule</button>
            </div>
          </section>

          {/* Versions */}
          <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6" aria-label="Version history">
            <h2 className="font-bold">Version history</h2>
            <p className="text-sm text-[var(--color-text-muted)] mt-1">Editing a chart that is in use keeps the old version here — past orders keep the version they were placed with (Phase 6 stores the version on the order).</p>
            <ul className="mt-3 space-y-2 text-sm">
              <li className="flex items-center justify-between gap-3 border border-[#F0F0F0] rounded px-3 py-2">
                <span><strong>v{chart.version}</strong> — current</span>
                <span className="text-[var(--color-text-muted)]">In use now</span>
              </li>
              {chart.versions.map((v) => (
                <li key={v.version} className="border border-[#F0F0F0] rounded px-3 py-2">
                  <div className="flex items-center justify-between gap-3">
                    <span><strong>v{v.version}</strong> — {new Date(v.createdAt).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })}</span>
                    <span className="flex gap-3">
                      <button type="button" onClick={() => setViewVersion(viewVersion?.version === v.version ? null : v)} className="underline">{viewVersion?.version === v.version ? "Hide" : "View"}</button>
                      <button type="button" disabled={busy} onClick={async () => {
                        setBusy(true);
                        const r = await restoreSizeChartVersionAction(chart.id, v.version);
                        setBusy(false);
                        if (r.ok) { setNotice(r.message ?? "Restored."); router.refresh(); }
                        else setErrors(r.errors ?? ["Restore failed."]);
                      }} className="underline">Restore</button>
                    </span>
                  </div>
                  {viewVersion?.version === v.version && (
                    <table className="text-sm border-collapse mt-3 w-full">
                      <thead><tr><th className="border border-[#E5E5E5] p-2 text-left bg-[#F5F5F5]">Measurement</th>{v.snapshot.sizes.map((s) => <th key={s.label} className="border border-[#E5E5E5] p-2 bg-[#F5F5F5]">{s.label}</th>)}</tr></thead>
                      <tbody>
                        {v.snapshot.measurements.map((m) => (
                          <tr key={m.name}>
                            <td className="border border-[#E5E5E5] p-2 font-semibold">{m.name}</td>
                            {v.snapshot.sizes.map((s) => {
                              const c = v.snapshot.cells.find((x) => x.measurement === m.name && x.size === s.label);
                              return <td key={s.label} className="border border-[#E5E5E5] p-2 text-center">{c && c.minCm !== null ? cellInputString(c.minCm, c.maxCm) : "—"}</td>;
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </li>
              ))}
            </ul>
          </section>

          {/* Danger zone */}
          <section className="bg-white border border-[#F5C6CB] rounded-lg p-5 mt-6" aria-label="Danger zone">
            <h2 className="font-bold text-[#D30005]">Danger zone</h2>
            <div className="flex gap-3 mt-3 flex-wrap">
              <button type="button" disabled={busy} onClick={async () => {
                setBusy(true);
                const r = await duplicateSizeChartAction(chart.id);
                setBusy(false);
                if (r.ok && r.chartId) router.push(`/admin/size-charts/${r.chartId}`);
                else setErrors(r.errors ?? ["Duplicate failed."]);
              }} className={btnCls}>Duplicate chart</button>
              {!confirmDelete ? (
                <button type="button" onClick={() => setConfirmDelete(true)} className="px-4 py-2 rounded-full border border-[#D30005] text-[#D30005] text-sm">Delete chart…</button>
              ) : (
                <span className="flex gap-3 items-center text-sm">
                  <span>Delete this chart? {chart.products.length > 0 ? `Blocked — ${chart.products.length} product${chart.products.length === 1 ? " uses" : "s use"} it. Reassign them first.` : "This cannot be undone."}</span>
                  <button type="button" disabled={busy || chart.products.length > 0} onClick={async () => {
                    setBusy(true);
                    const r = await deleteSizeChartAction(chart.id);
                    setBusy(false);
                    if (r.ok) router.push("/admin/size-charts");
                    else setErrors(r.errors ?? ["Delete failed."]);
                  }} className="px-4 py-2 rounded-full bg-[#D30005] text-white text-sm disabled:opacity-50">Delete</button>
                  <button type="button" onClick={() => setConfirmDelete(false)} className={btnCls}>Cancel</button>
                </span>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
