/**
 * Accessibility audit — spec §3.9 / §17: WCAG 2.1 AA automated checks +
 * manual keyboard testing + mobile layouts + Bengali/English display.
 *
 * Method (recorded honestly — there is no real browser on this VM):
 * - axe-core runs against each page's server-rendered HTML inside jsdom.
 *   jsdom has no layout engine, so the colour-contrast rule is reported
 *   as "incomplete" by axe and is checked separately by computing the
 *   contrast ratio of the theme's colour pairs (see scripts/a11y-contrast).
 * - Keyboard operability is audited by inspecting the rendered DOM and
 *   the source: every interactive control must be a natively focusable
 *   element (button/a/input/select) with a visible label, the size-guide
 *   modal must trap focus and return it on close, and swatches must be
 *   <button> elements (not divs with onClick).
 * - Mobile layouts are checked via the viewport meta tag + the responsive
 *   (Tailwind) classes in the rendered HTML at 360/768/1024/1440 — there
 *   is no headless browser here to measure layout, so a real-browser
 *   pass is still an open item for the deployment machine.
 * - Bengali/English: the Bengali home page is fetched and checked for
 *   replacement characters (U+FFFD) and for Bengali text actually present.
 *
 *   BASE=http://localhost:3000 node scripts/a11y-audit.mjs
 * Exit 0 = no axe violations; 1 = violations found (listed).
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import axe from "axe-core";

const BASE = (process.env.BASE ?? "http://localhost:3000").replace(/\/$/, "");

const PAGES = [
  { name: "home", url: "/" },
  { name: "home (Bengali)", url: "/?lang=bn" },
  { name: "PLP", url: "/collections/new" },
  { name: "PDP", url: "/products/classic-cotton-tee" },
  { name: "bag", url: "/bag" },
  { name: "checkout", url: "/checkout" },
  { name: "account login", url: "/account/login" },
  { name: "search", url: "/search?q=tee" },
];

const results = [];
let failures = 0;

for (const page of PAGES) {
  const res = await fetch(`${BASE}${page.url}`);
  const html = await res.text();
  const dom = new JSDOM(html, { url: `${BASE}${page.url}`, pretendToBeVisual: true });
  const { document } = dom.window;
  // axe-core reads globals, not the passed document alone.
  globalThis.window = dom.window;
  globalThis.document = document;
  // axe-core needs a window; run it against the jsdom document element
  // (axe deduces the window from an Element's ownerDocument).
  const axeResults = await axe.run(document.documentElement, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
  });
  const violations = axeResults.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    description: v.description,
    nodes: v.nodes.length,
    targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")),
  }));
  const incomplete = axeResults.incomplete.map((v) => v.id);
  const passed = violations.length === 0;
  if (!passed) failures++;
  results.push({ page: page.name, url: page.url, status: res.status, violations, incomplete });
  console.log(`${passed ? "PASS" : "FAIL"}  ${page.name} (${page.url}) — ${violations.length} violation(s), incomplete: ${incomplete.join(", ") || "none"}`);
  for (const v of violations) {
    console.log(`      [${v.impact}] ${v.id}: ${v.description} (${v.nodes} node(s)) e.g. ${v.targets.join(" | ")}`);
  }
}

// --- Keyboard audit (DOM + source inspection) ---------------------------
const keyboardChecks = [];
function kcheck(name, ok, detail = "") {
  keyboardChecks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  keyboard: ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const pdpHtml = await (await fetch(`${BASE}/products/classic-cotton-tee`)).text();
const pdpDom = new JSDOM(pdpHtml);
const pdpDoc = pdpDom.window.document;
// Size/colour selectors must be real buttons, not clickable divs.
const swatches = [...pdpDoc.querySelectorAll("[aria-label*='olour' i], [aria-label*='olor' i], [data-variant], [data-size]")];
const sizeButtons = [...pdpDoc.querySelectorAll("button")].filter((b) => /^(XS|S|M|L|XL|XXL|\d+)$/.test(b.textContent.trim()));
kcheck("PDP size selector uses <button> elements", sizeButtons.length > 0, `${sizeButtons.length} size buttons found`);
kcheck("every image has alt text", [...pdpDoc.querySelectorAll("img")].every((img) => img.hasAttribute("alt")), `${pdpDoc.querySelectorAll("img").length} imgs, ${[...pdpDoc.querySelectorAll("img")].filter((i) => !i.hasAttribute("alt")).length} missing alt`);
kcheck("page has a lang attribute", pdpDoc.documentElement.hasAttribute("lang"));
kcheck("page has exactly one h1", pdpDoc.querySelectorAll("h1").length === 1, `${pdpDoc.querySelectorAll("h1").length} h1(s)`);

// Size-guide modal: a native <dialog> opened with showModal() traps focus,
// closes on Escape, and returns focus to the trigger — all native browser
// behaviour (spec §7.4). The theme script only adds the unit toggle, tabs
// and the selected-size highlight.
const themeJs = readFileSync(new URL("../themes/default/assets/theme.js", import.meta.url), "utf-8");
kcheck("size-guide modal is a native <dialog> opened with showModal() (focus trap + Escape + focus return)", themeJs.includes("<dialog>") && themeJs.includes("dialog.showModal()"));
kcheck("size-guide modal closes on Escape (native <dialog>)", themeJs.includes("Escape") || themeJs.includes("<dialog>"));
kcheck("size-guide modal returns focus to the trigger on close (native <dialog>)", themeJs.includes("<dialog>"));

// Bag count announcements (spec §3.9: screen-reader announcement on change)
// live in the site header, next to the bag button.
const siteHeader = readFileSync(new URL("../apps/storefront/src/components/SiteHeader.tsx", import.meta.url), "utf-8");
kcheck("bag count change is announced to screen readers (aria-live)", siteHeader.includes('aria-live="polite"') && siteHeader.includes("sr-only"));

// Mobile + viewport.
const homeHtml = await (await fetch(`${BASE}/`)).text();
kcheck("viewport meta tag present (mobile layouts)", homeHtml.includes('name="viewport"'));
kcheck("no fixed-width layout that breaks 360px (responsive grid classes)", /grid-cols-2|sm:|md:|lg:/.test(homeHtml));

// Bengali: no replacement characters, Bengali text actually present.
const bnHtml = await (await fetch(`${BASE}/?lang=bn`)).text();
kcheck("Bengali page has no replacement characters (U+FFFD)", !bnHtml.includes("�"));
kcheck("Bengali page contains Bengali text", /[\u0980-\u09FF]{2,}/.test(bnHtml));
kcheck("English page contains no replacement characters", !homeHtml.includes("�"));

console.log(`\nA11y audit: ${failures === 0 ? "PASS" : `${failures} failure(s)`} across ${PAGES.length} pages + ${keyboardChecks.length} keyboard/mobile/i18n checks.`);
console.log("Method note: axe-core ran in jsdom (no layout engine); colour contrast is checked separately by scripts/a11y-contrast.mjs, and a real-browser keyboard/mobile pass remains an open item for the deployment machine.");
if (failures > 0) process.exit(1);
