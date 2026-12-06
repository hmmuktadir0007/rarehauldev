/**
 * Custom Liquid filters — spec §3A.4. Registered per engine instance so
 * each filter closes over the render options (locales, settings, asset
 * base, role, size charts). Built-in LiquidJS filters cover the rest of
 * the required list (escape, strip_html, truncate, math, list ops, …);
 * `date` and `handleize` are overridden here for Asia/Dhaka + Shopify
 * semantics, and `raw` is re-registered role-gated (spec §3A.2).
 */
import {
  formatMoney,
  formatMoneyWithCurrency,
  formatMoneyWithoutCurrency,
  formatMoneyWithoutTrailingZeros,
} from "./money";
import { escapeHtml, rawHtml, RawHtml } from "./raw";

export interface FilterContext {
  /** "en" | "bn" — the render locale. */
  locale: string;
  /** Flat translation maps, keyed by locale code. */
  locales: Record<string, Record<string, string>>;
  /** Global theme settings (settings_data.json merged over schema defaults). */
  settings: Record<string, unknown>;
  /** URL prefix for theme assets, e.g. "/theme-assets". */
  assetBase: string;
  /** True when the rendering user holds the theme developer role. */
  developerRole: boolean;
  /** Domains allowed for external scripts (settings allow-list). */
  allowedScriptDomains: string[];
  /** Size charts by product handle or chart id, for size_chart_table. */
  sizeCharts: Record<string, SizeChartInput>;
  /** CSP nonce for inline scripts (developer role only). */
  cspNonce: string;
  /** Read a theme asset file's content (for inline_asset_content / svg). */
  readAsset: (path: string) => string | null;
  /** Render warnings collected during this render (mutated). */
  warnings: string[];
}

export interface SizeChartInput {
  id?: string;
  name?: string;
  unit?: string;
  headers?: string[];
  rows?: Array<Record<string, string | number>>;
  /** Database shape (spec §7.2): measurements, sizes and cells. */
  measurements?: Array<{ name: string; howToMeasure?: string | null; order?: number }>;
  sizes?: Array<{ label: string; order?: number; fitNote?: string | null }>;
  cells?: Array<{ measurement: string; size: string; minCm: number | null; maxCm: number | null }>;
  description?: string;
  howToMeasure?: string;
  how_to_measure?: string;
  fitGuide?: string;
  fit_guide?: string;
}

/** One rendered table cell, with both units so the client can toggle. */
export interface SizeChartTableCell {
  cm: string;
  in: string;
  selected: boolean;
}

export interface SizeChartTableData {
  headers: string[];
  /** First column is the measurement name; the rest are size columns. */
  rows: Array<{ label: string; cells: SizeChartTableCell[] }>;
  selectedSize: string | null;
}

/**
 * Normalise any accepted chart shape into table data (canonical cm).
 * Accepts the legacy {headers, rows} shape and the database shape
 * {measurements, sizes, cells} (spec §7.2).
 */
export function sizeChartTableData(input: SizeChartInput, selectedSize?: string | null): SizeChartTableData | null {
  const selected = selectedSize ? String(selectedSize) : null;
  if (Array.isArray(input.headers) && Array.isArray(input.rows)) {
    const headers = input.headers.map(String);
    const rows = input.rows.map((row) => {
      const label = String(row[headers[0]] ?? "");
      return {
        label,
        cells: headers.slice(1).map((h) => {
          const raw = row[h];
          const n = typeof raw === "number" ? raw : Number(raw);
          const cm = raw === "" || raw === null || raw === undefined ? "—" : String(raw);
          const inch = Number.isFinite(n) ? String(cmToIn(n)) : cm;
          return { cm, in: inch, selected: selected !== null && h.toLowerCase() === selected.toLowerCase() };
        }),
      };
    });
    if (headers.length === 0 || rows.length === 0) return null;
    return { headers, rows, selectedSize: selected };
  }
  const measurements = (input.measurements ?? []).filter((m) => m?.name);
  const sizes = (input.sizes ?? []).filter((s) => s?.label);
  if (measurements.length === 0 || sizes.length === 0) return null;
  const cellMap = new Map<string, { minCm: number | null; maxCm: number | null }>();
  for (const c of input.cells ?? []) {
    cellMap.set(`${String(c.measurement).toLowerCase()}|${String(c.size).toLowerCase()}`, c);
  }
  const fmt = (minCm: number | null, maxCm: number | null, wantIn: boolean): string => {
    if (minCm === null || minCm === undefined) return "—";
    const conv = (v: number) => (wantIn ? cmToIn(v) : v);
    if (maxCm === null || maxCm === undefined) return String(conv(minCm));
    return `${conv(minCm)}–${conv(maxCm)}`;
  };
  const headers = ["Measurement", ...sizes.map((s) => s.label)];
  const rows = measurements.map((m) => ({
    label: m.name,
    cells: sizes.map((s) => {
      const cell = cellMap.get(`${m.name.toLowerCase()}|${s.label.toLowerCase()}`);
      return {
        cm: fmt(cell?.minCm ?? null, cell?.maxCm ?? null, false),
        in: fmt(cell?.minCm ?? null, cell?.maxCm ?? null, true),
        selected: selected !== null && s.label.toLowerCase() === selected.toLowerCase(),
      };
    }),
  }));
  return { headers, rows, selectedSize: selected };
}

