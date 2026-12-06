/**
 * Section + settings schema validation — spec §3A.5 / §3A.7.
 * Rules: ids unique within the section, lowercase with underscores;
 * label required on every setting; default must match the type;
 * max_blocks required when blocks exist (max 50); presets required for
 * sections that can be added from the editor; disabled_on / enabled_on
 * honoured; image_picker settings require alt text at use time (checked
 * by the publisher, not here).
 */
import { z } from "zod";

export const SETTING_TYPES = [
  "text",
  "textarea",
  "richtext",
  "html",
  "number",
  "range",
  "checkbox",
  "select",
  "radio",
  "color",
  "color_scheme",
  "font_picker",
  "image_picker",
  "video",
  "video_url",
  "url",
  "link_list",
  "product",
  "collection",
  "page",
  "blog",
  "article",
  "product_list",
  "collection_list",
  "header",
  "paragraph",
] as const;

export type SettingType = (typeof SETTING_TYPES)[number];

const settingSchema = z
  .object({
    type: z.enum(SETTING_TYPES as unknown as [SettingType, ...SettingType[]]),
    // header/paragraph are display-only: no id, no label — they carry content.
    id: z.string().optional(),
    label: z.string().optional(),
    default: z.unknown().optional(),
    info: z.string().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    step: z.number().optional(),
    unit: z.string().optional(),
    options: z
      .array(z.object({ value: z.string(), label: z.string() }))
      .optional(),
    content: z.string().optional(),
  })
  .superRefine((s, ctx) => {
    const isDisplay = s.type === "header" || s.type === "paragraph";
    if (!isDisplay) {
      if (!s.id || !/^[a-z][a-z0-9_]*$/.test(s.id)) {
        ctx.addIssue({ code: "custom", message: `setting id "${s.id ?? ""}" must be lowercase with underscores` });
      }
      if (!s.label) {
        ctx.addIssue({ code: "custom", message: `setting "${s.id ?? "?"}": label required` });
      }
    }
    if ((s.type === "select" || s.type === "radio") && (!s.options || s.options.length === 0)) {
      ctx.addIssue({ code: "custom", message: `${s.type} setting "${s.id}" needs options` });
    }
    if (s.type === "range") {
      if (s.min === undefined || s.max === undefined) {
        ctx.addIssue({ code: "custom", message: `range setting "${s.id}" needs min and max` });
      } else if (s.min >= s.max) {
        ctx.addIssue({ code: "custom", message: `range setting "${s.id}" needs min < max` });
      }
    }
    if ((s.type === "header" || s.type === "paragraph") && !s.content) {
      ctx.addIssue({ code: "custom", message: `${s.type} setting "${s.id}" needs content` });
    }
    if (s.default !== undefined) {
      const bad = defaultMatchesType(s.type, s.default);
      if (bad) ctx.addIssue({ code: "custom", message: `default for "${s.id}": ${bad}` });
    }
  });

function defaultMatchesType(type: string, def: unknown): string | null {
  switch (type) {
    case "checkbox":
      return typeof def === "boolean" ? null : "must be true/false";
    case "number":
    case "range":
      return typeof def === "number" ? null : "must be a number";
    case "text":
    case "textarea":
    case "richtext":
    case "html":
    case "url":
    case "video_url":
    case "color":
    case "font_picker":
      return typeof def === "string" ? null : "must be a string";
    case "select":
    case "radio":
      return typeof def === "string" ? null : "must be a string (one of options)";
    case "color_scheme":
      return typeof def === "object" && def !== null ? null : "must be an object";
    case "image_picker":
    case "video":
    case "product":
    case "collection":
    case "page":
    case "blog":
    case "article":
      return def === null || typeof def === "string" || typeof def === "object"
        ? null
        : "must be a string, object or null";
    case "link_list":
      // A link_list default is a menu handle (string) or an array of links.
      return typeof def === "string" || Array.isArray(def) ? null : "must be a string (menu handle) or an array";
    case "product_list":
    case "collection_list":
      return Array.isArray(def) ? null : "must be an array";
    default:
      return null;
  }
}

const blockSchema = z.object({
  type: z.string().min(1),
  name: z.string().min(1),
  settings: z.array(settingSchema).optional().default([]),
});

