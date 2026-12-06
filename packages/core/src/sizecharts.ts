/**
 * Size charts — spec §7. Pure logic (no I/O): unit conversion, validation,
 * spreadsheet-paste parsing, CSV parsing, assignment checks.
 *
 * Canonical storage is centimetres. The admin may enter values in cm or
 * inches; conversion happens here (1 inch = 2.54 cm) and the canonical cm
 * value is what gets stored. Display rounds to one decimal place.
 */

export type SizeUnit = "cm" | "in";

export const CM_PER_INCH = 2.54;
/** Largest numeric cell value allowed after conversion to cm (spec §7.3). */
export const MAX_CELL_CM = 300;

export function cmToInches(cm: number): number {
  return Math.round((cm / CM_PER_INCH) * 10) / 10;
}

export function inchesToCm(inches: number): number {
  return Math.round(inches * CM_PER_INCH * 10) / 10;
}

export function toCm(value: number, unit: SizeUnit): number {
  return unit === "in" ? inchesToCm(value) : value;
}

export function fromCm(valueCm: number, unit: SizeUnit): number {
  return unit === "in" ? cmToInches(valueCm) : valueCm;
}

export interface SizeChartMeasurementInput {
  name: string;
  howToMeasure?: string;
  order: number;
}

export interface SizeChartSizeInput {
  label: string;
  order: number;
  fitNote?: string;
}

export interface SizeChartCellInput {
  measurement: string;
  size: string;
  /** Numeric value in the input unit; null = empty cell ("not applicable"). */
  min: number | null;
  /** Null = single value (min only) or empty when min is also null. */
  max: number | null;
  unit: SizeUnit;
}

export interface SizeChartInput {
  name: string;
  category?: string;
  description?: string;
  howToMeasure?: string;
  howToMeasureImage?: string | null;
  fitGuide?: string;
  status?: "active" | "draft";
  measurements: SizeChartMeasurementInput[];
  sizes: SizeChartSizeInput[];
  cells: SizeChartCellInput[];
}

export interface NormalizedSizeChartCell {
  measurement: string;
  size: string;
  /** Canonical centimetres; null = empty cell. */
  minCm: number | null;
  /** Null = single value (minCm only) or empty when minCm is null. */
  maxCm: number | null;
}

export interface NormalizedSizeChart {
  name: string;
  category: string | null;
  description: string | null;
  howToMeasure: string | null;
  howToMeasureImage: string | null;
  fitGuide: string | null;
  status: "active" | "draft";
  measurements: Array<{ name: string; howToMeasure: string | null; order: number }>;
  sizes: Array<{ label: string; order: number; fitNote: string | null }>;
  cells: NormalizedSizeChartCell[];
}

export interface SizeChartValidation {
  errors: string[];
  warnings: string[];
  /** Canonical (cm) chart when there are no errors, else null. */
  normalized: NormalizedSizeChart | null;
}

