/**
 * Theme engine — Phase 1 skeleton (full engine lands in Phase 3A, spec §3A).
 * Phase 1 ships: LiquidJS renderer with sandbox limits, required-file
 * validation (§3A.12), section-schema validation (§3A.5) and the
 * settings -> CSS-variable generator (§3A.7). The visual editor, code
 * editor, versions/rollback and ZIP import/export are Phase 3A work.
 */
import { Liquid } from "liquidjs";
import { z } from "zod";

export const RENDER_LIMITS = {
  maxTemplateKb: 512,
  maxSectionMs: 200,
  maxPageMs: 2000,
  maxLoopIterations: 1000,
  maxRenderDepth: 10,
} as const;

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

const sectionSchema = z.object({
  name: z.string().min(1),
  tag: z.string().optional(),
  class: z.string().optional(),
  settings: z.array(z.object({
    type: z.string(),
    id: z.string().regex(/^[a-z][a-z0-9_]*$/, "setting id must be lowercase with underscores"),
    label: z.string().min(1, "label required on every setting"),
    default: z.unknown().optional(),
  })).optional().default([]),
  blocks: z.array(z.object({ type: z.string(), name: z.string(), settings: z.array(z.unknown()).optional() })).optional(),
  max_blocks: z.number().int().min(1).max(50).optional(),
  presets: z.array(z.object({ name: z.string() })).optional(),
}).refine((s) => !s.blocks || s.max_blocks !== undefined, {
  message: "max_blocks required when blocks exist",
});

/** Validate a section's {% schema %} JSON (spec §3A.5). */
export function validateSectionSchema(schemaJson: string): { ok: true } | { ok: false; errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(schemaJson);
  } catch {
    return { ok: false, errors: ["Schema is not valid JSON"] };
  }
  const result = sectionSchema.safeParse(parsed);
  if (!result.success) {
    return { ok: false, errors: result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  const ids = (result.data.settings ?? []).map((s) => s.id);
  if (new Set(ids).size !== ids.length) return { ok: false, errors: ["Setting ids must be unique within the section"] };
  return { ok: true };
}

/** Settings -> CSS custom properties (spec §3A.7). */
export function settingsToCssVars(settings: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (typeof value === "string" || typeof value === "number") {
      lines.push(`--${key.replace(/_/g, "-")}: ${value};`);
    }
  }
  return `:root {\n${lines.map((l) => `  ${l}`).join("\n")}\n}`;
}

/**
 * Sandboxed Liquid render. The engine exposes ONLY the data objects in
 * `scope` — no filesystem, network, env vars or DB access (spec §3A.2).
 * Enforces the per-section render timeout; on timeout the caller falls
 * back to the last working version (§3A.2 / §3A.14).
 */
export async function renderLiquid(template: string, scope: Record<string, unknown>): Promise<string> {
  if (Buffer.byteLength(template, "utf8") > RENDER_LIMITS.maxTemplateKb * 1024) {
    throw new Error(`Template exceeds the ${RENDER_LIMITS.maxTemplateKb} KB limit`);
  }
  const engine = new Liquid({
    strictVariables: false,
    strictFilters: true,
    globals: scope,
    // Sandboxed: no file system, no dynamic partials from disk.
    root: [],
    extname: ".liquid",
  });
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error(`Render exceeded the ${RENDER_LIMITS.maxSectionMs} ms section limit`)), RENDER_LIMITS.maxSectionMs)
  );
  return Promise.race([engine.parseAndRender(template, scope), timeout]);
}
