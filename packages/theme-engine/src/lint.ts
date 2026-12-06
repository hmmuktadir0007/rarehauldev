/**
 * Theme linter — spec §3A.10. Live linting (per file) and the full
 * "theme check" (whole theme). Errors block publishing; warnings do not.
 * Every issue carries file/line/column.
 */
import { createThemeEngine, splitSchema, findRenderTags, findSectionTags } from "./engine";
import { validateSectionSchema, validateSettingsSchema } from "./schema";
import { loadTemplate, sectionTypesInFiles, snippetNamesInFiles } from "./templates";
import { RENDER_LIMITS, REQUIRED_THEME_FILES, findMissingThemeFiles } from "./index";

export interface LintIssue {
  file: string;
  line?: number;
  column?: number;
  severity: "error" | "warning";
  code: string;
  message: string;
}

const BUILTIN_FILTERS = new Set([
  "abs", "append", "array_to_sentence_string", "at_least", "at_most",
  "base64_decode", "base64_encode", "capitalize", "ceil", "cgi_escape",
  "compact", "concat", "date", "date_to_long_string", "date_to_rfc822",
  "date_to_string", "date_to_xmlschema", "default", "divided_by", "downcase",
  "escape", "escape_once", "find", "find_exp", "find_index", "find_index_exp",
  "first", "floor", "group_by", "group_by_exp", "has", "has_exp", "hmac_sha256",
  "inspect", "join", "json", "jsonify", "last", "lstrip", "map", "minus",
  "modulo", "newline_to_br", "normalize_whitespace", "number_of_words",
  "plus", "pop", "prepend", "push", "raw", "reject", "reject_exp", "remove",
  "remove_first", "remove_last", "replace", "replace_first", "replace_last",
  "reverse", "round", "rstrip", "sample", "sha256", "shift", "size", "slice",
  "slugify", "sort", "sort_natural", "split", "squish", "strip", "strip_html",
  "strip_newlines", "sum", "times", "to_integer", "truncate", "truncatewords",
  "uniq", "unshift", "upcase", "uri_escape", "url_decode", "url_encode",
  "where", "where_exp", "xml_escape",
]);

const CUSTOM_FILTERS = new Set([
  "money", "money_without_currency", "money_with_currency",
  "money_without_trailing_zeros", "asset_url", "asset_img_url", "image_url",
  "img_tag", "script_tag", "stylesheet_tag", "inline_asset_content", "svg",
  "t", "handleize", "url_for", "link_to", "link_to_type", "link_to_vendor",
  "size_chart_table", "variant_option_values", "in_stock_label",
]);

const BUILTIN_TAGS = new Set([
  "assign", "break", "capture", "case", "comment", "continue", "cycle",
  "decrement", "echo", "for", "if", "include", "increment", "layout",
  "liquid", "raw", "render", "tablerow", "unless", "when", "else", "elsif",
  "endassign", "endcapture", "endcase", "endcomment", "endfor", "endif",
  "endunless", "endtablerow", "endraw", "endliquid",
]);

const CUSTOM_TAGS = new Set([
  "section", "schema", "endschema", "style", "endstyle", "stylesheet",
  "javascript", "endjavascript", "form", "endform", "paginate", "endpaginate",
  "content_for", "endcontent_for",
]);

function lineCol(source: string, index: number): { line: number; column: number } {
  const before = source.slice(0, index);
  const line = before.split("\n").length;
  const column = index - before.lastIndexOf("\n");
  return { line, column };
}

function lineColFromMessage(message: string): { line?: number; column?: number } {
  const m = message.match(/line:(\d+), col:(\d+)/);
  if (!m) return {};
  return { line: Number(m[1]), column: Number(m[2]) };
}