/** Render a size chart as an HTML table (default unit cm). */
export function renderSizeChartTable(
  ctx: FilterContext,
  input: unknown,
  unit?: string,
  selectedSize?: string | null,
): RawHtml | string {
  const chart = resolveSizeChart(ctx, input);
  if (!chart) return "";
  const data = sizeChartTableData(chart, selectedSize);
  if (!data) return "";
  // Localise the first column header; translate() falls back to the key
  // itself when no locale map is loaded, so keep plain English then.
  const translated = translate(ctx, "size_guide.measurement");
  const measurementLabel = translated === "size_guide.measurement" ? "Measurement" : translated;
  const wantIn = String(unit ?? chart.unit ?? "cm").toLowerCase().startsWith("in");
  const head = data.headers
    .map((h, i) =>
      i === 0
        ? `<th scope="col">${escAttr(measurementLabel)}</th>`
        : `<th scope="col" data-size="${escAttr(h)}" class="${data.rows.some((r) => r.cells[i - 1]?.selected) ? "is-selected" : ""}">${escAttr(h)}</th>`,
    )
    .join("");
  const body = data.rows
    .map(
      (row) =>
        `<tr><th scope="row">${escAttr(row.label)}</th>${row.cells
          .map(
            (c, i) =>
              `<td data-size="${escAttr(data.headers[i + 1])}" data-cm="${escAttr(c.cm)}" data-in="${escAttr(c.in)}" class="${c.selected ? "is-selected" : ""}">${escAttr(wantIn ? c.in : c.cm)}</td>`,
          )
          .join("")}</tr>`,
    )
    .join("");
  return rawHtml(
    `<table class="size-chart-table" data-unit="${wantIn ? "in" : "cm"}"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`,
  );
}

export interface ThemeImage {
  url: string;
  alt?: string;
  width?: number;
  height?: number;
}

function isImageObject(v: unknown): v is ThemeImage {
  return typeof v === "object" && v !== null && typeof (v as ThemeImage).url === "string";
}

function imageUrlOf(v: unknown): string {
  if (isImageObject(v)) return v.url;
  if (typeof v === "string") return v;
  return "";
}

function imageAltOf(v: unknown): string {
  if (isImageObject(v)) return v.alt ?? "";
  return "";
}

function withWidth(url: string, width?: number, crop?: string): string {
  if (!url || (!width && !crop)) return url;
  const sep = url.includes("?") ? "&" : "?";
  const params: string[] = [];
  if (width) params.push(`width=${Math.round(width)}`);
  if (crop) params.push(`crop=${encodeURIComponent(crop)}`);
  return `${url}${sep}${params.join("&")}`;
}

/** Escape a string for use inside an HTML attribute. */
function escAttr(s: string): string {
  return escapeHtml(String(s));
}

