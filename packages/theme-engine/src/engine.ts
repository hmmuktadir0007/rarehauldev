/**
 * Theme engine — spec §3A.2. Server-side Liquid rendering, sandboxed:
 * the engine only ever reads the in-memory theme file map (LiquidJS
 * `templates` option) — no filesystem, no network, no env vars, no DB
 * access from Liquid. Output is escaped by default (custom escape
 * function; RawHtml values pass through). Limits enforced: 512 KB per
 * file, 200 ms per section, 2 s per page (LiquidJS native renderLimit),
 * 1,000 iterations per for loop (CappedForTag), 10 render nesting levels
 * (depth counter on shared globals).
 */
import { Liquid } from "liquidjs";
import type { Template } from "liquidjs";
import { registerThemeFilters, type FilterContext } from "./filters";
import {
  CappedForTag,
  ContentForTag,
  CONTENT_FOR_KEY,
  DepthRenderTag,
  FormTag,
  JavascriptTag,
  LayoutTag,
  PaginateTag,
  SchemaTag,
  SECTIONS_KEY,
  SectionTag,
  StyleTag,
  StylesheetBlockTag,
  type SectionMap,
} from "./tags";
import { escapeHtml, isRawHtml, rawHtml } from "./raw";
import { RENDER_LIMITS } from "./limits";

export interface ThemeFileMap {
  [path: string]: string;
}

export interface EngineOptions {
  locale?: string;
  locales?: Record<string, Record<string, string>>;
  settings?: Record<string, unknown>;
  /** Global objects visible in every template, including isolated
   * snippets (shop, routes, settings, localization, linklists, template).
   * Page-specific objects (product, collection, cart, customer) go in the
   * render scope instead. */
  globals?: Record<string, unknown>;
  assetBase?: string;
  developerRole?: boolean;
  allowedScriptDomains?: string[];
  sizeCharts?: Record<string, import("./filters").SizeChartInput>;
  cspNonce?: string;
  pageTimeoutMs?: number;
  sectionTimeoutMs?: number;
}

export interface SectionError {
  sectionId: string;
  type: string;
  error: string;
}

export interface PageRenderResult {
  html: string;
  durationMs: number;
  sectionErrors: SectionError[];
  missingSections: string[];
  warnings: string[];
}

export interface ParsedTemplate {
  sections: Record<
    string,
    {
      type: string;
      settings?: Record<string, unknown>;
      blocks?: Record<string, { type: string; settings?: Record<string, unknown> }>;
      block_order?: string[];
      disabled?: boolean;
    }
  >;
  order: string[];
}

export class ThemeRenderError extends Error {
  code: string;
  file?: string;
  line?: number;
  column?: number;

  constructor(message: string, code = "render_error", file?: string) {
    super(message);
    this.code = code;
    this.file = file;
    const m = message.match(/line:(\d+), col:(\d+)/);
    if (m) {
      this.line = Number(m[1]);
      this.column = Number(m[2]);
    }
  }
}

/** Extract file/line/column from a LiquidJS error message. */
export function parseLiquidError(err: unknown, file?: string): ThemeRenderError {
  const message = err instanceof Error ? err.message : String(err);
  return new ThemeRenderError(message, "render_error", file);
}

export interface ThemeEngine {
  liquid: Liquid;
  files: ThemeFileMap;
  warnings: string[];
  renderSource: (source: string, scope: Record<string, unknown>, fileLabel?: string) => Promise<string>;
  renderSection: (
    type: string,
    sectionScope: Record<string, unknown>,
    scope: Record<string, unknown>,
  ) => Promise<string>;
  renderPage: (
    template: ParsedTemplate,
    scope: Record<string, unknown>,
    opts?: { layoutPath?: string; preview?: boolean },
  ) => Promise<PageRenderResult>;
  parse: (source: string) => Template[];
}

