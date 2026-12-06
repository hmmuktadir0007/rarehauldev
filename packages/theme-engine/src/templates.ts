/**
 * Page template loader — spec §3A.6. Templates are JSON: a `sections`
 * map of instances plus an `order` array. Instances can be added,
 * removed, reordered, hidden (disabled, kept in JSON) and duplicated.
 * A template referencing a missing section type is an error in the
 * editor, is skipped on the storefront, and raises an admin alert —
 * the page still renders.
 */
import { z } from "zod";

export const templateInstanceSchema = z.object({
  type: z.string().min(1),
  settings: z.record(z.unknown()).optional().default({}),
  blocks: z
    .record(z.object({ type: z.string(), settings: z.record(z.unknown()).optional().default({}) }))
    .optional()
    .default({}),
  block_order: z.array(z.string()).optional().default([]),
  disabled: z.boolean().optional().default(false),
});

export const templateSchema = z.object({
  sections: z.record(templateInstanceSchema),
  order: z.array(z.string()),
});

export type ThemeTemplate = z.infer<typeof templateSchema>;

export interface TemplateLoadResult {
  ok: boolean;
  template: ThemeTemplate | null;
  errors: string[];
  /** Section types referenced by the template that have no section file. */
  missingTypes: string[];
}

/** Parse + validate a template JSON file. */
export function loadTemplate(
  templateJson: string,
  existingSectionTypes: Iterable<string>,
): TemplateLoadResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(templateJson);
  } catch {
    return { ok: false, template: null, errors: ["Template is not valid JSON"], missingTypes: [] };
  }
  const result = templateSchema.safeParse(parsed);
  if (!result.success) {
    return {
      ok: false,
      template: null,
      errors: result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      missingTypes: [],
    };
  }
  const template = result.data;
  const have = new Set(existingSectionTypes);
  const errors: string[] = [];
  const missingTypes: string[] = [];
  for (const id of template.order) {
    const inst = template.sections[id];
    if (!inst) {
      errors.push(`order references unknown section instance "${id}"`);
      continue;
    }
    if (!have.has(inst.type)) {
      missingTypes.push(inst.type);
      errors.push(`section instance "${id}" references missing section type "${inst.type}"`);
    }
  }
  for (const [id, inst] of Object.entries(template.sections)) {
    if (!template.order.includes(id) && !have.has(inst.type)) {
      if (!missingTypes.includes(inst.type)) missingTypes.push(inst.type);
    }
  }
  return { ok: errors.length === 0, template, errors, missingTypes };
}

/** Section type names present in a theme file map. */
export function sectionTypesInFiles(files: Record<string, string>): string[] {
  return Object.keys(files)
    .filter((p) => p.startsWith("sections/") && p.endsWith(".liquid"))
    .map((p) => p.slice("sections/".length, -".liquid".length));
}

/** Snippet names present in a theme file map. */
export function snippetNamesInFiles(files: Record<string, string>): string[] {
  return Object.keys(files)
    .filter((p) => p.startsWith("snippets/") && p.endsWith(".liquid"))
    .map((p) => p.slice("snippets/".length, -".liquid".length));
}

/** A template with a section instance added (new unique id). */
export function addSectionInstance(
  template: ThemeTemplate,
  type: string,
  settings: Record<string, unknown> = {},
): { template: ThemeTemplate; id: string } {
  let n = 1;
  let id = type;
  while (template.sections[id]) {
    n += 1;
    id = `${type}-${n}`;
  }
  const next: ThemeTemplate = {
    sections: {
      ...template.sections,
      [id]: { type, settings, blocks: {}, block_order: [], disabled: false },
    },
    order: [...template.order, id],
  };
  return { template: next, id };
}

/** Duplicate a section instance (new id, same settings/blocks). */
export function duplicateSectionInstance(
  template: ThemeTemplate,
  id: string,
): { template: ThemeTemplate; newId: string } | null {
  const inst = template.sections[id];
  if (!inst) return null;
  const copy = JSON.parse(JSON.stringify(inst)) as typeof inst;
  const { template: next, id: newId } = addSectionInstance(template, inst.type, copy.settings ?? {});
  next.sections[newId] = { ...copy, settings: copy.settings ?? {}, disabled: copy.disabled ?? false };
  return { template: next, newId };
}