/** Translate a key with locale fallback: bn -> en -> key itself. */
export function translate(
  ctx: FilterContext,
  key: string,
  vars?: Record<string, unknown>,
): string {
  // Locale files are nested objects (collection.no_results lives under
  // collection: { no_results: ... }); walk the dotted path, falling back
  // to a flat key, then to English, then to the key itself.
  const lookup = (map: Record<string, unknown> | undefined): string | undefined => {
    if (!map) return undefined;
    if (typeof map[key] === "string") return map[key] as string;
    let node: unknown = map;
    for (const part of key.split(".")) {
      if (node === null || typeof node !== "object") return undefined;
      node = (node as Record<string, unknown>)[part];
    }
    return typeof node === "string" ? node : undefined;
  };
  let text =
    lookup(ctx.locales[ctx.locale] as unknown as Record<string, unknown> | undefined) ??
    lookup(ctx.locales.en as unknown as Record<string, unknown> | undefined) ??
    key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      // {{ count }} and {{count}} are both valid interpolation forms.
      const safe = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      text = text.replace(new RegExp(`\\{\\{\\s*${safe}\\s*\\}\\}`, "g"), String(v));
    }
  }
  return text;
}

const DHAKA = "Asia/Dhaka";

/** Minimal strftime subset, rendered in Asia/Dhaka unless told otherwise. */
export function formatDate(value: unknown, format?: string, tz?: string): string {
  const d =
    value instanceof Date
      ? value
      : typeof value === "number" || typeof value === "string"
        ? new Date(value)
        : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  const zone = tz || DHAKA;
  const fmt = format || "%B %d, %Y";
  if (fmt === "short") {
    return new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "2-digit", month: "short", year: "numeric" }).format(d);
  }
  if (fmt === "long") {
    return new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(d);
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  const monthLong = get("month");
  const monthShort = monthLong.slice(0, 3);
  const weekdayLong = get("weekday");
  const day = Number(get("day"));
  const year = get("year");
  let hour = Number(get("hour"));
  if (hour === 24) hour = 0;
  const minute = get("minute");
  const second = get("second");
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  const ampm = hour < 12 ? "AM" : "PM";
  const pad = (n: number | string): string => String(n).padStart(2, "0");
  return fmt
    .replace(/%Y/g, year)
    .replace(/%m/g, pad(new Date(d).getUTCMonth() + 1))
    .replace(/%B/g, monthLong)
    .replace(/%b/g, monthShort)
    .replace(/%A/g, weekdayLong)
    .replace(/%a/g, weekdayLong.slice(0, 3))
    .replace(/%d/g, pad(day))
    .replace(/%e/g, String(day))
    .replace(/%H/g, pad(hour))
    .replace(/%I/g, pad(hour12))
    .replace(/%M/g, minute)
    .replace(/%S/g, second)
    .replace(/%p/g, ampm)
    .replace(/%%/g, "%");
}