/** Lint one Liquid source string. `engine` is used for parsing. */
export function lintLiquidSource(
  source: string,
  file: string,
  engine: ReturnType<typeof createThemeEngine>,
  opts: { developerRole?: boolean } = {},
): LintIssue[] {
  const issues: LintIssue[] = [];
  const { markup, schemaJson, schemaError } = splitSchema(source);

  // 1. Parse (syntax + unknown tags).
  try {
    engine.parse(markup);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const { line, column } = lineColFromMessage(message);
    issues.push({ file, line, column, severity: "error", code: "liquid_syntax", message });
    return issues; // A file that does not parse cannot be checked further.
  }

  // 2. Unknown tags / filters (static scan). Comment and raw blocks are
  // not code — blank them out first, keeping line numbers intact.
  const scanSource = source
    .replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\{%-?\s*raw\s*-?%\}[\s\S]*?\{%-?\s*endraw\s*-?%\}/g, (m) => m.replace(/[^\n]/g, " "));
  const tagRe = /\{%\s*-?\s*([a-zA-Z_][a-zA-Z0-9_]*)/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(scanSource)) !== null) {
    const name = m[1];
    if (!BUILTIN_TAGS.has(name) && !CUSTOM_TAGS.has(name)) {
      const { line, column } = lineCol(source, m.index);
      issues.push({
        file, line, column, severity: "error", code: "unknown_tag",
        message: `Unknown tag "${name}"`,
      });
    }
  }
  const filterRe = /\|\s*([a-zA-Z_][a-zA-Z0-9_]*)/g;
  while ((m = filterRe.exec(scanSource)) !== null) {
    const name = m[1];
    if (!BUILTIN_FILTERS.has(name) && !CUSTOM_FILTERS.has(name)) {
      const { line, column } = lineCol(source, m.index);
      issues.push({
        file, line, column, severity: "error", code: "unknown_filter",
        message: `Unknown filter "${name}"`,
      });
    }
  }

  // 3. Schema block.
  if (file.startsWith("sections/")) {
    if (schemaJson === null && !schemaError) {
      issues.push({ file, severity: "error", code: "missing_schema", message: "Section has no {% schema %} block" });
    } else if (schemaError) {
      issues.push({ file, severity: "error", code: "schema_json", message: `Schema is not valid JSON: ${schemaError}` });
    } else if (schemaJson) {
      const result = validateSectionSchema(schemaJson);
      if (!result.ok) {
        for (const e of result.errors) {
          issues.push({ file, severity: "error", code: "schema_invalid", message: e });
        }
      }
    }
  } else if (schemaJson !== null || schemaError) {
    issues.push({ file, severity: "warning", code: "schema_unexpected", message: "Schema block found outside sections/" });
  }

  // 4. `raw` filter usage — developer role required to publish with it.
  const rawRe = /\|\s*raw\b/g;
  while ((m = rawRe.exec(source)) !== null) {
    const { line, column } = lineCol(source, m.index);
    if (opts.developerRole) {
      issues.push({
        file, line, column, severity: "warning", code: "raw_filter",
        message: "raw filter outputs unescaped HTML — only for trusted admin-authored content",
      });
    } else {
      issues.push({
        file, line, column, severity: "error", code: "raw_filter_role",
        message: "The raw filter requires the theme developer role",
      });
    }
  }

  // 5. Accessibility warnings.
  const imgRe = /<img\b[^>]*>/gi;
  while ((m = imgRe.exec(source)) !== null) {
    if (!/alt\s*=/.test(m[0])) {
      const { line, column } = lineCol(source, m.index);
      issues.push({ file, line, column, severity: "warning", code: "img_no_alt", message: "Image without alt text" });
    }
  }
  const btnRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
  while ((m = btnRe.exec(source)) !== null) {
    const attrs = m[1];
    const inner = m[2].replace(/\{%[^%]*%\}/g, "").replace(/<[^>]+>/g, "").trim();
    if (!inner && !/aria-label\s*=/.test(attrs)) {
      const { line, column } = lineCol(source, m.index);
      issues.push({ file, line, column, severity: "warning", code: "button_no_label", message: "Button without a text label or aria-label" });
    }
  }
  const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  while ((m = linkRe.exec(source)) !== null) {
    const attrs = m[1];
    const inner = m[2].replace(/\{%[^%]*%\}/g, "").replace(/<[^>]+>/g, "").trim();
    if (!inner && !/aria-label\s*=/.test(attrs)) {
      const { line, column } = lineCol(source, m.index);
      issues.push({ file, line, column, severity: "warning", code: "link_icon_only", message: "Link with only an icon and no label" });
    }
  }

  return issues;
}

/** Lint one CSS source string. */
export function lintCssSource(source: string, file: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
  let m: RegExpExecArray | null;
  while ((m = hexRe.exec(source)) !== null) {
    const { line, column } = lineCol(source, m.index);
    issues.push({
      file, line, column, severity: "warning", code: "hardcoded_color",
      message: `Hard-coded colour ${m[0]} — use a CSS variable from theme settings`,
    });
  }
  if (/outline\s*:\s*none/i.test(source) && !/:focus/i.test(source)) {
    issues.push({
      file, severity: "warning", code: "outline_none",
      message: "outline: none without a :focus replacement removes the visible focus indicator",
    });
  }
  return issues;
}

export interface LintOptions {
  developerRole?: boolean;
}

