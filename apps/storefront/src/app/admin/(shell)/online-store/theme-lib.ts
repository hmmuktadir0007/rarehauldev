/**
 * Shared types + helpers for the Phase 3A theme admin UI.
 * All data comes from the /api/admin/themes/* routes (same-origin fetch,
 * cookies sent automatically). Times are stored UTC and displayed Asia/Dhaka.
 */

export type ThemeStatus = "DRAFT" | "LIVE" | "ARCHIVED";
export type ThemeFiles = Record<string, string>;

export interface ThemeSummary {
  id: string;
  name: string;
  status: ThemeStatus;
  updatedAt: string;
  updatedBy: string;
  createdAt: string;
  versionCount: number;
  fileCount: number;
}

export interface ThemeVersion {
  id: string;
  version: number;
  summary: string;
  createdBy: string;
  createdAt: string;
}

export interface ThemeDetail {
  id: string;
  name: string;
  status: ThemeStatus;
  files: ThemeFiles;
  updatedAt: string;
  updatedBy: string;
  createdAt: string;
  versions: ThemeVersion[];
}

export interface TestRender {
  template: string;
  ok: boolean;
  error?: string;
  durationMs: number;
}

export interface CheckResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  testRenders: TestRender[];
}

export interface FileDiff {
  path: string;
  status: "added" | "removed" | "changed";
  added: string[];
  removed: string[];
}

export interface NotificationTemplate {
  key: string;
  channel: string;
  subject: string | null;
  bodyLiquid: string;
  locale: string;
  updatedAt: string;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function errorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    if (typeof b.error === "string" && b.error) return b.error;
    if (Array.isArray(b.errors) && b.errors.length > 0) {
      return b.errors.map((e) => String(e)).join(" ");
    }
  }
  return fallback;
}

/** Same-origin API call with the admin session cookie. Throws ApiError on failure. */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) throw new ApiError(errorMessage(body, `Request failed (${res.status})`), res.status);
  return body as T;
}

/** Format an ISO timestamp in Asia/Dhaka, e.g. "6 Dec 2026, 16:53". */
export function formatDhaka(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

/** "Who changed it" — updatedBy is a staff user id; show it as-is. */
export function whoLabel(id: string | null | undefined): string {
  return id && id.trim() ? id : "Unknown";
}

// ---------------------------------------------------------------------------
// Theme file model
// ---------------------------------------------------------------------------

export interface TemplateSection {
  type: string;
  settings?: Record<string, unknown>;
  disabled?: boolean;
  blocks?: Record<string, unknown>;
  block_order?: string[];
}

export interface TemplateJson {
  sections: Record<string, TemplateSection>;
  order: string[];
}

export function parseTemplateJson(content: string): { ok: true; template: TemplateJson } | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(content) as Partial<TemplateJson>;
    if (!parsed || typeof parsed !== "object" || !parsed.sections || !Array.isArray(parsed.order)) {
      return { ok: false, error: "Template must be JSON with a \"sections\" object and an \"order\" array." };
    }
    return { ok: true, template: parsed as TemplateJson };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" };
  }
}

export interface TemplateDef {
  id: string;
  file: string;
  label: string;
  /** Storefront path that renders this template with a preview token, or null when none exists. */
  previewPath: string | null;
}

export const TEMPLATES: TemplateDef[] = [
  { id: "index", file: "templates/index.json", label: "Home", previewPath: "/" },
  { id: "collection", file: "templates/collection.json", label: "Collection", previewPath: "/collections/new" },
  { id: "product", file: "templates/product.json", label: "Product", previewPath: null },
  { id: "cart", file: "templates/cart.json", label: "Cart", previewPath: null },
  { id: "search", file: "templates/search.json", label: "Search", previewPath: null },
  { id: "page", file: "templates/page.json", label: "Page", previewPath: null },
  { id: "404", file: "templates/404.json", label: "404", previewPath: null },
];

// ---------------------------------------------------------------------------
// Section schemas ({% schema %} blocks in sections/*.liquid)
// ---------------------------------------------------------------------------

export interface SchemaSetting {
  type: string;
  id?: string;
  label?: string;
  default?: unknown;
  content?: string;
  options?: Array<{ value: string; label: string }>;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  info?: string;
}

export interface SectionSchema {
  /** Section type = file name without .liquid. */
  type: string;
  name: string;
  category: string;
  settings: SchemaSetting[];
  presets: Array<{ name: string }>;
  /** Templates this section is restricted to (enabled_on.templates), or null = any template. */
  enabledOn: string[] | null;
}

export function parseSectionSchema(type: string, content: string): SectionSchema | null {
  const match = content.match(/\{%\s*schema\s*%\}([\s\S]*?)\{%\s*endschema\s*%\}/);
  if (!match) return null;
  try {
    const raw = JSON.parse(match[1]) as Record<string, unknown>;
    const settings = (Array.isArray(raw.settings) ? raw.settings : []) as SchemaSetting[];
    const presets = (Array.isArray(raw.presets) ? raw.presets : []) as Array<{ name: string }>;
    const enabledOnRaw = raw.enabled_on as { templates?: unknown } | undefined;
    const enabledOn =
      enabledOnRaw && Array.isArray(enabledOnRaw.templates)
        ? (enabledOnRaw.templates as string[])
        : null;
    const category =
      typeof raw.category === "string" && raw.category.trim()
        ? raw.category.trim()
        : enabledOn
          ? `Only on: ${enabledOn.join(", ")}`
          : "General";
    return {
      type,
      name: typeof raw.name === "string" && raw.name ? raw.name : type,
      category,
      settings,
      presets,
      enabledOn,
    };
  } catch {
    return null;
  }
}

/** Section types parsed from every sections/*.liquid file in the theme. */
export function parseAllSectionSchemas(files: ThemeFiles): Record<string, SectionSchema> {
  const out: Record<string, SectionSchema> = {};
  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith("sections/") || !path.endsWith(".liquid")) continue;
    const type = path.slice("sections/".length, -".liquid".length);
    const schema = parseSectionSchema(type, content);
    if (schema) out[type] = schema;
  }
  return out;
}

/** Default settings for a freshly added section, from its schema defaults. */
export function schemaDefaults(schema: SectionSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of schema.settings) {
    if (!s.id || s.default === undefined) continue;
    out[s.id] = s.default;
  }
  return out;
}

/** Whether a section type may be added to a given template. */
export function sectionUsableOn(schema: SectionSchema, templateId: string): boolean {
  return !schema.enabledOn || schema.enabledOn.includes(templateId);
}

/** Collect example collection/product handles already used in the theme, for picker hints. */
export function collectHandles(files: ThemeFiles): string[] {
  const found = new Set<string>();
  const scan = (value: unknown) => {
    if (typeof value === "string") {
      if (/^[a-z0-9][a-z0-9-]{1,60}$/.test(value) && !value.includes(" ")) found.add(value);
    } else if (Array.isArray(value)) {
      value.forEach(scan);
    } else if (value && typeof value === "object") {
      Object.values(value as Record<string, unknown>).forEach(scan);
    }
  };
  for (const path of ["config/settings_data.json", "templates/index.json", "templates/collection.json"]) {
    try {
      scan(JSON.parse(files[path] ?? "{}"));
    } catch {
      /* ignore unparseable files */
    }
  }
  return [...found].sort().slice(0, 12);
}
