import { describe, expect, it } from "vitest";
import {
  cmToInches,
  inchesToCm,
  formatCellValue,
  validateSizeChart,
  parsePastedGrid,
  parseCellText,
  gridToChartDraft,
  parseCsvRows,
  parseSizeChartCsv,
  sizeColumnWarnings,
  checkAssignToProduct,
  type SizeChartInput,
} from "../src/sizecharts";

function baseChart(overrides: Partial<SizeChartInput> = {}): SizeChartInput {
  return {
    name: "Men's Tops",
    measurements: [
      { name: "Chest", order: 0 },
      { name: "Length", order: 1 },
    ],
    sizes: [
      { label: "S", order: 0 },
      { label: "M", order: 1 },
    ],
    cells: [
      { measurement: "Chest", size: "S", min: 96, max: 100, unit: "cm" },
      { measurement: "Chest", size: "M", min: 101, max: 105, unit: "cm" },
      { measurement: "Length", size: "S", min: 68, max: 69, unit: "cm" },
      { measurement: "Length", size: "M", min: 70, max: 71, unit: "cm" },
    ],
    ...overrides,
  };
}

describe("unit conversion (spec §7.2)", () => {
  it("converts 100 cm to 39.4 in (1 in = 2.54 cm, one decimal)", () => {
    expect(cmToInches(100)).toBe(39.4);
  });
  it("converts 96 cm to 37.8 in and back (one-decimal rounding both ways)", () => {
    expect(cmToInches(96)).toBe(37.8);
    // 39.4 in × 2.54 = 100.076 cm → 100.1 after rounding: a cm→in→cm round
    // trip is lossy at one decimal, which the spec accepts.
    expect(inchesToCm(39.4)).toBe(100.1);
    expect(inchesToCm(40)).toBe(101.6);
  });
  it("rounds to one decimal place", () => {
    expect(cmToInches(101)).toBe(39.8);
    expect(cmToInches(42)).toBe(16.5);
  });
  it("formats ranges, single values and empty cells", () => {
    expect(formatCellValue(96, 100, "cm")).toBe("96–100");
    expect(formatCellValue(96, 100, "in")).toBe("37.8–39.4");
    expect(formatCellValue(96, null, "cm")).toBe("96");
    expect(formatCellValue(null, null, "cm")).toBe("—");
  });
});

describe("validateSizeChart", () => {
  it("accepts a valid chart and normalises inches to canonical cm", () => {
    const inches = baseChart({
      cells: [{ measurement: "Chest", size: "S", min: 39.4, max: 40, unit: "in" }],
    });
    const v = validateSizeChart(inches);
    expect(v.errors).toEqual([]);
    expect(v.normalized?.cells[0]).toEqual({ measurement: "Chest", size: "S", minCm: 100.1, maxCm: 101.6 });
  });
  it("requires a name (max 100 chars), a measurement and a size", () => {
    expect(validateSizeChart(baseChart({ name: "" })).errors).toContain("Chart name is required.");
    expect(validateSizeChart(baseChart({ name: "x".repeat(101) })).errors).toContain(
      "Chart name must be 100 characters or fewer.",
    );
    expect(validateSizeChart(baseChart({ measurements: [] })).errors).toContain(
      "A size chart needs at least one measurement.",
    );
    expect(validateSizeChart(baseChart({ sizes: [] })).errors).toContain("A size chart needs at least one size.");
  });
  it("rejects duplicate size labels case-insensitively", () => {
    const v = validateSizeChart(baseChart({ sizes: [{ label: "S", order: 0 }, { label: "s", order: 1 }] }));
    expect(v.errors.some((e) => e.includes('"s" is listed more than once'))).toBe(true);
  });
  it("rejects cells outside 0–300 cm after conversion", () => {
    const v = validateSizeChart(
      baseChart({ cells: [{ measurement: "Chest", size: "S", min: 301, max: null, unit: "cm" }] }),
    );
    expect(v.errors.some((e) => e.includes("outside 0–300 cm"))).toBe(true);
  });
  it("rejects min greater than max", () => {
    const v = validateSizeChart(
      baseChart({ cells: [{ measurement: "Chest", size: "S", min: 100, max: 96, unit: "cm" }] }),
    );
    expect(v.errors.some((e) => e.includes("smaller than the minimum"))).toBe(true);
  });
  it("rejects cells referencing unknown measurements or sizes", () => {
    const v = validateSizeChart(
      baseChart({ cells: [{ measurement: "Waist", size: "S", min: 80, max: 84, unit: "cm" }] }),
    );
    expect(v.errors.some((e) => e.includes('unknown measurement "Waist"'))).toBe(true);
  });
});