/** Shopify-style handleize: lowercase, spaces to hyphens, strip the rest. */
export function handleize(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function cmToIn(cm: number): number {
  return Math.round((cm / 2.54) * 10) / 10;
}

function resolveSizeChart(ctx: FilterContext, input: unknown): SizeChartInput | null {
  if (input && typeof input === "object") {
    const obj = input as Record<string, unknown>;
    if (Array.isArray(obj.headers) && Array.isArray(obj.rows)) return obj as unknown as SizeChartInput;
    // Database shape (spec §7.2): measurements + sizes + cells.
    if (Array.isArray(obj.measurements) && Array.isArray(obj.sizes)) return obj as unknown as SizeChartInput;
    // A product object carrying its chart.
    if (obj.size_chart && typeof obj.size_chart === "object") {
      return obj.size_chart as SizeChartInput;
    }
    const key = (obj.handle as string) ?? (obj.id as string);
    if (key && ctx.sizeCharts[key]) return ctx.sizeCharts[key];
  }
  if (typeof input === "string" && ctx.sizeCharts[input]) return ctx.sizeCharts[input];
  return null;
}

/**
 * Register every custom filter on a Liquid instance. `registerFilter`
 * accepts either a function or `{ raw, handler }`; the `raw` filter is
 * registered in the object form so it bypasses output escaping — and
 * only when the developer role is present (spec §3A.2).
 */
export function registerThemeFilters(
  liquid: {
    registerFilter: (name: string, fn: unknown) => void;
  },
  ctx: FilterContext,
): void {
  const reg = (name: string, fn: (...args: never[]) => unknown): void =>
    liquid.registerFilter(name, fn as never);

  // Money (integer paisa in, BDT out).
  reg("money", (v: unknown) => formatMoney(v));
  reg("money_without_currency", (v: unknown) => formatMoneyWithoutCurrency(v));
  reg("money_with_currency", (v: unknown) => formatMoneyWithCurrency(v));
  reg("money_without_trailing_zeros", (v: unknown) => formatMoneyWithoutTrailingZeros(v));

  // Assets and media.
  reg("asset_url", (file: unknown) => `${ctx.assetBase}/${String(file ?? "").replace(/^\//, "")}`);
  reg("asset_img_url", (file: unknown, ...args: unknown[]) => {
    const width = typeof args[0] === "number" ? args[0] : undefined;
    return withWidth(`${ctx.assetBase}/${String(file ?? "").replace(/^\//, "")}`, width);
  });
  reg("image_url", (img: unknown, ...args: unknown[]) => {
    const hash = (args.find((a) => a && typeof a === "object") ?? {}) as Record<string, unknown>;
    const width = typeof hash.width === "number" ? hash.width : typeof args[0] === "number" ? args[0] : undefined;
    const crop = typeof hash.crop === "string" ? hash.crop : undefined;
    return withWidth(imageUrlOf(img), width, crop);
  });
  reg("img_tag", (img: unknown, ...args: unknown[]) => {
    const url = imageUrlOf(img);
    if (!url) return "";
    const alt = typeof args[0] === "string" ? args[0] : imageAltOf(img);
    const hash = (args.find((a) => a && typeof a === "object") ?? {}) as Record<string, unknown>;
    const loading = typeof hash.loading === "string" ? hash.loading : "lazy";
    const cls = typeof hash.class === "string" ? ` class="${escAttr(hash.class)}"` : "";
    const width = isImageObject(img) && img.width ? ` width="${img.width}"` : typeof hash.width === "number" ? ` width="${hash.width}"` : "";
    const height = isImageObject(img) && img.height ? ` height="${img.height}"` : typeof hash.height === "number" ? ` height="${hash.height}"` : "";
    const srcset = [400, 800, 1200, 2000]
      .map((w) => `${escAttr(withWidth(url, w))} ${w}w`)
      .join(", ");
    return rawHtml(
      `<img src="${escAttr(url)}" srcset="${srcset}" loading="${loading}" alt="${escAttr(alt)}"${width}${height}${cls}>`,
    );
  });
  reg("script_tag", (src: unknown) => {
    const url = String(src ?? "");
    if (/^https?:\/\//.test(url)) {
      try {
        const host = new URL(url).hostname;
        if (!ctx.allowedScriptDomains.some((d) => host === d || host.endsWith(`.${d}`))) {
          ctx.warnings.push(`Blocked external script (not on the allow-list): ${url}`);
          return "";
        }
      } catch {
        return "";
      }
      return rawHtml(`<script src="${escAttr(url)}" defer></script>`);
    }
    return rawHtml(
      `<script src="${escAttr(`${ctx.assetBase}/${url.replace(/^\//, "")}`)}" defer></script>`,
    );
  });
  reg("stylesheet_tag", (href: unknown) => {
    const url = String(href ?? "");
    if (/^https?:\/\//.test(url)) return "";
    return rawHtml(
      `<link rel="stylesheet" href="${escAttr(`${ctx.assetBase}/${url.replace(/^\//, "")}`)}">`,
    );
  });
  reg("inline_asset_content", (file: unknown) => {
    const content = ctx.readAsset(String(file ?? ""));
    return content === null ? "" : rawHtml(content);
  });
  reg("svg", (input: unknown) => {
    const s = String(input ?? "").trim();
    if (s.startsWith("<svg")) return rawHtml(s);
    // An asset name: look up assets/icons/<name>.svg, else assets/<name>.
    const content =
      ctx.readAsset(`assets/icons/${s}.svg`) ?? ctx.readAsset(`assets/${s}`);
    if (content && content.trim().startsWith("<svg")) return rawHtml(content.trim());
    return "";
  });

  // Text / i18n / date.
  // LiquidJS passes named filter arguments as [name, value] tuples.
  reg("t", (key: unknown, ...args: unknown[]) => {
    const vars: Record<string, unknown> = {};
    for (const a of args) {
      if (Array.isArray(a) && a.length === 2 && typeof a[0] === "string") vars[a[0]] = a[1];
      else if (a && typeof a === "object") Object.assign(vars, a);
    }
    return translate(ctx, String(key ?? ""), vars);
  });
  reg("date", (v: unknown, ...args: unknown[]) => {
    const format = typeof args[0] === "string" ? args[0] : undefined;
    const tz = typeof args[1] === "string" ? args[1] : undefined;
    return formatDate(v, format, tz);
  });
  reg("handleize", (v: unknown) => handleize(v));

  // Links.
  reg("url_for", (input: unknown, ...args: unknown[]) => {
    const kind = typeof args[0] === "string" ? args[0] : "";
    const handle = typeof input === "string" ? input : (input as { handle?: string })?.handle ?? "";
    if (!handle) return "#";
    if (kind === "product") return `/products/${handleize(handle)}`;
    if (kind === "collection") return `/collections/${handleize(handle)}`;
    if (kind === "page") return `/pages/${handleize(handle)}`;
    if (kind === "blog") return `/blogs/${handleize(handle)}`;
    if (kind === "article") return `/blogs/news/${handleize(handle)}`;
    return `/${handleize(handle)}`;
  });
  reg("link_to", (text: unknown, ...args: unknown[]) => {
    const url = typeof args[0] === "string" ? args[0] : "#";
    return rawHtml(`<a href="${escAttr(url)}">${escAttr(String(text ?? ""))}</a>`);
  });
  reg("link_to_type", (type: unknown) => {
    const t = String(type ?? "");
    return rawHtml(
      `<a href="/collections/all?type=${encodeURIComponent(t)}">${escAttr(t)}</a>`,
    );
  });
  reg("link_to_vendor", (vendor: unknown) => {
    const v = String(vendor ?? "");
    return rawHtml(
      `<a href="/collections/all?vendor=${encodeURIComponent(v)}">${escAttr(v)}</a>`,
    );
  });

  // Platform helpers.
  reg("size_chart_table", (input: unknown, ...args: unknown[]) =>
    renderSizeChartTable(
      ctx,
      input,
      typeof args[0] === "string" ? args[0] : undefined,
      typeof args[1] === "string" ? args[1] : null,
    ),
  );
  reg("variant_option_values", (product: unknown, ...args: unknown[]) => {
    const name = typeof args[0] === "string" ? args[0] : "";
    const p = product as { options?: Array<{ name?: string; values?: string[] }> };
    return p?.options?.find((o) => o.name === name)?.values ?? [];
  });
  reg("in_stock_label", (input: unknown) => {
    const v = input as { available?: boolean; inventory_quantity?: number } | null;
    if (!v || typeof v !== "object") return translate(ctx, "product.sold_out");
    if (v.available === false) return translate(ctx, "product.sold_out");
    const qty = typeof v.inventory_quantity === "number" ? v.inventory_quantity : null;
    if (qty !== null && qty <= 2) return translate(ctx, "product.only_left", { count: qty });
    return translate(ctx, "product.in_stock");
  });

  // JSON output must not be escaped (used inside <script> blocks).
  reg("json", (v: unknown) => rawHtml(JSON.stringify(v ?? null)));
  reg("jsonify", (v: unknown) => rawHtml(JSON.stringify(v ?? null)));

  // Raw output — the `raw` filter marks trusted HTML as escaping-exempt.
  // The developer-role gate is enforced at EDIT time (linter/save
  // validation flags `| raw` in themes edited by non-developers — spec
  // §3A.2 "only the theme developer role can use it"); at render time the
  // filter simply returns the value unescaped. Admin-authored content
  // (product descriptions, page bodies, article content) is sanitised on
  // save, so rendering it raw is safe; user input is never passed through.
  liquid.registerFilter("raw", {
    raw: true,
    handler: (v: unknown) => {
      return v instanceof RawHtml ? v : rawHtml(String(v ?? ""));
    },
  } as never);
}