function cleanLabel(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Validate a chart draft and normalise it to canonical centimetres.
 * Rules (spec §7.3): name required, max 100 chars; at least one
 * measurement and one size; size labels unique case-insensitively;
 * every numeric cell 0–300 cm after conversion; min <= max.
 */
export function validateSizeChart(input: SizeChartInput): SizeChartValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const name = cleanLabel(input.name);
  if (!name) errors.push("Chart name is required.");
  else if (name.length > 100) errors.push("Chart name must be 100 characters or fewer.");

  const measurements = (input.measurements ?? [])
    .map((m, i) => ({ name: cleanLabel(m.name), howToMeasure: cleanLabel(m.howToMeasure) || null, order: i }))
    .filter((m) => m.name !== "");
  const sizes = (input.sizes ?? [])
    .map((s, i) => ({ label: cleanLabel(s.label), order: i, fitNote: cleanLabel(s.fitNote) || null }))
    .filter((s) => s.label !== "");

  if (measurements.length === 0) errors.push("A size chart needs at least one measurement.");
  if (sizes.length === 0) errors.push("A size chart needs at least one size.");

  const seenMeasurements = new Set<string>();
  for (const m of measurements) {
    const key = m.name.toLowerCase();
    if (seenMeasurements.has(key)) errors.push(`Measurement "${m.name}" is listed more than once.`);
    seenMeasurements.add(key);
  }
  const seenSizes = new Set<string>();
  for (const s of sizes) {
    const key = s.label.toLowerCase();
    if (seenSizes.has(key)) errors.push(`Size "${s.label}" is listed more than once (size labels must be unique).`);
    seenSizes.add(key);
  }

  const measurementNames = new Set(measurements.map((m) => m.name.toLowerCase()));
  const sizeLabels = new Set(sizes.map((s) => s.label.toLowerCase()));
  const cells: NormalizedSizeChartCell[] = [];
  for (const c of input.cells ?? []) {
    const measurement = cleanLabel(c.measurement);
    const size = cleanLabel(c.size);
    if (!measurement || !size) continue;
    if (!measurementNames.has(measurement.toLowerCase())) {
      errors.push(`Cell references unknown measurement "${measurement}".`);
      continue;
    }
    if (!sizeLabels.has(size.toLowerCase())) {
      errors.push(`Cell references unknown size "${size}".`);
      continue;
    }
    if (c.min === null || c.min === undefined) {
      if (c.max !== null && c.max !== undefined) {
        errors.push(`Cell ${measurement} / ${size}: a maximum without a minimum is not allowed.`);
      }
      cells.push({ measurement, size, minCm: null, maxCm: null });
      continue;
    }
    if (!Number.isFinite(c.min) || (c.max !== null && c.max !== undefined && !Number.isFinite(c.max))) {
      errors.push(`Cell ${measurement} / ${size}: values must be numbers.`);
      continue;
    }
    const minCm = toCm(c.min, c.unit);
    const maxCm = c.max === null || c.max === undefined ? null : toCm(c.max, c.unit);
    if (minCm < 0 || minCm > MAX_CELL_CM) {
      errors.push(`Cell ${measurement} / ${size}: ${c.min} ${c.unit} is outside 0–${MAX_CELL_CM} cm.`);
      continue;
    }
    if (maxCm !== null && (maxCm < 0 || maxCm > MAX_CELL_CM)) {
      errors.push(`Cell ${measurement} / ${size}: ${c.max} ${c.unit} is outside 0–${MAX_CELL_CM} cm.`);
      continue;
    }
    if (maxCm !== null && maxCm < minCm) {
      errors.push(`Cell ${measurement} / ${size}: the maximum (${c.max}) is smaller than the minimum (${c.min}).`);
      continue;
    }
    cells.push({ measurement, size, minCm, maxCm });
  }

  if (errors.length > 0) return { errors, warnings, normalized: null };
  return {
    errors,
    warnings,
    normalized: {
      name,
      category: cleanLabel(input.category) || null,
      description: cleanLabel(input.description) || null,
      howToMeasure: cleanLabel(input.howToMeasure) || null,
      howToMeasureImage: cleanLabel(input.howToMeasureImage) || null,
      fitGuide: cleanLabel(input.fitGuide) || null,
      status: input.status === "draft" ? "draft" : "active",
      measurements: measurements.map((m, i) => ({ ...m, order: i })),
      sizes: sizes.map((s, i) => ({ ...s, order: i })),
      cells,
    },
  };
}

/** Format one cell for display. Empty → dash; single value → just it. */
export function formatCellValue(minCm: number | null, maxCm: number | null, unit: SizeUnit): string {
  if (minCm === null || minCm === undefined) return "—";
  const min = fromCm(minCm, unit);
  if (maxCm === null || maxCm === undefined) return String(min);
  return `${min}–${fromCm(maxCm, unit)}`;
}