describe("spreadsheet paste", () => {
  it("parses tab/newline grids", () => {
    const grid = parsePastedGrid("Measurement\tS\tM\nChest\t96-100\t101-105\nLength\t68\t70\n");
    expect(grid.headers).toEqual(["S", "M"]);
    expect(grid.rows).toEqual([
      ["Chest", "96-100", "101-105"],
      ["Length", "68", "70"],
    ]);
    expect(grid.errors).toEqual([]);
  });
  it("parses ranges, single values and empty cells", () => {
    expect(parseCellText("96–100")).toEqual({ min: 96, max: 100 });
    expect(parseCellText("96 - 100")).toEqual({ min: 96, max: 100 });
    expect(parseCellText("68")).toEqual({ min: 68, max: null });
    expect(parseCellText("")).toEqual({ min: null, max: null });
    expect(parseCellText("—")).toEqual({ min: null, max: null });
    expect(parseCellText("big").error).toMatch(/not a number/);
    expect(parseCellText("100-96").error).toMatch(/smaller than the minimum/);
  });
  it("turns a pasted grid into a chart draft", () => {
    const grid = parsePastedGrid("Measurement\tS\tM\nChest\t96-100\t101-105\nLength\t68\t70\n");
    const draft = gridToChartDraft(grid, "cm");
    expect(draft.errors).toEqual([]);
    expect(draft.measurements.map((m) => m.name)).toEqual(["Chest", "Length"]);
    expect(draft.sizes.map((s) => s.label)).toEqual(["S", "M"]);
    expect(draft.cells).toContainEqual({ measurement: "Chest", size: "S", min: 96, max: 100, unit: "cm" });
    expect(draft.cells).toContainEqual({ measurement: "Length", size: "M", min: 70, max: null, unit: "cm" });
  });
  it("reports an empty clipboard", () => {
    expect(parsePastedGrid("   \n\t\n").errors.length).toBeGreaterThan(0);
  });
});

describe("CSV parsing", () => {
  it("parses quoted fields and commas", () => {
    expect(parseCsvRows('a,"b,c","d""e"\n1,2,3')).toEqual([
      ["a", "b,c", 'd"e'],
      ["1", "2", "3"],
    ]);
  });
  it("parses a chart CSV and reports row errors", () => {
    const { measurements, sizes, cells, errors } = parseSizeChartCsv(
      "Measurement,S,M\nChest,96-100,101-105\nLength,68,big\n",
      "cm",
    );
    expect(sizes.map((s) => s.label)).toEqual(["S", "M"]);
    expect(measurements.map((m) => m.name)).toEqual(["Chest", "Length"]);
    expect(cells).toContainEqual({ measurement: "Chest", size: "M", min: 101, max: 105, unit: "cm" });
    expect(errors).toHaveLength(1);
    expect(errors[0].row).toBe(3);
    expect(errors[0].message).toMatch(/Length \/ M/);
  });
  it("rejects a header without size columns", () => {
    const { errors } = parseSizeChartCsv("Measurement\nChest,96\n", "cm");
    expect(errors.some((e) => e.message.includes("must list the sizes"))).toBe(true);
  });
});

describe("assignment checks", () => {
  const chart = { sizes: [{ label: "S" }, { label: "M" }, { label: "L" }] };
  it("warns when a product size has no matching column", () => {
    const warnings = sizeColumnWarnings(chart, [
      { id: "1", title: "Tee", sizeValues: ["S", "XL"] },
      { id: "2", title: "Kurta", sizeValues: ["M"] },
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/Tee.*\"XL\"/);
  });
  it("errors when assigning to a product with no size axis unless confirmed", () => {
    const noAxis = { id: "1", title: "Cap", sizeValues: [] };
    expect(checkAssignToProduct(chart, noAxis).error).toMatch(/has no size option/);
    const confirmed = checkAssignToProduct(chart, noAxis, { confirmNoSizeAxis: true });
    expect(confirmed.error).toBeUndefined();
    expect(confirmed.warnings).toHaveLength(1);
  });
});
