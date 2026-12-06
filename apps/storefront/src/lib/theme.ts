/**
 * Theme registry (spec §3A.3, Phase 3).
 *
 * The storefront is organised as theme sections/templates: every page
 * renders the ordered section list from themes/default/templates/*.json,
 * and every setting comes from config/settings_data.json (defaults from
 * settings_schema.json). In Phase 3 the sections are React components
 * mapped here; Phase 3A replaces the mapping with the Liquid renderer
 * and the visual editor — the JSON templates and settings files are
 * already in the shape the editor will consume, so nothing about the
 * theme data changes in 3A, only how sections are rendered.
 */
import { cookies } from "next/headers";
import settingsData from "../../../../themes/default/config/settings_data.json";
import schema from "../../../../themes/default/config/settings_schema.json";
import indexTemplate from "../../../../themes/default/templates/index.json";
import productTemplate from "../../../../themes/default/templates/product.json";
import collectionTemplate from "../../../../themes/default/templates/collection.json";
import cartTemplate from "../../../../themes/default/templates/cart.json";
import searchTemplate from "../../../../themes/default/templates/search.json";
import { LOCALE_COOKIE, normalizeLocale, type Locale } from "./i18n";

export type { Locale } from "./i18n";

export interface HeroSlide {
  image_handle: string;
  headline: string;
  subheadline: string;
  cta_label: string;
  cta_url: string;
  text_color: string;
}

export interface ThemeSettings {
  color_primary: string;
  color_background: string;
  color_surface: string;
  color_text_muted: string;
  color_text_secondary: string;
  color_border: string;
  color_sale: string;
  color_success: string;
  color_focus: string;
  color_warning: string;
  color_warning_bg: string;
  font_heading: string;
  font_body: string;
  base_font_size: number;
  page_max_width: number;
  page_padding_desktop: number;
  button_radius: number;
  button_uppercase: boolean;
  card_aspect_ratio: string;
  card_show_badges: boolean;
  card_hover_image: boolean;
  announcement_text: string;
  announcement_dismissible: boolean;
  hero_autoplay: boolean;
  hero_slides: HeroSlide[];
  delivery_text: string;
  returns_text: string;
  payment_text: string;
  delivery_inside_dhaka_paisa: number;
  delivery_outside_dhaka_paisa: number;
  free_delivery_over_paisa: number;
  reviews_enabled: boolean;
  max_quantity_per_item: number;
  social_facebook: string;
  social_instagram: string;
  footer_about: string;
  footer_copyright: string;
  editorial_banner_headline: string;
  editorial_banner_text: string;
  editorial_banner_cta_label: string;
  editorial_banner_cta_url: string;
  size_charts_default_unit: "cm" | "in";
  size_charts_default_how_to_measure: string;
  size_charts_show_fit_guide: boolean;
  contact_whatsapp: string;
  contact_email: string;
  contact_phone: string;
}

/** Schema defaults (for any setting missing from settings_data.json). */
const schemaDefaults: Record<string, unknown> = {};
for (const group of schema as Array<{ settings: Array<{ id: string; default?: unknown }> }>) {
  for (const s of group.settings) {
    if (s.default !== undefined) schemaDefaults[s.id] = s.default;
  }
}

/** Current theme settings: schema defaults overlaid with settings_data.json. */
export function getThemeSettings(): ThemeSettings {
  const merged = { ...schemaDefaults, ...(settingsData as Record<string, unknown>) };
  const slides = Array.isArray(merged.hero_slides) ? (merged.hero_slides as HeroSlide[]) : [];
  return { ...(merged as unknown as ThemeSettings), hero_slides: slides.slice(0, 5) };
}

/** CSS custom properties generated from the theme colours (spec §3.1). */
export function themeCssVars(): Record<string, string> {
  const s = getThemeSettings();
  return {
    "--color-primary": s.color_primary,
    "--color-background": s.color_background,
    "--color-surface": s.color_surface,
    "--color-text-muted": s.color_text_muted,
    "--color-text-secondary": s.color_text_secondary,
    "--color-border": s.color_border,
    "--color-sale": s.color_sale,
    "--color-success": s.color_success,
    "--color-focus": s.color_focus,
    "--color-warning": s.color_warning,
    "--color-warning-bg": s.color_warning_bg,
    "--font-body": `"${s.font_body}", system-ui, -apple-system, "Segoe UI", sans-serif`,
    "--font-heading": `"${s.font_heading}", system-ui, -apple-system, "Segoe UI", sans-serif`,
    "--page-max-width": `${s.page_max_width}px`,
    "--button-radius": `${s.button_radius}px`,
  };
}

export interface TemplateSection {
  id: string;
  type: string;
}

const TEMPLATES: Record<string, { sections: Record<string, { type: string }>; order: string[] }> = {
  index: indexTemplate as never,
  product: productTemplate as never,
  collection: collectionTemplate as never,
  cart: cartTemplate as never,
  search: searchTemplate as never,
};

/** Ordered section list for a template, from themes/default/templates/*.json. */
export function getTemplateSections(template: keyof typeof TEMPLATES): TemplateSection[] {
  const t = TEMPLATES[template];
  if (!t) return [];
  return t.order.map((id) => ({ id, type: t.sections[id]?.type ?? id }));
}

/** Locale for the current request (server components). */
export async function getLocale(): Promise<Locale> {
  const store = await cookies();
  return normalizeLocale(store.get(LOCALE_COOKIE)?.value);
}
