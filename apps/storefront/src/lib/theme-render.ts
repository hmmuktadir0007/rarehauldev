/**
 * Storefront Liquid wiring (spec §3A.2 / §3A.11 / §3A.13).
 *
 * Hybrid rendering: the theme-driven pages (home, collection, product)
 * render their template sections through the Liquid engine using the
 * LIVE theme's files from Postgres; the React storefront is the automatic
 * fallback ("last working version") on any render failure. The React
 * shell (header/footer from the root layout) stays in place — the Liquid
 * layout/theme.liquid header/footer sections are not rendered by the
 * storefront yet; template sections only. Checkout and account-security
 * flows stay platform code (§3A.13).
 *
 * A `?preview_theme=<token>` URL renders the draft theme behind that
 * (7-day) preview token instead of the live theme.
 *
 * Every Liquid render is logged to ThemeRenderLog; a failed live render
 * runs the auto-rollback check (§3A.11).
 */
import { prisma } from "@ecommerce/db";
import { getLiveTheme, resolvePreviewToken, logRender, checkAutoRollback } from "@ecommerce/db/themes";
import {
  createThemeEngine,
  buildSectionScope,
  splitSchema,
  loadTemplate,
  sectionTypesInFiles,
  buildShopScope,
  buildRoutesScope,
  buildCartScope,
  buildProductScope,
  buildCollectionScope,
  settingsToCssVars,
  type ThemeFileMap,
  type ThemeTemplate,
} from "@ecommerce/theme-engine";
import { readThemeDir, defaultThemeDir } from "@/lib/theme-files";
import { getProduct } from "@/lib/catalog-server";
import type { SeedProduct, SeedSizeChart } from "@/lib/catalog";
import { getLocale } from "@/lib/theme";

export interface ThemeRenderContext {
  files: ThemeFileMap;
  themeId: string | null;
  themeName: string;
  preview: boolean;
}

let liveCache: { at: number; theme: { id: string; name: string; files: ThemeFileMap; updatedAt: Date } | null } | null = null;
const LIVE_CACHE_MS = 30 * 1000;

async function liveThemeFiles(): Promise<{ id: string; name: string; files: ThemeFileMap; updatedAt: Date } | null> {
  if (liveCache && Date.now() - liveCache.at < LIVE_CACHE_MS) return liveCache.theme;
  const live = await getLiveTheme().catch(() => null);
  liveCache = { at: Date.now(), theme: live };
  return live;
}

export function invalidateLiveThemeCache() {
  liveCache = null;
}

/** Files for this request: preview token > live theme > repo default theme. */
export async function themeFilesForRequest(previewToken?: string | null): Promise<ThemeRenderContext> {
  if (previewToken) {
    const draft = await resolvePreviewToken(previewToken).catch(() => null);
    if (draft) {
      return { files: draft.files as ThemeFileMap, themeId: draft.id, themeName: draft.name, preview: true };
    }
  }
  const live = await liveThemeFiles();
  if (live) return { files: live.files, themeId: live.id, themeName: live.name, preview: false };
  const files = await readThemeDir(defaultThemeDir()).catch(() => ({} as ThemeFileMap));
  return { files, themeId: null, themeName: "Default (repo)", preview: false };
}

