/**
 * Theme engine — spec §3A. Server-side Liquid rendering (LiquidJS),
 * sandboxed to the in-memory theme file map, with the §3A.4 filter/tag
 * subset, §3A.5 schema validation, §3A.6 template loading, §3A.7 CSS
 * variables + contrast checks, §3A.10 linter, §3A.11 ZIP import/export
 * and version diffs.
 */
import { RENDER_LIMITS } from "./limits";
import { createThemeEngine } from "./engine";

export { RENDER_LIMITS } from "./limits";
export {
  createThemeEngine,
  splitSchema,
  findSectionTags,
  findRenderTags,
  parseLiquidError,
  buildSectionScope,
  ThemeRenderError,
} from "./engine";
export type {
  ThemeEngine,
  ThemeFileMap,
  EngineOptions,
  PageRenderResult,
  ParsedTemplate,
  SectionError,
} from "./engine";
export { registerThemeFilters, translate, formatDate, handleize, renderSizeChartTable, sizeChartTableData } from "./filters";
export type { FilterContext, SizeChartInput, SizeChartTableData, SizeChartTableCell, ThemeImage } from "./filters";
export { formatMoney, formatMoneyWithoutCurrency, formatMoneyWithCurrency, formatMoneyWithoutTrailingZeros } from "./money";
export { RawHtml, rawHtml, isRawHtml, escapeHtml } from "./raw";
export {
  validateSectionSchema,
  validateSettingsSchema,
  validateSettingsValues,
  sectionNeedsPresets,
  SETTING_TYPES,
} from "./schema";
export type { SectionSchema, SettingType } from "./schema";
export {
  loadTemplate,
  sectionTypesInFiles,
  snippetNamesInFiles,
  addSectionInstance,
  duplicateSectionInstance,
} from "./templates";
export type { ThemeTemplate } from "./templates";
export { settingsToCssVars, luminance, contrastRatio, checkSchemeContrast } from "./cssvars";
export type { ColourScheme } from "./cssvars";
export { lintTheme, lintLiquidSource, lintCssSource, lintSummary } from "./lint";
export type { LintIssue, LintOptions } from "./lint";
export { validateThemeZip, exportThemeZip, MAX_ZIP_BYTES, MAX_FILE_BYTES } from "./zip";
export type { ZipValidationResult } from "./zip";
export {
  buildProductScope,
  buildCollectionScope,
  buildShopScope,
  buildRoutesScope,
  buildCartScope,
  buildCustomerScope,
  buildGiftCardScope,
} from "./scope";
export type { ScopeProduct, ScopeVariant, ScopeImage, ProductInput, CollectionInput } from "./scope";
export { diffFiles, summarizeChanges } from "./diff";
export type { FileDiff } from "./diff";

/** Required files every theme must contain (spec §3A.3 / §3A.12). */
export const REQUIRED_THEME_FILES = [
  "config/settings_schema.json",
  "config/settings_data.json",
  "layout/theme.liquid",
  "layout/password.liquid",
  "templates/index.json",
  "templates/collection.json",
  "templates/product.json",
  "templates/cart.json",
  "templates/search.json",
  "templates/page.json",
  "templates/404.json",
  "locales/en.default.json",
  "locales/bn.json",
] as const;

/** Returns the list of missing required files; empty means publishable on structure. */
export function findMissingThemeFiles(existingFiles: Iterable<string>): string[] {
  const have = new Set(existingFiles);
  return REQUIRED_THEME_FILES.filter((f) => !have.has(f));
}

/**
 * Sandboxed one-shot Liquid render (kept from the Phase 1 skeleton).
 * Prefer createThemeEngine for full theme renders.
 */
export async function renderLiquid(template: string, scope: Record<string, unknown>): Promise<string> {
  if (Buffer.byteLength(template, "utf8") > RENDER_LIMITS.maxTemplateKb * 1024) {
    throw new Error(`Template exceeds the ${RENDER_LIMITS.maxTemplateKb} KB limit`);
  }
  const engine = createThemeEngine({});
  return engine.renderSource(template, scope);
}