/* ------------------------------------------------------------------ */
/* Spreadsheet paste (TSV)                                             */
/* ------------------------------------------------------------------ */

export interface PastedGrid {
  /** First row: size labels (first cell is the measurement header). */
  headers: string[];
  /** Each row: [measurement name, cell, cell, ...]. */
  rows: string[][];
  errors: string[];
}

/**
 * Parse a spreadsheet paste (Ctrl+V into the grid): tab-separated cells,
 * newline-separated rows. Trailing empty rows/columns are dropped.
 */
export function parsePastedGrid(text: string): PastedGrid {
  const errors: string[] = [];
  const lines = text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.split("\t").map((c) => c.trim()))
    .filter((cells) => cells.some((c) => c !== ""));
  if (lines.length === 0) return { headers: [], rows: [], errors: ["Nothing to paste — the clipboard was empty."] };
  const width = Math.max(...lines.map((l) => l.length));
  const grid = lines.map((l) => {
    while (l.length < width) l.push("");
    return l;
  });
  const headers = grid[0].slice(1);
  const rows = grid.slice(1);
  if (headers.length === 0) errors.push("The pasted data has no size columns (first row should list the sizes).");
  if (rows.length === 0) errors.push("The pasted data has no measurement rows.");
  return { headers, rows, errors };
}

/** Parse one cell's text: "" → empty; "96" → single; "96-100" / "96–100" → range. */
export function parseCellText(text: string): { min: number | null; max: number | null; error?: string } {
  const t = text.trim();
  if (t === "" || t === "—" || t === "-") return { min: null, max: null };
  const range = t.match(/^(-?\d+(?:\.\d+)?)\s*[–—-]\s*(-?\d+(?:\.\d+)?)$/);
  if (range) {
    const min = Number(range[1]);
    const max = Number(range[2]);
    if (max < min) return { min, max, error: `"${t}": the maximum is smaller than the minimum.` };
    return { min, max };
  }
  const single = t.match(/^(-?\d+(?:\.\d+)?)$/);
  if (single) return { min: Number(single[1]), max: null };
  return { min: null, max: null, error: `"${t}" is not a number or a range like "96–100".` };
}

/**
 * Turn a pasted grid into a chart draft (values in the given input unit).
 * The first column holds measurement names, the first row holds size labels.
 */
export function gridToChartDraft(
  grid: PastedGrid,
  unit: SizeUnit,
): { measurements: SizeChartMeasurementInput[]; sizes: SizeChartSizeInput[]; cells: SizeChartCellInput[]; errors: string[] } {
  const errors = [...grid.errors];
  const sizes = grid.headers.map((label, i) => ({ label, order: i }));
  const measurements: SizeChartMeasurementInput[] = [];
  const cells: SizeChartCellInput[] = [];
  grid.rows.forEach((row, r) => {
    const name = row[0] ?? "";
    if (!name) {
      errors.push(`Row ${r + 2}: measurement name is empty.`);
      return;
    }
    measurements.push({ name, order: measurements.length });
    grid.headers.forEach((label, c) => {
      const parsed = parseCellText(row[c + 1] ?? "");
      if (parsed.error) errors.push(`Row ${r + 2} (${name} / ${label}): ${parsed.error}`);
      else cells.push({ measurement: name, size: label, min: parsed.min, max: parsed.max, unit });
    });
  });
  return { measurements, sizes, cells, errors };
}

/* ------------------------------------------------------------------ */
/* CSV import                                                          */
/* ------------------------------------------------------------------ */

export interface CsvRowError {
  row: number;
  message: string;
}

/** Minimal CSV parser: handles quoted fields, embedded commas and quotes. */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") pushField();
    else if (ch === "\n") pushRow();
    else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      pushRow();
    } else field += ch;
  }
  if (field !== "" || row.length > 0) pushRow();
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
}

