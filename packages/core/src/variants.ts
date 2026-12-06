/**
 * Variant generation — spec §5.2.
 * Up to 3 option axes, up to 100 values per axis, up to 250 variants per
 * product (configurable, max 1000). Duplicate combinations are rejected.
 * SKU suggestion format: {PRODUCT_CODE}-{SIZE}-{COLOUR} (uppercase, hyphens).
 */

export interface OptionAxis {
  name: string;
  values: string[];
}

export interface GeneratedVariant {
  /** Normalised key, e.g. "S|Black|Cotton" — unique per product. */
  variantKey: string;
  optionValues: Record<string, string>;
  /** Suggested SKU, editable by the admin before saving. */
  suggestedSku: string;
}

export class VariantLimitError extends Error {
  readonly count: number;
  readonly limit: number;
  constructor(count: number, limit: number) {
    super(
      `This would create ${count} variants, exceeding the limit of ${limit} per product. ` +
        `Reduce the number of option values and try again.`
    );
    this.name = "VariantLimitError";
    this.count = count;
    this.limit = limit;
  }
}

export const MAX_AXES = 3;
export const MAX_VALUES_PER_AXIS = 100;
export const DEFAULT_VARIANT_LIMIT = 250;
export const MAX_VARIANT_LIMIT = 1000;

/** Normalise one option value for keying: trim + case-insensitive compare. */
export function normalizeOptionValue(value: string): string {
  return value.trim().toLowerCase();
}

/** Build the variant_key from option values in axis order. */
export function variantKey(optionValues: Record<string, string>, axisOrder: string[]): string {
  return axisOrder.map((axis) => optionValues[axis]?.trim() ?? "").join("|");
}

/** Validate axes before generation. Returns an error string or null. */
export function validateAxes(axes: OptionAxis[]): string | null {
  if (axes.length === 0) return "At least one option axis is required";
  if (axes.length > MAX_AXES) return `Maximum ${MAX_AXES} option axes allowed`;
  const names = new Set<string>();
  for (const axis of axes) {
    const name = axis.name.trim();
    if (!name) return "Option axis name must not be empty";
    if (names.has(name.toLowerCase())) return `Duplicate option axis name: "${axis.name}"`;
    names.add(name.toLowerCase());
    if (axis.values.length === 0) return `Option "${axis.name}" needs at least one value`;
    if (axis.values.length > MAX_VALUES_PER_AXIS) {
      return `Option "${axis.name}" has more than ${MAX_VALUES_PER_AXIS} values`;
    }
    const seen = new Set<string>();
    for (const v of axis.values) {
      const norm = normalizeOptionValue(v);
      if (!norm) return `Option "${axis.name}" has an empty value`;
      if (seen.has(norm)) return `Duplicate value "${v}" in option "${axis.name}" (case-insensitive)`;
      seen.add(norm);
    }
  }
  return null;
}

/** Cartesian product of the axes. Throws VariantLimitError when over the limit. */
export function generateVariantGrid(
  axes: OptionAxis[],
  productCode: string,
  limit = DEFAULT_VARIANT_LIMIT
): GeneratedVariant[] {
  const axisError = validateAxes(axes);
  if (axisError) throw new Error(axisError);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_VARIANT_LIMIT) {
    throw new Error(`Variant limit must be between 1 and ${MAX_VARIANT_LIMIT}`);
  }
  const total = axes.reduce((n, a) => n * a.values.length, 1);
  if (total > limit) throw new VariantLimitError(total, limit);

  const axisNames = axes.map((a) => a.name.trim());
  const combos: GeneratedVariant[] = [];
  const walk = (idx: number, acc: Record<string, string>) => {
    if (idx === axes.length) {
      combos.push({
        variantKey: variantKey(acc, axisNames),
        optionValues: { ...acc },
        suggestedSku: suggestSku(productCode, acc, axisNames),
      });
      return;
    }
    for (const value of axes[idx].values) {
      acc[axisNames[idx]] = value.trim();
      walk(idx + 1, acc);
    }
    delete acc[axisNames[idx]];
  };
  walk(0, {});
  return combos;
}

/** SKU suggestion: {PRODUCT_CODE}-{SIZE}-{COLOUR} — all axes, uppercase, hyphens. */
export function suggestSku(productCode: string, optionValues: Record<string, string>, axisOrder: string[]): string {
  const code = slugifySegment(productCode);
  const parts = axisOrder.map((axis) => slugifySegment(optionValues[axis] ?? ""));
  return [code, ...parts].filter(Boolean).join("-").toUpperCase();
}

function slugifySegment(value: string): string {
  return value
    .trim()
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Adding a new value to an existing axis generates ONLY the new combinations
 * (spec §5.2) — existing rows are never overwritten.
 */
export function generateNewCombinations(
  axes: OptionAxis[],
  newAxisName: string,
  newValues: string[],
  existingKeys: Set<string>,
  productCode: string,
  limit = DEFAULT_VARIANT_LIMIT
): GeneratedVariant[] {
  const axisError = validateAxes(axes);
  if (axisError) throw new Error(axisError);
  const all = generateVariantGrid(axes, productCode, limit);
  const axisIdx = axes.findIndex((a) => a.name.trim().toLowerCase() === newAxisName.trim().toLowerCase());
  if (axisIdx === -1) throw new Error(`Axis "${newAxisName}" not found`);
  const newNorm = new Set(newValues.map(normalizeOptionValue));
  return all.filter((v) => {
    const axisName = axes[axisIdx].name.trim();
    return newNorm.has(normalizeOptionValue(v.optionValues[axisName])) && !existingKeys.has(v.variantKey);
  });
}

/** Detect duplicate variant_keys in a proposed grid. Returns the duplicates. */
export function findDuplicateKeys(variants: GeneratedVariant[]): string[] {
  const seen = new Set<string>();
  const dupes: string[] = [];
  for (const v of variants) {
    if (seen.has(v.variantKey)) dupes.push(v.variantKey);
    seen.add(v.variantKey);
  }
  return dupes;
}
