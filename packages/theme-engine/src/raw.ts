/**
 * RawHtml — a string that the engine's output escaper passes through
 * unescaped. Used ONLY for platform-generated HTML (img_tag, link_to,
 * size_chart_table, svg, json) and for the role-gated `raw` filter.
 * Theme-author strings stay plain strings and are escaped by default.
 */
export class RawHtml extends String {
  constructor(value: string) {
    super(value);
  }
}

export function rawHtml(value: string): RawHtml {
  return new RawHtml(value);
}

export function isRawHtml(value: unknown): value is RawHtml {
  return value instanceof RawHtml;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&#34;")
    .replace(/'/g, "&#39;");
}