/**
 * Parse a size-chart CSV: first row is the header (first cell "Measurement",
 * rest are size labels); each following row is a measurement with cell
 * values. Returns a draft plus row-level errors (Section 6.2 style).
 */
export function parseSizeChartCsv(
  text: string,
  unit: SizeUnit,
): {
  measurements: SizeChartMeasurementInput[];
  sizes: SizeChartSizeInput[];
  cells: SizeChartCellInput[];
  errors: CsvRowError[];
} {
  const errors: CsvRowError[] = [];
  const rows = parseCsvRows(text);
  if (rows.length === 0) return { measurements: [], sizes: [], cells: [], errors: [{ row: 0, message: "The file is empty." }] };
  const header = rows[0];
  if (header.length < 2) {
    return { measurements: [], sizes: [], cells: [], errors: [{ row: 1, message: "The first row must list the sizes, e.g. Measurement,S,M,L." }] };
  }
  const sizes = header.slice(1).map((label, i) => ({ label, order: i }));
  const seen = new Set<string>();
  for (const s of sizes) {
    if (!s.label) errors.push({ row: 1, message: "A size column has no label." });
    const key = s.label.toLowerCase();
    if (seen.has(key)) errors.push({ row: 1, message: `Size "${s.label}" is listed more than once.` });
    seen.add(key);
  }
  const measurements: SizeChartMeasurementInput[] = [];
  const cells: SizeChartCellInput[] = [];
  rows.slice(1).forEach((row, idx) => {
    const rowNo = idx + 2;
    const name = row[0] ?? "";
    if (!name) {
      errors.push({ row: rowNo, message: "Measurement name is empty." });
      return;
    }
    measurements.push({ name, order: measurements.length });
    sizes.forEach((s, c) => {
      const parsed = parseCellText(row[c + 1] ?? "");
      if (parsed.error) errors.push({ row: rowNo, message: `${name} / ${s.label}: ${parsed.error}` });
      else cells.push({ measurement: name, size: s.label, min: parsed.min, max: parsed.max, unit });
    });
  });
  if (measurements.length === 0) errors.push({ row: 0, message: "No measurement rows found." });
  return { measurements, sizes, cells, errors };
}

/* ------------------------------------------------------------------ */
/* Assignment checks                                                   */
/* ------------------------------------------------------------------ */

export interface AssignableProduct {
  id: string;
  title: string;
  /** Size-axis option values (e.g. ["S","M","L"]); empty = no size axis. */
  sizeValues: string[];
}

/** Warning (not error) when a product's size value has no matching column. */
export function sizeColumnWarnings(
  chart: { sizes: Array<{ label: string }> },
  products: AssignableProduct[],
): string[] {
  const labels = new Set(chart.sizes.map((s) => s.label.toLowerCase()));
  const warnings: string[] = [];
  for (const p of products) {
    const missing = p.sizeValues.filter((v) => !labels.has(v.toLowerCase()));
    if (missing.length > 0) {
      warnings.push(
        `${p.title}: size${missing.length > 1 ? "s" : ""} ${missing.map((m) => `"${m}"`).join(", ")} have no column in this chart.`,
      );
    }
  }
  return warnings;
}

/**
 * A chart may only be assigned to a product with a size axis — unless the
 * admin explicitly confirms (spec §7.3).
 */
export function checkAssignToProduct(
  chart: { sizes: Array<{ label: string }> },
  product: AssignableProduct,
  opts: { confirmNoSizeAxis?: boolean } = {},
): { error?: string; warnings: string[] } {
  if (product.sizeValues.length === 0) {
    if (!opts.confirmNoSizeAxis) {
      return {
        error: `${product.title} has no size option, so a size chart does not apply. Tick "Assign anyway" to confirm.`,
        warnings: [],
      };
    }
    return { warnings: [`${product.title} has no size option — the chart will not show on its page.`] };
  }
  return { warnings: sizeColumnWarnings(chart, [product]) };
}
