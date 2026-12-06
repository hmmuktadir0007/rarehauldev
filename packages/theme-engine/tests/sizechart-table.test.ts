import { describe, expect, it } from "vitest";
import { renderSizeChartTable, sizeChartTableData, type FilterContext } from "../src/filters";

function ctx(): FilterContext {
  return {
    locale: "en",
    locales: {},
    settings: {},
    assetBase: "/theme-assets",
    developerRole: false,
    allowedScriptDomains: [],
    sizeCharts: {},
    cspNonce: "",
    readAsset: () => null,
    warnings: [],
  };
}

const dbChart = {
  name: "Men's Tops",
  measurements: [
    { name: "Chest", order: 0 },
    { name: "Length", order: 1 },
  ],
  sizes: [{ label: "S", order: 0 }, { label: "M", order: 1 }],
  cells: [
    { measurement: "Chest", size: "S", minCm: 96, maxCm: 100 },
    { measurement: "Chest", size: "M", minCm: 101, maxCm: 105 },
    { measurement: "Length", size: "S", minCm: 68, maxCm: null },
    { measurement: "Length", size: "M", minCm: null, maxCm: null },
  ],
};

describe("size_chart_table (spec §7.4)", () => {
  it("renders a DB-shaped chart in cm with ranges, singles and dashes", () => {
    const html = String(renderSizeChartTable(ctx(), dbChart, "cm"));
    expect(html).toContain("<th scope=\"col\">Measurement</th>");
    expect(html).toContain('<th scope="col" data-size="S" class="">S</th>');
    expect(html).toContain("96–100");
    expect(html).toContain(">68<");
    expect(html).toContain(">—<");
    expect(html).toContain('data-unit="cm"');
  });

  it("converts 100 cm to 39.4 in when asked for inches", () => {
    const html = String(renderSizeChartTable(ctx(), dbChart, "in"));
    expect(html).toContain("37.8–39.4");
    expect(html).toContain('data-unit="in"');
    // Both units are present as data attributes for client-side toggling.
    expect(html).toContain('data-cm="96–100"');
    expect(html).toContain('data-in="37.8–39.4"');
  });

  it("highlights the selected size column", () => {
    const html = String(renderSizeChartTable(ctx(), dbChart, "cm", "M"));
    expect(html).toContain('<th scope="col" data-size="M" class="is-selected">M</th>');
    expect(html).toContain('data-size="M"');
    expect(html).toContain('class="is-selected"');
    const sCol = String(renderSizeChartTable(ctx(), dbChart, "cm", "S"));
    expect(sCol).toContain('<th scope="col" data-size="S" class="is-selected">S</th>');
    expect(sCol).not.toContain('<th scope="col" data-size="M" class="is-selected">');
  });

  it("returns empty for a chart with no measurements or sizes", () => {
    expect(renderSizeChartTable(ctx(), { measurements: [], sizes: [], cells: [] })).toBe("");
    expect(renderSizeChartTable(ctx(), null)).toBe("");
  });

  it("still renders the legacy {headers, rows} shape", () => {
    const html = String(
      renderSizeChartTable(ctx(), { headers: ["Measurement", "S"], rows: [{ Measurement: "Chest", S: 96 }] }, "in"),
    );
    expect(html).toContain("37.8");
    expect(html).toContain('data-cm="96"');
  });

  it("sizeChartTableData exposes both units per cell", () => {
    const data = sizeChartTableData(dbChart, "M");
    expect(data?.headers).toEqual(["Measurement", "S", "M"]);
    expect(data?.rows[0].cells[0]).toEqual({ cm: "96–100", in: "37.8–39.4", selected: false });
    expect(data?.rows[0].cells[1].selected).toBe(true);
    expect(data?.rows[1].cells[1]).toEqual({ cm: "—", in: "—", selected: true });
  });
});
