/**
 * Global settings -> CSS custom properties — spec §3A.7. The platform
 * generates variables at render time (e.g. --color-primary,
 * --font-heading-family, --page-max-width, --button-radius); theme CSS
 * refers to these variables only. Colour schemes (up to 5) are checked
 * for WCAG AA contrast (4.5:1) and warn on failure.
 */

export interface ColourScheme {
  background: string;
  text: string;
  button: string;
  border: string;
}

/** Relative luminance of a hex colour (WCAG 2.1). */
export function luminance(hex: string): number {
  const m = hex.replace("#", "").match(/^([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return 0;
  let h = m[1];
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const channels = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** WCAG contrast ratio between two hex colours. */
export function contrastRatio(a: string, b: string): number {
  const l1 = luminance(a);
  const l2 = luminance(b);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Check a colour scheme for WCAG AA (4.5:1 text/background, 3:1 for
 * large text / button vs background). Returns warning strings.
 */
export function checkSchemeContrast(name: string, scheme: ColourScheme): string[] {
  const warnings: string[] = [];
  const textBg = contrastRatio(scheme.text, scheme.background);
  if (textBg < 4.5) {
    warnings.push(
      `Colour scheme "${name}": text/background contrast is ${textBg.toFixed(2)}:1, below WCAG AA 4.5:1`,
    );
  }
  const btnBg = contrastRatio(scheme.button, scheme.background);
  if (btnBg < 3) {
    warnings.push(
      `Colour scheme "${name}": button/background contrast is ${btnBg.toFixed(2)}:1, below 3:1`,
    );
  }
  return warnings;
}

/** Settings -> `:root { --var: value; }` CSS. */
export function settingsToCssVars(settings: Record<string, unknown>): string {
  const lines: string[] = [];
  const push = (name: string, value: unknown): void => {
    if (typeof value === "string" || typeof value === "number") {
      lines.push(`  --${name}: ${value};`);
    }
  };
  push("color-primary", settings.color_primary);
  push("color-background", settings.color_background);
  push("color-surface", settings.color_surface);
  push("color-text-muted", settings.color_text_muted);
  push("color-text-secondary", settings.color_text_secondary);
  push("color-border", settings.color_border);
  push("color-sale", settings.color_sale);
  push("color-success", settings.color_success);
  push("color-focus", settings.color_focus);
  push("color-warning", settings.color_warning);
  push("color-warning-bg", settings.color_warning_bg);
  if (typeof settings.font_heading === "string") {
    push("font-heading-family", `"${settings.font_heading}", system-ui, -apple-system, "Segoe UI", sans-serif`);
  }
  if (typeof settings.font_body === "string") {
    push("font-body-family", `"${settings.font_body}", system-ui, -apple-system, "Segoe UI", sans-serif`);
  }
  if (typeof settings.base_font_size === "number") push("base-font-size", `${settings.base_font_size}px`);
  if (typeof settings.page_max_width === "number") push("page-max-width", `${settings.page_max_width}px`);
  if (typeof settings.page_padding_desktop === "number") push("page-padding-desktop", `${settings.page_padding_desktop}px`);
  if (typeof settings.button_radius === "number") push("button-radius", `${settings.button_radius}px`);
  if (typeof settings.card_aspect_ratio === "string") push("card-aspect-ratio", settings.card_aspect_ratio);
  // Colour schemes become --scheme-<name>-* variables.
  for (const [key, value] of Object.entries(settings)) {
    if (key.startsWith("scheme_") && value && typeof value === "object") {
      const scheme = value as Partial<ColourScheme>;
      const name = key.slice("scheme_".length);
      push(`scheme-${name}-background`, scheme.background);
      push(`scheme-${name}-text`, scheme.text);
      push(`scheme-${name}-button`, scheme.button);
      push(`scheme-${name}-border`, scheme.border);
    }
  }
  return `:root {\n${lines.join("\n")}\n}`;
}