const SECTION_TIMEOUT_DEFAULT = RENDER_LIMITS.maxSectionMs;
const PAGE_TIMEOUT_DEFAULT = RENDER_LIMITS.maxPageMs;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} exceeded the ${ms} ms render limit`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Build a Liquid engine bound to one theme's files. A fresh engine is
 * created per render (or per theme version) so globals never leak
 * between requests or themes.
 */
export function createThemeEngine(files: ThemeFileMap, opts: EngineOptions = {}): ThemeEngine {
  const warnings: string[] = [];
  const locale = opts.locale ?? "en";
  const locales = opts.locales ?? { en: {} };
  const settings = opts.settings ?? {};
  const sectionTimeoutMs = opts.sectionTimeoutMs ?? SECTION_TIMEOUT_DEFAULT;
  const pageTimeoutMs = opts.pageTimeoutMs ?? PAGE_TIMEOUT_DEFAULT;

  const filterCtx: FilterContext = {
    locale,
    locales,
    settings,
    assetBase: opts.assetBase ?? "/theme-assets",
    developerRole: opts.developerRole ?? false,
    allowedScriptDomains: opts.allowedScriptDomains ?? [],
    sizeCharts: opts.sizeCharts ?? {},
    cspNonce: opts.cspNonce ?? "",
    readAsset: (path: string) => files[path] ?? files[`assets/${path}`] ?? null,
    warnings,
  };

  const liquid = new Liquid({
    templates: files,
    extname: ".liquid",
    root: [],
    strictFilters: true,
    strictVariables: false,
    outputEscape: (val: unknown) =>
      isRawHtml(val) ? String(val) : escapeHtml(String(val ?? "")),
    renderLimit: pageTimeoutMs,
    memoryLimit: 10 * 1024 * 1024,
    globals: opts.globals ?? {},
    timezoneOffset: 360, // Asia/Dhaka (UTC+6) default for the date filter.
  });

  registerThemeFilters(liquid as never, filterCtx);
  liquid.registerTag("for", CappedForTag as never);
  liquid.registerTag("render", DepthRenderTag as never);
  liquid.registerTag("section", SectionTag as never);
  liquid.registerTag("schema", SchemaTag as never);
  liquid.registerTag("style", StyleTag as never);
  liquid.registerTag("stylesheet", StylesheetBlockTag as never);
  liquid.registerTag("javascript", ((token: unknown, remain: unknown[], l: unknown, p: unknown) =>
    new JavascriptTag(token, remain, l as never, p as never, {
      developerRole: filterCtx.developerRole,
      nonce: filterCtx.cspNonce,
      onBlocked: (msg) => warnings.push(msg),
    })) as never);
  liquid.registerTag("form", FormTag as never);
  liquid.registerTag("paginate", PaginateTag as never);
  liquid.registerTag("content_for", ContentForTag as never);
  liquid.registerTag("layout", LayoutTag as never);

  function parse(source: string): Template[] {
    return liquid.parse(source);
  }

  async function renderSource(
    source: string,
    scope: Record<string, unknown>,
    fileLabel?: string,
  ): Promise<string> {
    if (Buffer.byteLength(source, "utf8") > RENDER_LIMITS.maxTemplateKb * 1024) {
      throw new ThemeRenderError(
        `Template exceeds the ${RENDER_LIMITS.maxTemplateKb} KB limit`,
        "file_too_large",
        fileLabel,
      );
    }
    try {
      const templates = liquid.parse(source);
      return await withTimeout(
        liquid.render(templates, scope),
        pageTimeoutMs,
        fileLabel ?? "template",
      );
    } catch (err) {
      throw parseLiquidError(err, fileLabel);
    }
  }

  async function renderSection(
    type: string,
    sectionScope: Record<string, unknown>,
    scope: Record<string, unknown>,
  ): Promise<string> {
    const path = `sections/${type}.liquid`;
    const source = files[path];
    if (source === undefined) {
      throw new ThemeRenderError(`Section type "${type}" not found (${path})`, "section_missing", path);
    }
    const { markup } = splitSchema(source);
    const fullScope = { ...scope, ...sectionScope };
    try {
      const templates = liquid.parse(markup);
      return await withTimeout(
        liquid.render(templates, fullScope),
        sectionTimeoutMs,
        `section ${type}`,
      );
    } catch (err) {
      throw parseLiquidError(err, path);
    }
  }

  async function renderPage(
    template: ParsedTemplate,
    scope: Record<string, unknown>,
    renderOpts: { layoutPath?: string; preview?: boolean } = {},
  ): Promise<PageRenderResult> {
    const started = Date.now();
    const sectionErrors: SectionError[] = [];
    const missingSections: string[] = [];
    const renderedSections: SectionMap = {};
    const pageWarnings = warnings;

    // 1. Render each template section in order, with its own timeout.
    const contentParts: string[] = [];
    for (const id of template.order) {
      const instance = template.sections[id];
      if (!instance) {
        missingSections.push(id);
        continue;
      }
      if (instance.disabled) continue; // kept in JSON so it can be restored
      const type = instance.type;
      const path = `sections/${type}.liquid`;
      if (files[path] === undefined) {
        missingSections.push(type);
        sectionErrors.push({ sectionId: id, type, error: `Section type "${type}" not found` });
        continue;
      }
      const sectionScope = buildSectionScope(id, type, instance, files[path]);
      try {
        const html = await renderSection(type, sectionScope, scope);
        renderedSections[id] = html;
        renderedSections[type] = html;
        contentParts.push(html);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sectionErrors.push({ sectionId: id, type, error: message });
        // Live storefront: hide the failed section. Preview: show the error.
        if (renderOpts.preview) {
          contentParts.push(
            `<div class="theme-section-error" data-section="${id}"><strong>Section “${type}” failed to render:</strong> ${escapeHtml(message)}</div>`,
          );
        }
      }
    }

    // 2. Layout sections (header/footer/announcement-bar) from settings.
    const layoutPath = renderOpts.layoutPath ?? "layout/theme.liquid";
    const layoutSource = files[layoutPath];
    if (layoutSource === undefined) {
      throw new ThemeRenderError(`Layout not found (${layoutPath})`, "layout_missing", layoutPath);
    }
    const layoutSections = findSectionTags(layoutSource);
    const settingsSections = ((settings as Record<string, unknown>).sections ?? {}) as Record<
      string,
      { settings?: Record<string, unknown> }
    >;
    for (const type of layoutSections) {
      if (renderedSections[type] !== undefined) continue;
      const path = `sections/${type}.liquid`;
      if (files[path] === undefined) {
        missingSections.push(type);
        sectionErrors.push({ sectionId: type, type, error: `Section type "${type}" not found` });
        continue;
      }
      const instanceSettings = settingsSections[type]?.settings ?? {};
      const sectionScope = buildSectionScope(type, type, { type, settings: instanceSettings }, files[path]);
      try {
        renderedSections[type] = await renderSection(type, sectionScope, scope);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sectionErrors.push({ sectionId: type, type, error: message });
        if (renderOpts.preview) {
          renderedSections[type] =
            `<div class="theme-section-error" data-section="${type}"><strong>Section “${type}” failed to render:</strong> ${escapeHtml(message)}</div>`;
        }
      }
    }

    // 3. Render the layout with the composed content. content_for blocks
    // captured while rendering the sections are available now.
    const globals = (liquid.options.globals ?? {}) as Record<symbol, unknown>;
    globals[SECTIONS_KEY] = renderedSections;
    const contentFor = (globals[CONTENT_FOR_KEY] as Record<string, string> | undefined) ?? {};
    const layoutScope: Record<string, unknown> = {
      ...scope,
      content_for_layout: rawHtml(contentParts.join("\n")),
      content_for_header: rawHtml(contentFor.header ?? ""),
    };
    const { markup: layoutMarkup } = splitSchema(layoutSource);
    let html: string;
    try {
      const templates = liquid.parse(layoutMarkup);
      html = await withTimeout(
        liquid.render(templates, layoutScope),
        pageTimeoutMs,
        "layout",
      );
    } catch (err) {
      throw parseLiquidError(err, layoutPath);
    }

    return {
      html,
      durationMs: Date.now() - started,
      sectionErrors,
      missingSections: [...new Set(missingSections)],
      warnings: pageWarnings,
    };
  }

  return { liquid, files, warnings, renderSource, renderSection, renderPage, parse };
}

/** Split a section file into its Liquid markup and {% schema %} JSON. */
export function splitSchema(source: string): {
  markup: string;
  schemaJson: string | null;
  schemaError?: string;
} {
  const match = source.match(/\{%\s*schema\s*%\}([\s\S]*?)\{%\s*endschema\s*%\}/);
  if (!match) return { markup: source, schemaJson: null };
  const markup = source.slice(0, match.index) + source.slice(match.index! + match[0].length);
  let schemaJson: string | null = null;
  let schemaError: string | undefined;
  try {
    JSON.parse(match[1]);
    schemaJson = match[1];
  } catch (err) {
    schemaError = err instanceof Error ? err.message : String(err);
  }
  return { markup, schemaJson, schemaError };
}

/** Find `{% section 'type' %}` references in a source string. */
export function findSectionTags(source: string): string[] {
  const out: string[] = [];
  const re = /\{%\s*section\s+['"]([^'"]+)['"]\s*%\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** Find `{% render 'name' %}` references in a source string. */
export function findRenderTags(source: string): string[] {
  const out: string[] = [];
  const re = /\{%\s*render\s+['"]([^'"]+)['"]\s*[,}]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

export function buildSectionScope(
  id: string,
  type: string,
  instance: ParsedTemplate["sections"][string],
  sectionSource: string,
): Record<string, unknown> {
  const { schemaJson } = splitSchema(sectionSource);
  let defaults: Record<string, unknown> = {};
  if (schemaJson) {
    try {
      const schema = JSON.parse(schemaJson) as {
        settings?: Array<{ id: string; default?: unknown }>;
      };
      for (const s of schema.settings ?? []) {
        if (s.default !== undefined) defaults[s.id] = s.default;
      }
    } catch {
      // Invalid schema is a lint error; render with instance settings only.
    }
  }
  const blocks: Array<Record<string, unknown>> = [];
  const blockOrder = instance.block_order ?? Object.keys(instance.blocks ?? {});
  for (const bid of blockOrder) {
    const b = instance.blocks?.[bid];
    if (!b) continue;
    blocks.push({
      id: bid,
      type: b.type,
      settings: { ...(b.settings ?? {}) },
      shopify_attributes: rawHtml(`data-block-id="${bid}"`),
    });
  }
  return {
    section: {
      id,
      type,
      settings: { ...defaults, ...(instance.settings ?? {}) },
      blocks,
    },
  };
}
