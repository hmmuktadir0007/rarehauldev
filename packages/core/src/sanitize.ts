/**
 * Rich-text sanitiser — spec §6.1: product descriptions are rich text with
 * an allow-list of HTML. Everything else (scripts, iframes, event handlers,
 * javascript: links, style attributes) is stripped. Pure string parsing —
 * no dependency, no DOM — so it runs identically on the server and in tests.
 */

const ALLOWED_TAGS: Record<string, string[]> = {
  p: [],
  br: [],
  strong: [],
  b: [],
  em: [],
  i: [],
  u: [],
  s: [],
  ul: [],
  ol: [],
  li: [],
  h2: [],
  h3: [],
  h4: [],
  blockquote: [],
  a: ["href", "target", "rel"],
};

const VOID_TAGS = new Set(["br"]);

function escapeText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function isSafeHref(href: string): boolean {
  const v = href.trim().toLowerCase();
  return v.startsWith("http://") || v.startsWith("https://") || v.startsWith("mailto:") || v.startsWith("/");
}

/**
 * Sanitise rich-text HTML. Disallowed tags are dropped (their text content
 * is kept, except script/style/iframe whose content is dropped entirely).
 * Links open in a new tab only when the admin set target="_blank"; every
 * link gets rel="noopener" when it opens in a new tab.
 */
export function sanitizeRichText(html: string, maxLength = 10_000): string {
  if (!html) return "";
  const input = html.slice(0, maxLength * 2); // bound work before parsing
  let out = "";
  let i = 0;
  const openStack: string[] = [];
  const DROP_CONTENT = new Set(["script", "style", "iframe", "object", "embed", "form", "input", "button"]);
  let dropDepth = 0;

  while (i < input.length) {
    const lt = input.indexOf("<", i);
    if (lt === -1) {
      if (dropDepth === 0) out += escapeText(input.slice(i));
      break;
    }
    if (dropDepth === 0 && lt > i) out += escapeText(input.slice(i, lt));
    // A "<" that does not start a tag (next char is not a letter, "/", "!" or
    // "?") is literal text — e.g. "5 < 6" must survive as "5 &lt; 6".
    const afterLt = input[lt + 1] ?? "";
    if (!/[A-Za-z/!?]/.test(afterLt)) {
      if (dropDepth === 0) out += "&lt;";
      i = lt + 1;
      continue;
    }
    const gt = input.indexOf(">", lt);
    if (gt === -1) break; // unterminated tag — drop it
    const raw = input.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!raw) continue;
    // Comments, doctypes, processing instructions: drop.
    if (raw.startsWith("!") || raw.startsWith("?")) continue;

    const isClose = raw.startsWith("/");
    const body = isClose ? raw.slice(1).trim() : raw;
    const selfClosing = body.endsWith("/");
    const name = body.replace(/\/$/, "").split(/\s+/)[0].toLowerCase();

    if (DROP_CONTENT.has(name)) {
      if (isClose) {
        if (dropDepth > 0) dropDepth--;
      } else if (!selfClosing) {
        dropDepth++;
      }
      continue;
    }
    if (dropDepth > 0) continue;

    if (!ALLOWED_TAGS[name]) {
      // Disallowed tag: drop the tag, keep the text.
      continue;
    }

    if (isClose) {
      // Close the most recent matching open tag.
      const idx = openStack.lastIndexOf(name);
      if (idx !== -1) {
        for (let j = openStack.length - 1; j >= idx; j--) {
          out += `</${openStack[j]}>`;
        }
        openStack.length = idx;
      }
      continue;
    }

    // Open tag: keep only allow-listed attributes.
    let attrs = "";
    if (name === "a") {
      const hrefMatch = body.match(/href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const href = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? "") : "";
      if (href && isSafeHref(href)) attrs += ` href="${escapeAttr(href)}"`;
      const targetBlank = /\btarget\s*=\s*["']?_blank["']?/i.test(body);
      if (targetBlank) attrs += ` target="_blank" rel="noopener"`;
    }
    out += `<${name}${attrs}>`;
    if (!VOID_TAGS.has(name) && !selfClosing) openStack.push(name);
  }

  // Close anything left open.
  for (let j = openStack.length - 1; j >= 0; j--) out += `</${openStack[j]}>`;
  return out.slice(0, maxLength);
}
