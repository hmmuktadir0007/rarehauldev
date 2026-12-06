/**
 * Colour-contrast check — WCAG 2.1 AA (4.5:1 for normal text, 3:1 for
 * large text). axe-core in jsdom cannot measure contrast (no layout
 * engine), so this script computes the ratios directly from the live
 * theme's colour settings (themes/default/config/settings_data.json).
 * Exit 0 = every text/background pair passes AA; 1 = a pair fails.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const settings = JSON.parse(readFileSync(new URL("../themes/default/config/settings_data.json", import.meta.url), "utf-8"));

function luminance(hex) {
  const rgb = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function ratio(fg, bg) {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

const pairs = [
  { name: "primary text on white", fg: settings.color_primary, bg: settings.color_background, min: 4.5 },
  { name: "muted text on white", fg: settings.color_text_muted, bg: settings.color_background, min: 4.5 },
  { name: "secondary text on white", fg: settings.color_text_secondary, bg: settings.color_background, min: 4.5 },
  { name: "primary text on light-grey surface", fg: settings.color_primary, bg: settings.color_surface, min: 4.5 },
  { name: "muted text on light-grey surface", fg: settings.color_text_muted, bg: settings.color_surface, min: 4.5 },
  { name: "sale red on white", fg: settings.color_sale, bg: settings.color_background, min: 4.5 },
  { name: "success green on white", fg: settings.color_success, bg: settings.color_background, min: 4.5 },
  { name: "white text on primary (buttons)", fg: settings.color_background, bg: settings.color_primary, min: 4.5 },
  { name: "focus blue on white", fg: settings.color_focus, bg: settings.color_background, min: 3 },
  { name: "warning text on warning background", fg: "#7A5A00", bg: settings.color_warning_bg, min: 4.5 },
];

let failures = 0;
for (const p of pairs) {
  const r = ratio(p.fg, p.bg);
  const ok = r >= p.min;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${p.name}: ${p.fg} on ${p.bg} = ${r.toFixed(2)}:1 (needs ${p.min}:1)`);
}
console.log(failures === 0 ? "\nContrast: all pairs pass WCAG 2.1 AA." : `\nContrast: ${failures} pair(s) fail AA.`);
if (failures > 0) process.exit(1);