/** Full theme check — every file, plus cross-file rules. */
export function lintTheme(
  files: Record<string, string>,
  opts: LintOptions = {},
): LintIssue[] {
  const issues: LintIssue[] = [];
  const engine = createThemeEngine(files, { developerRole: true });

  // Required files.
  for (const missing of findMissingThemeFiles(Object.keys(files))) {
    issues.push({ file: missing, severity: "error", code: "missing_file", message: `Required theme file is missing: ${missing}` });
  }

  // File names + sizes.
  let totalCss = 0;
  for (const [path, content] of Object.entries(files)) {
    const base = path.split("/").pop() ?? "";
    if (base.length > 80 || !/^[a-z0-9][a-z0-9._-]*$/.test(base)) {
      issues.push({ file: path, severity: "error", code: "bad_filename", message: "File name must be lowercase (letters, digits, hyphens, underscores, dots), max 80 characters" });
    }
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > RENDER_LIMITS.maxTemplateKb * 1024) {
      issues.push({ file: path, severity: "error", code: "file_too_large", message: `File exceeds the ${RENDER_LIMITS.maxTemplateKb} KB limit` });
    }
    if (path.startsWith("assets/") && path.endsWith(".css")) {
      totalCss += bytes;
      if (bytes > 300 * 1024) {
        issues.push({ file: path, severity: "error", code: "css_too_large", message: "CSS file exceeds the 300 KB limit" });
      }
    }
    if (path.startsWith("assets/") && path.endsWith(".js") && bytes > 300 * 1024) {
      issues.push({ file: path, severity: "error", code: "js_too_large", message: "JS file exceeds the 300 KB limit" });
    }
  }
  if (totalCss > 1024 * 1024) {
    issues.push({ file: "assets/", severity: "error", code: "css_total_too_large", message: "Total CSS exceeds the 1 MB limit" });
  }

  // Liquid files.
  for (const [path, content] of Object.entries(files)) {
    if (path.endsWith(".liquid")) {
      issues.push(...lintLiquidSource(content, path, engine, opts));
    }
    if (path.endsWith(".css")) {
      issues.push(...lintCssSource(content, path));
    }
  }

  // Config JSON.
  if (files["config/settings_schema.json"]) {
    const r = validateSettingsSchema(files["config/settings_schema.json"]);
    if (!r.ok) {
      for (const e of r.errors) issues.push({ file: "config/settings_schema.json", severity: "error", code: "settings_schema", message: e });
    }
  }
  if (files["config/settings_data.json"]) {
    try {
      JSON.parse(files["config/settings_data.json"]);
    } catch (err) {
      issues.push({ file: "config/settings_data.json", severity: "error", code: "json", message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  // Templates reference existing sections.
  const sectionTypes = sectionTypesInFiles(files);
  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith("templates/") || !path.endsWith(".json")) continue;
    const result = loadTemplate(content, sectionTypes);
    if (!result.ok) {
      for (const e of result.errors) {
        issues.push({ file: path, severity: "error", code: "template_invalid", message: e });
      }
    }
  }

  // Unused snippets.
  const usedSnippets = new Set<string>();
  for (const [path, content] of Object.entries(files)) {
    if (!path.endsWith(".liquid")) continue;
    for (const name of findRenderTags(content)) usedSnippets.add(name);
    for (const name of findSectionTags(content)) usedSnippets.add(name);
  }
  for (const name of snippetNamesInFiles(files)) {
    if (!usedSnippets.has(name)) {
      issues.push({ file: `snippets/${name}.liquid`, severity: "warning", code: "unused_snippet", message: `Snippet "${name}" is never rendered` });
    }
  }

  // Missing Bengali translations.
  const en = safeJson(files["locales/en.default.json"]);
  const bn = safeJson(files["locales/bn.json"]);
  if (en && bn) {
    for (const key of Object.keys(en)) {
      if (!(key in bn)) {
        issues.push({ file: "locales/bn.json", severity: "warning", code: "missing_translation", message: `Missing Bengali translation for "${key}" (falls back to English)` });
      }
    }
  }

  return issues;
}

function safeJson(source: string | undefined): Record<string, string> | null {
  if (!source) return null;
  try {
    const parsed = JSON.parse(source) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : null;
  } catch {
    return null;
  }
}

/** Errors block publishing; warnings do not. */
export function lintSummary(issues: LintIssue[]): { errors: number; warnings: number } {
  return {
    errors: issues.filter((i) => i.severity === "error").length,
    warnings: issues.filter((i) => i.severity === "warning").length,
  };
}
