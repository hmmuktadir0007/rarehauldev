/**
 * Design tokens — spec §3.1. All colours live in this one theme file;
 * no hard-coded colour values elsewhere. The theme engine generates
 * CSS custom properties from these (see themes/default/config/settings_data.json).
 */
export const tokens = {
  colors: {
    white: "#FFFFFF",
    nearBlack: "#111111",
    lightGrey: "#F5F5F5",
    midGrey: "#6E6E6E",
    border: "#E5E5E5",
    saleRed: "#D30005",
    successGreen: "#007D48",
    focusBlue: "#1151FF",
  },
  typography: {
    fontFamily: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif",
    bodyMinPx: 16,
    headingWeight: 800,
    headingTransform: "uppercase",
  },
  radius: { pill: "999px", card: "0px" },
  spacing: { basePx: 4, pageMaxWidthPx: 1600, paddingMobilePx: 16, paddingTabletPx: 24, paddingDesktopPx: 48 },
  motion: { fastMs: 150, slowMs: 250 },
} as const;

export type Tokens = typeof tokens;

/** CSS custom properties generated from the tokens (spec §3A.7). */
export function tokensToCssVars(t: Tokens = tokens): string {
  return [
    `--color-primary: ${t.colors.nearBlack};`,
    `--color-background: ${t.colors.white};`,
    `--color-surface: ${t.colors.lightGrey};`,
    `--color-text-muted: ${t.colors.midGrey};`,
    `--color-border: ${t.colors.border};`,
    `--color-sale: ${t.colors.saleRed};`,
    `--color-success: ${t.colors.successGreen};`,
    `--color-focus: ${t.colors.focusBlue};`,
    `--font-body: ${t.typography.fontFamily};`,
    `--page-max-width: ${t.spacing.pageMaxWidthPx}px;`,
    `--button-radius: ${t.radius.pill};`,
    `--card-radius: ${t.radius.card};`,
  ].join("\n");
}