/** Global settings from a file map: schema defaults overlaid with settings_data.json. */
export function settingsFromFiles(files: ThemeFileMap): Record<string, unknown> {
  try {
    const data = JSON.parse(files["config/settings_data.json"] ?? "{}") as Record<string, unknown>;
    const schema = JSON.parse(files["config/settings_schema.json"] ?? "[]") as Array<{
      settings: Array<{ id: string; default?: unknown }>;
    }>;
    const out: Record<string, unknown> = { ...data };
    for (const group of schema) {
      for (const s of group.settings ?? []) {
        if (out[s.id] === undefined && s.default !== undefined) out[s.id] = s.default;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function localesFromFiles(files: ThemeFileMap): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [path, content] of Object.entries(files)) {
    const m = path.match(/^locales\/([a-z]{2})(?:\.default)?\.json$/);
    if (!m) continue;
    try {
      out[m[1]] = JSON.parse(content) as Record<string, string>;
    } catch {
      // Invalid locale JSON is a lint error; ignore here.
    }
  }
  return out;
}

/** CSS custom properties for the live theme (used by the root layout). */
export async function liveThemeCssVars(): Promise<string> {
  const { files } = await themeFilesForRequest();
  return settingsToCssVars(settingsFromFiles(files));
}

/** The same variables as a React style record (`--color-primary` → value). */
export async function liveThemeCssVarsRecord(): Promise<Record<string, string>> {
  const text = await liveThemeCssVars();
  const out: Record<string, string> = {};
  for (const part of text.split(";")) {
    const idx = part.indexOf(":");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key.startsWith("--") && value) out[key] = value;
  }
  return out;
}

/** Resolve hero slide image_handles to real product images (§3A.4 gap note). */
export async function resolveSlideImages(
  settings: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const slides = settings.hero_slides as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(slides)) return settings;
  const resolved = await Promise.all(
    slides.slice(0, 5).map(async (s) => {
      if (!s || typeof s !== "object" || !s.image_handle) return s;
      const product = await getProduct(String(s.image_handle)).catch(() => null);
      const image = product?.images?.[0];
      return {
        ...s,
        image: image ? { url: image.url, alt: image.altText } : null,
      };
    }),
  );
  return { ...settings, hero_slides: resolved };
}

/** Map a storefront SeedProduct to the theme-engine product scope input. */
export function seedToProductInput(p: SeedProduct, sizeChart?: SeedSizeChart | null) {
  return {
    id: p.id,
    handle: p.handle,
    title: p.title,
    description: p.description,
    productType: p.productType,
    vendor: p.vendor,
    tags: p.tags,
    optionNames: p.optionNames,
    // The chart in Liquid-friendly snake_case keys; the size_chart_table
    // filter accepts this database shape (spec §7.2).
    sizeChart: sizeChart
      ? {
          id: sizeChart.id,
          name: sizeChart.name,
          description: sizeChart.description,
          how_to_measure: sizeChart.howToMeasure,
          howToMeasure: sizeChart.howToMeasure,
          how_to_measure_image: sizeChart.howToMeasureImage ?? null,
          fit_guide: sizeChart.fitGuide ?? null,
          fitGuide: sizeChart.fitGuide ?? null,
          measurements: sizeChart.measurements,
          sizes: sizeChart.sizes,
          cells: sizeChart.cells,
        }
      : null,
    variants: p.variants.map((v) => {
      const colour = v.optionValues[p.optionNames.findIndex((n) => /colour|color/i.test(n))] ?? v.optionValues.Colour ?? "";
      const image = p.images.find((im) => im.colours?.includes(colour)) ?? p.images[0];
      return {
        id: v.id,
        sku: v.sku,
        pricePaisa: v.pricePaisa,
        compareAtPaisa: v.compareAtPaisa,
        onHand: v.stock,
        reserved: 0,
        optionValues: v.optionValues,
        imageUrl: image?.url,
        imageAlt: image?.altText,
      };
    }),
    images: p.images.map((im) => ({ url: im.url, altText: im.altText })),
    createdAt: p.publishedAt,
  };
}

export function seedToCollectionInput(handle: string, title: string, products: SeedProduct[]) {
  return {
    handle,
    title,
    products: products.map((p) => buildProductScope(seedToProductInput(p))),
  };
}

/** Base Liquid scope shared by every theme-driven page. */
export async function baseScope(previewToken?: string | null): Promise<{ scope: Record<string, unknown>; ctx: ThemeRenderContext }> {
  const ctx = await themeFilesForRequest(previewToken);
  const locale = await getLocale();
  const settings = await resolveSlideImages(settingsFromFiles(ctx.files));
  const scope: Record<string, unknown> = {
    shop: buildShopScope({ name: "Rarehaul", currency: "BDT" }),
    settings,
    routes: buildRoutesScope(),
    localization: { language: { iso_code: locale }, country: { iso_code: "BD" } },
    linklists: { "main-menu": { links: [{ title: "Home", url: "/" }, { title: "Shop", url: "/collections/all" }] } },
    cart: buildCartScope([]),
    request: { page: 1, path: "/" },
    customer: null,
    page_title: "Rarehaul",
    page_description: "",
    canonical_url: "https://rarehaul.store/",
  };
  return { scope, ctx };
}

