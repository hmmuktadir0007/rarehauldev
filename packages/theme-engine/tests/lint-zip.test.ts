import { describe, it, expect } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { lintTheme, lintSummary } from "../src/lint";
import { validateThemeZip, exportThemeZip } from "../src/zip";

async function readThemeDir(dir: string, base = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(out, await readThemeDir(full, rel));
    else out[rel] = await readFile(full, "utf8");
  }
  return out;
}

const THEME_DIR = path.join(__dirname, "..", "..", "..", "themes", "default");

describe("linter (spec §3A.10)", () => {
  it("flags syntax errors and bad schemas with file/line", () => {
    // Unknown filter: strictFilters makes this a parse error, reported as
    // liquid_syntax with the filter name in the message.
    const badFilter = {
      "sections/bad.liquid": "line1\n{{ x | nosuchfilter }}",
      "config/settings_schema.json": "[]",
      "config/settings_data.json": "{}",
      "layout/theme.liquid": "<html>{{ content_for_layout }}</html>",
      "layout/password.liquid": "<html></html>",
      "templates/index.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/collection.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/product.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/cart.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/search.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/page.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/404.json": JSON.stringify({ sections: {}, order: [] }),
      "locales/en.default.json": "{}",
      "locales/bn.json": "{}",
    };
    const issues1 = lintTheme(badFilter);
    const syntax = issues1.find((i) => i.code === "liquid_syntax");
    expect(syntax).toBeDefined();
    expect(syntax?.line).toBe(2);
    expect(syntax?.message).toMatch(/nosuchfilter/);

    // Bad schema (valid Liquid, invalid schema JSON values) → schema_invalid.
    const badSchema = {
      ...badFilter,
      "sections/bad.liquid":
        "ok\n{% schema %}{\"name\": 1}{% endschema %}",
    };
    const issues2 = lintTheme(badSchema);
    expect(issues2.map((i) => i.code)).toContain("schema_invalid");
  });

  it("warns on missing alt text, icon-only links and hard-coded colours", () => {
    const files = {
      "sections/x.liquid": `<img src="/a.jpg"><a href="/">{{ 'icon-search' | svg }}</a><button></button>\n{% schema %}{"name": "X", "settings": []}{% endschema %}`,
      "assets/theme.css": ".a { color: #FF0000; outline: none; }",
      "config/settings_schema.json": "[]",
      "config/settings_data.json": "{}",
      "layout/theme.liquid": "<html>{{ content_for_layout }}</html>",
      "layout/password.liquid": "<html></html>",
      "templates/index.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/collection.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/product.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/cart.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/search.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/page.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/404.json": JSON.stringify({ sections: {}, order: [] }),
      "locales/en.default.json": "{}",
      "locales/bn.json": "{}",
    };
    const issues = lintTheme(files);
    const codes = new Set(issues.map((i) => i.code));
    expect(codes.has("img_no_alt")).toBe(true);
    expect(codes.has("button_no_label")).toBe(true);
    expect(codes.has("hardcoded_color")).toBe(true);
    expect(codes.has("outline_none")).toBe(true);
  });

  it("the default theme passes with ZERO errors (acceptance criterion)", async () => {
    const files = await readThemeDir(THEME_DIR);
    const issues = lintTheme(files, { developerRole: true });
    const { errors, warnings } = lintSummary(issues);
    if (errors > 0) {
      console.log("DEFAULT THEME LINT ERRORS:", JSON.stringify(issues.filter((i) => i.severity === "error"), null, 2));
    }
    expect(errors).toBe(0);
    // Warnings are allowed but reported for visibility.
    console.log(`default theme lint: ${errors} errors, ${warnings} warnings`);
  });

  it("flags a template referencing a missing section type", () => {
    const files = {
      "templates/product.json": JSON.stringify({
        sections: { main: { type: "nope-section", settings: {} } },
        order: ["main"],
      }),
      "config/settings_schema.json": "[]",
      "config/settings_data.json": "{}",
      "layout/theme.liquid": "<html>{{ content_for_layout }}</html>",
      "layout/password.liquid": "<html></html>",
      "templates/index.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/collection.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/cart.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/search.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/page.json": JSON.stringify({ sections: {}, order: [] }),
      "templates/404.json": JSON.stringify({ sections: {}, order: [] }),
      "locales/en.default.json": "{}",
      "locales/bn.json": "{}",
    };
    const issues = lintTheme(files);
    expect(issues.some((i) => i.code === "template_invalid")).toBe(true);
  });
});

describe("ZIP validation (spec §3A.11, §3A.14)", () => {
  const minimal: Record<string, string> = {
    "config/settings_schema.json": "[]",
    "config/settings_data.json": "{}",
    "layout/theme.liquid": "<html>{{ content_for_layout }}</html>",
    "layout/password.liquid": "<html></html>",
    "templates/index.json": JSON.stringify({ sections: {}, order: [] }),
    "templates/collection.json": JSON.stringify({ sections: {}, order: [] }),
    "templates/product.json": JSON.stringify({ sections: {}, order: [] }),
    "templates/cart.json": JSON.stringify({ sections: {}, order: [] }),
    "templates/search.json": JSON.stringify({ sections: {}, order: [] }),
    "templates/page.json": JSON.stringify({ sections: {}, order: [] }),
    "templates/404.json": JSON.stringify({ sections: {}, order: [] }),
    "locales/en.default.json": "{}",
    "locales/bn.json": "{}",
  };

  it("accepts a valid theme ZIP and rejects one missing layout/theme.liquid", async () => {
    const good = await exportThemeZip(minimal, "test-theme");
    const r = await validateThemeZip(good);
    expect(r.ok).toBe(true);
    expect(Object.keys(r.files ?? {}).length).toBe(Object.keys(minimal).length);

    const missing = { ...minimal };
    delete missing["layout/theme.liquid"];
    const bad = await exportThemeZip(missing, "test-theme");
    const r2 = await validateThemeZip(bad);
    expect(r2.ok).toBe(false);
    expect(r2.errors.join(" ")).toMatch(/layout\/theme\.liquid/);
  });

  it("rejects executable / disallowed file types by name", async () => {
    const withExe = { ...minimal, "assets/evil.exe": "MZ..." };
    const buf = await exportThemeZip(withExe, "test-theme");
    const r = await validateThemeZip(buf);
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toMatch(/evil\.exe/);
  });

  it("rejects a non-ZIP file", async () => {
    const r = await validateThemeZip(Buffer.from("not a zip at all"));
    expect(r.ok).toBe(false);
  });
});
