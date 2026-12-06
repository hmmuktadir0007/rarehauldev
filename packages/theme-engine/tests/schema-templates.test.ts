import { describe, it, expect } from "vitest";
import { validateSectionSchema, validateSettingsSchema, validateSettingsValues } from "../src/schema";
import { loadTemplate, addSectionInstance, duplicateSectionInstance } from "../src/templates";
import { settingsToCssVars, contrastRatio, checkSchemeContrast } from "../src/cssvars";
import { diffFiles, summarizeChanges } from "../src/diff";

describe("section schema validation (spec §3A.5)", () => {
  const good = JSON.stringify({
    name: "Hero carousel",
    settings: [
      { type: "checkbox", id: "autoplay", label: "Autoplay", default: false },
      { type: "range", id: "interval", min: 3, max: 10, step: 1, unit: "s", label: "Interval", default: 5 },
    ],
    blocks: [{ type: "slide", name: "Slide", settings: [{ type: "text", id: "heading", label: "Heading", default: "New" }] }],
    max_blocks: 5,
    presets: [{ name: "Hero carousel" }],
  });

  it("accepts a valid schema", () => {
    const r = validateSectionSchema(good);
    expect(r.ok).toBe(true);
  });

  it("rejects invalid JSON", () => {
    expect(validateSectionSchema("{oops").ok).toBe(false);
  });

  it("requires max_blocks when blocks exist", () => {
    const r = validateSectionSchema(JSON.stringify({
      name: "X",
      blocks: [{ type: "slide", name: "Slide", settings: [] }],
    }));
    expect(r.ok).toBe(false);
    expect(r.ok ? [] : r.errors).toContain("max_blocks required when blocks exist");
  });

  it("rejects duplicate setting ids and bad ids", () => {
    const dup = validateSectionSchema(JSON.stringify({
      name: "X",
      settings: [
        { type: "text", id: "heading", label: "A" },
        { type: "text", id: "heading", label: "B" },
      ],
    }));
    expect(dup.ok).toBe(false);
    const badId = validateSectionSchema(JSON.stringify({
      name: "X",
      settings: [{ type: "text", id: "Heading!", label: "A" }],
    }));
    expect(badId.ok).toBe(false);
  });

  it("requires labels and type-matching defaults", () => {
    const noLabel = validateSectionSchema(JSON.stringify({
      name: "X",
      settings: [{ type: "text", id: "heading" }],
    }));
    expect(noLabel.ok).toBe(false);
    const badDefault = validateSectionSchema(JSON.stringify({
      name: "X",
      settings: [{ type: "checkbox", id: "on", label: "On", default: "yes" }],
    }));
    expect(badDefault.ok).toBe(false);
    const badRange = validateSectionSchema(JSON.stringify({
      name: "X",
      settings: [{ type: "range", id: "r", label: "R", min: 10, max: 3, default: 5 }],
    }));
    expect(badRange.ok).toBe(false);
  });

  it("caps max_blocks at 50", () => {
    const r = validateSectionSchema(JSON.stringify({
      name: "X",
      blocks: [{ type: "b", name: "B", settings: [] }],
      max_blocks: 51,
    }));
    expect(r.ok).toBe(false);
  });
});

describe("settings schema validation (spec §3A.7)", () => {
  it("accepts a valid schema and flags bad ids/types", () => {
    const schema = JSON.stringify([
      { name: "Colours", settings: [{ type: "color", id: "color_primary", label: "Primary", default: "#111111" }] },
    ]);
    expect(validateSettingsSchema(schema).ok).toBe(true);
    expect(validateSettingsValues(schema, { color_primary: "#111111" })).toEqual([]);
    expect(validateSettingsValues(schema, { color_primary: 42 })).toHaveLength(1);
    const bad = validateSettingsSchema(JSON.stringify([
      { name: "X", settings: [{ type: "nope", id: "Bad Id", label: "L" }] },
    ]));
    expect(bad.ok).toBe(false);
  });
});

describe("template loader (spec §3A.6)", () => {
  const types = ["hero-carousel", "product-rail"];
  it("loads a valid template", () => {
    const r = loadTemplate(JSON.stringify({
      sections: { hero: { type: "hero-carousel", settings: {} } },
      order: ["hero"],
    }), types);
    expect(r.ok).toBe(true);
    expect(r.missingTypes).toEqual([]);
  });

  it("flags a template referencing a deleted section", () => {
    const r = loadTemplate(JSON.stringify({
      sections: { gone: { type: "deleted-section", settings: {} } },
      order: ["gone"],
    }), types);
    expect(r.ok).toBe(false);
    expect(r.missingTypes).toContain("deleted-section");
  });

  it("flags order entries with no instance", () => {
    const r = loadTemplate(JSON.stringify({ sections: {}, order: ["nope"] }), types);
    expect(r.ok).toBe(false);
  });

  it("adds and duplicates instances with unique ids", () => {
    const base = { sections: {}, order: [] as string[] };
    const { template, id } = addSectionInstance(base, "hero-carousel");
    expect(id).toBe("hero-carousel");
    expect(template.order).toEqual(["hero-carousel"]);
    const dup = duplicateSectionInstance(template, id);
    expect(dup?.newId).toBe("hero-carousel-2");
    expect(dup?.template.sections["hero-carousel-2"].type).toBe("hero-carousel");
  });
});

describe("CSS variables + contrast (spec §3A.7)", () => {
  it("generates variables from settings", () => {
    const css = settingsToCssVars({
      color_primary: "#111111",
      page_max_width: 1600,
      button_radius: 999,
      font_heading: "Inter",
      scheme_light: { background: "#FFFFFF", text: "#111111", button: "#111111", border: "#E5E5E5" },
    });
    expect(css).toContain("--color-primary: #111111;");
    expect(css).toContain("--page-max-width: 1600px;");
    expect(css).toContain("--button-radius: 999px;");
    expect(css).toContain('--font-heading-family: "Inter"');
    expect(css).toContain("--scheme-light-background: #FFFFFF;");
  });

  it("contrast ratio: black on white is 21:1, and the check warns on low contrast", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 0);
    expect(checkSchemeContrast("Bad", { background: "#FFFFFF", text: "#EEEEEE", button: "#FFFFFF", border: "#E5E5E5" }).length).toBeGreaterThan(0);
    expect(checkSchemeContrast("Good", { background: "#FFFFFF", text: "#111111", button: "#111111", border: "#E5E5E5" })).toEqual([]);
  });
});

describe("version diff (spec §3A.11)", () => {
  it("reports added/removed/changed files", () => {
    const diffs = diffFiles(
      { "a.liquid": "line1\nline2", "b.liquid": "gone" },
      { "a.liquid": "line1\nline3", "c.liquid": "new" },
    );
    const byPath = Object.fromEntries(diffs.map((d) => [d.path, d]));
    expect(byPath["a.liquid"].status).toBe("changed");
    expect(byPath["b.liquid"].status).toBe("removed");
    expect(byPath["c.liquid"].status).toBe("added");
    expect(summarizeChanges({ "a.liquid": "x" }, { "a.liquid": "x" })).toBe("No file changes");
  });
});