/**
 * Resolve collection/product handles stored in section settings to the
 * real objects. Template JSON stores handles ("new"); the Liquid
 * sections expect objects (collection.url, collection.products, ...).
 * The page supplies scope.collectionsByHandle / scope.productsByHandle.
 */
function resolveSectionHandles(
  instance: ThemeTemplate["sections"][string],
  sectionSource: string,
  scope: Record<string, unknown>,
): ThemeTemplate["sections"][string] {
  const { schemaJson } = splitSchema(sectionSource);
  if (!schemaJson) return instance;
  let schema: { settings?: Array<{ id: string; type: string }> };
  try {
    schema = JSON.parse(schemaJson) as typeof schema;
  } catch {
    return instance;
  }
  const collections = (scope.collectionsByHandle ?? {}) as Record<string, unknown>;
  const products = (scope.productsByHandle ?? {}) as Record<string, unknown>;
  const settings: Record<string, unknown> = { ...(instance.settings ?? {}) };
  let changed = false;
  for (const s of schema.settings ?? []) {
    const value = settings[s.id];
    if (value === undefined || value === null) continue;
    if (s.type === "collection" && typeof value === "string" && collections[value]) {
      settings[s.id] = collections[value];
      changed = true;
    } else if (s.type === "collection_list" && Array.isArray(value)) {
      const resolved = value.map((h) => (typeof h === "string" ? collections[h] ?? null : h)).filter(Boolean);
      settings[s.id] = resolved;
      changed = true;
    } else if (s.type === "product" && typeof value === "string" && products[value]) {
      settings[s.id] = products[value];
      changed = true;
    } else if (s.type === "product_list" && Array.isArray(value)) {
      const resolved = value.map((h) => (typeof h === "string" ? products[h] ?? null : h)).filter(Boolean);
      settings[s.id] = resolved;
      changed = true;
    }
  }
  return changed ? { ...instance, settings } : instance;
}

/**
 * Render a template's sections (body only — the React shell provides
 * header/footer) through Liquid. Returns null on any failure so the
 * caller falls back to the React sections.
 */
export async function renderTemplateSections(
  templateName: string,
  scope: Record<string, unknown>,
  ctx: ThemeRenderContext,
): Promise<{ html: string; durationMs: number } | null> {
  const started = Date.now();
  const templateJson = ctx.files[`templates/${templateName}.json`];
  if (!templateJson) return null;
  try {
    const types = sectionTypesInFiles(ctx.files);
    const loaded = loadTemplate(templateJson, types);
    if (!loaded.ok) throw new Error(loaded.errors.join("; "));
    const template = loaded.template as ThemeTemplate;
    const engine = createThemeEngine(ctx.files, {
      locales: localesFromFiles(ctx.files),
      globals: { settings: (scope.settings ?? {}) as Record<string, unknown> },
    });
    const parts: string[] = [];
    for (const id of template.order) {
      const instance = template.sections[id];
      if (!instance || instance.disabled) continue;
      const sectionSource = ctx.files[`sections/${instance.type}.liquid`];
      if (!sectionSource) throw new Error(`Section type "${instance.type}" not found`);
      const resolved = resolveSectionHandles(instance, sectionSource, scope);
      const sectionScope = buildSectionScope(id, instance.type, resolved, sectionSource);
      parts.push(await engine.renderSection(instance.type, sectionScope, { ...scope, template: templateName }));
    }
    const html = parts.join("\n");
    const durationMs = Date.now() - started;
    logRender(ctx.themeId, templateName, true, null, durationMs).catch(() => undefined);
    // Prepend the theme's CSS variables so the rendered sections (and a
    // draft preview, whose shell still uses the live theme's variables)
    // always use this theme's colours.
    const vars = settingsToCssVars(settingsFromFiles(ctx.files));
    return { html: `<style>:root {\n${vars}\n}</style>\n${html}`, durationMs };
  } catch (err) {
    const durationMs = Date.now() - started;
    const message = err instanceof Error ? err.message : String(err);
    logRender(ctx.themeId, templateName, false, message, durationMs).catch(() => undefined);
    if (ctx.themeId && !ctx.preview) {
      // Failed live render: run the auto-rollback check (§3A.11).
      checkAutoRollback(ctx.themeId, { id: "system", name: "auto-rollback" }).catch(() => undefined);
    }
    return null;
  }
}