const sectionSchema = z
  .object({
    name: z.string().min(1, "section name required"),
    tag: z.string().optional(),
    class: z.string().optional(),
    settings: z.array(settingSchema).optional().default([]),
    blocks: z.array(blockSchema).optional(),
    max_blocks: z.number().int().min(1).max(50).optional(),
    presets: z
      .array(z.object({ name: z.string(), category: z.string().optional() }))
      .optional(),
    disabled_on: z
      .object({ templates: z.array(z.string()).optional(), groups: z.array(z.string()).optional() })
      .optional(),
    enabled_on: z
      .object({ templates: z.array(z.string()).optional(), groups: z.array(z.string()).optional() })
      .optional(),
  })
  .superRefine((s, ctx) => {
    if (s.blocks && s.blocks.length > 0 && s.max_blocks === undefined) {
      ctx.addIssue({ code: "custom", message: "max_blocks required when blocks exist" });
    }
    const ids = (s.settings ?? []).map((x) => x.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", message: "setting ids must be unique within the section" });
    }
    for (const b of s.blocks ?? []) {
      const bids = (b.settings ?? []).map((x) => x.id);
      if (new Set(bids).size !== bids.length) {
        ctx.addIssue({ code: "custom", message: `block "${b.type}": setting ids must be unique` });
      }
    }
  });

export type SectionSchema = z.infer<typeof sectionSchema>;

/** Validate a section's {% schema %} JSON (spec §3A.5). */
export function validateSectionSchema(
  schemaJson: string,
): { ok: true; schema: SectionSchema } | { ok: false; errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(schemaJson);
  } catch {
    return { ok: false, errors: ["Schema is not valid JSON"] };
  }
  const result = sectionSchema.safeParse(parsed);
  if (!result.success) {
    return {
      ok: false,
      errors: result.error.issues.map((i) =>
        i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message,
      ),
    };
  }
  return { ok: true, schema: result.data };
}

/**
 * Is this section addable from the editor (needs presets)? Layout
 * sections (header/footer/announcement-bar) are placed by the layout,
 * not added — they do not need presets.
 */
export function sectionNeedsPresets(type: string, schema: SectionSchema): boolean {
  if (["header", "footer", "announcement-bar"].includes(type)) return false;
  return true;
}

/** Validate a parsed settings_schema.json group structure (§3A.7). */
export function validateSettingsSchema(schemaJson: string): { ok: true } | { ok: false; errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(schemaJson);
  } catch {
    return { ok: false, errors: ["settings_schema.json is not valid JSON"] };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, errors: ["settings_schema.json must be an array of groups"] };
  }
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const group of parsed as Array<Record<string, unknown>>) {
    if (typeof group.name !== "string" || !group.name) errors.push("settings group needs a name");
    const settings = group.settings as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(settings)) {
      errors.push(`group "${String(group.name ?? "?")}": settings must be an array`);
      continue;
    }
    for (const s of settings) {
      if (typeof s.id !== "string" || !/^[a-z][a-z0-9_]*$/.test(s.id)) {
        errors.push(`setting id "${String(s.id ?? "?")}" must be lowercase with underscores`);
        continue;
      }
      if (seen.has(s.id)) errors.push(`duplicate setting id "${s.id}"`);
      seen.add(s.id);
      if (typeof s.label !== "string" || !s.label) errors.push(`setting "${s.id}": label required`);
      if (typeof s.type !== "string" || !(SETTING_TYPES as readonly string[]).includes(s.type)) {
        errors.push(`setting "${s.id}": unknown type "${String(s.type ?? "?")}"`);
      }
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}

/** Validate settings values against the schema (types + ranges). */
export function validateSettingsValues(
  schemaJson: string,
  values: Record<string, unknown>,
): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(schemaJson);
  } catch {
    return ["settings_schema.json is not valid JSON"];
  }
  const errors: string[] = [];
  for (const group of parsed as Array<{ settings: Array<Record<string, unknown>> }>) {
    for (const s of group.settings ?? []) {
      const v = values[s.id as string];
      if (v === undefined) continue;
      const bad = defaultMatchesType(String(s.type), v);
      if (bad) errors.push(`setting "${String(s.id)}": ${bad}`);
      if (s.type === "range" && typeof v === "number") {
        if (typeof s.min === "number" && v < s.min) errors.push(`setting "${String(s.id)}": below minimum ${s.min}`);
        if (typeof s.max === "number" && v > s.max) errors.push(`setting "${String(s.id)}": above maximum ${s.max}`);
      }
      if ((s.type === "select" || s.type === "radio") && typeof v === "string") {
        const options = (s.options as Array<{ value: string }> | undefined) ?? [];
        if (options.length && !options.some((o) => o.value === v)) {
          errors.push(`setting "${String(s.id)}": "${v}" is not one of the options`);
        }
      }
    }
  }
  return errors;
}
