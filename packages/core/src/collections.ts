/**
 * Automated collections — spec §5.1.
 * A collection is manual (hand-picked product IDs) or automated (rules such
 * as "tag equals sale" AND "price less than 2000"). Rules are stored as JSON
 * and evaluated against a small product snapshot — no SQL is generated from
 * them, so a bad rule can never break a query.
 *
 * Rule shapes (both accepted, normalised to the structured form):
 *   legacy flat:  { "tag": "sale" } / { "compare_at_present": true }
 *   structured:   { "all": [ { "field": "tag", "op": "equals", "value": "sale" },
 *                             { "field": "price", "op": "lt", "value": 200000 } ] }
 *                 { "any": [ ... ] } — OR instead of AND.
 */

export type RuleField =
  | "tag"
  | "price"
  | "compare_at_present"
  | "category"
  | "brand"
  | "product_type"
  | "gender"
  | "status";

export type RuleOp = "equals" | "not_equals" | "lt" | "lte" | "gt" | "gte" | "contains";

export interface RuleCondition {
  field: RuleField;
  op: RuleOp;
  value: string | number | boolean;
}

export interface StructuredRules {
  all?: RuleCondition[];
  any?: RuleCondition[];
}

export type CollectionRules = StructuredRules | Record<string, unknown> | null | undefined;

export interface RuleProduct {
  tags: string[];
  /** Lowest variant price, integer paisa. */
  minPricePaisa: number;
  hasCompareAt: boolean;
  category: string | null;
  brand: string | null;
  productType: string | null;
  gender: string | null;
  status: string;
}

const VALID_FIELDS: RuleField[] = [
  "tag", "price", "compare_at_present", "category", "brand", "product_type", "gender", "status",
];

const VALID_OPS: Record<RuleField, RuleOp[]> = {
  tag: ["equals", "not_equals", "contains"],
  price: ["lt", "lte", "gt", "gte", "equals"],
  compare_at_present: ["equals"],
  category: ["equals", "not_equals"],
  brand: ["equals", "not_equals", "contains"],
  product_type: ["equals", "not_equals"],
  gender: ["equals", "not_equals"],
  status: ["equals", "not_equals"],
};

/** Normalise legacy flat rules and structured rules into { all: [...] }. */
export function normalizeCollectionRules(rules: CollectionRules): StructuredRules {
  if (!rules || typeof rules !== "object") return { all: [] };
  if (Array.isArray((rules as StructuredRules).all) || Array.isArray((rules as StructuredRules).any)) {
    const out: StructuredRules = {};
    if (Array.isArray((rules as StructuredRules).all)) out.all = (rules as StructuredRules).all!;
    if (Array.isArray((rules as StructuredRules).any)) out.any = (rules as StructuredRules).any!;
    return out;
  }
  const all: RuleCondition[] = [];
  for (const [key, value] of Object.entries(rules as Record<string, unknown>)) {
    if (key === "tag" && typeof value === "string" && value.trim()) {
      all.push({ field: "tag", op: "equals", value: value.trim().toLowerCase() });
    } else if (key === "compare_at_present" && typeof value === "boolean") {
      all.push({ field: "compare_at_present", op: "equals", value });
    } else if (key === "price_lt" && typeof value === "number") {
      all.push({ field: "price", op: "lt", value });
    } else if (key === "price_lte" && typeof value === "number") {
      all.push({ field: "price", op: "lte", value });
    } else if (key === "price_gt" && typeof value === "number") {
      all.push({ field: "price", op: "gt", value });
    } else if (key === "category" && typeof value === "string") {
      all.push({ field: "category", op: "equals", value });
    } else if (key === "brand" && typeof value === "string") {
      all.push({ field: "brand", op: "equals", value });
    }
  }
  return { all };
}

/** Validate rules; returns an error string or null. */
export function validateCollectionRules(rules: CollectionRules): string | null {
  const norm = normalizeCollectionRules(rules);
  const conds = [...(norm.all ?? []), ...(norm.any ?? [])];
  if (conds.length === 0) return "An automated collection needs at least one rule";
  for (const c of conds) {
    if (!VALID_FIELDS.includes(c.field)) return `Unknown rule field: "${c.field}"`;
    if (!VALID_OPS[c.field].includes(c.op)) {
      return `Operator "${c.op}" is not allowed for field "${c.field}"`;
    }
    if (c.field === "price") {
      if (typeof c.value !== "number" || !Number.isInteger(c.value) || c.value < 0) {
        return `Rule on "price" needs an integer paisa value`;
      }
    }
    if (c.field === "compare_at_present" && typeof c.value !== "boolean") {
      return `Rule on "compare_at_present" needs true or false`;
    }
    if (["tag", "category", "brand", "product_type", "gender", "status"].includes(c.field)) {
      if (typeof c.value !== "string" || !c.value.trim()) {
        return `Rule on "${c.field}" needs a non-empty value`;
      }
    }
  }
  return null;
}

function matchCondition(product: RuleProduct, c: RuleCondition): boolean {
  switch (c.field) {
    case "tag": {
      const tags = product.tags.map((t) => t.toLowerCase());
      const v = String(c.value).toLowerCase();
      if (c.op === "equals") return tags.includes(v);
      if (c.op === "not_equals") return !tags.includes(v);
      return tags.some((t) => t.includes(v)); // contains
    }
    case "price": {
      const v = Number(c.value);
      if (c.op === "lt") return product.minPricePaisa < v;
      if (c.op === "lte") return product.minPricePaisa <= v;
      if (c.op === "gt") return product.minPricePaisa > v;
      if (c.op === "gte") return product.minPricePaisa >= v;
      return product.minPricePaisa === v;
    }
    case "compare_at_present":
      return product.hasCompareAt === Boolean(c.value);
    case "category":
      return compareText(product.category, c);
    case "brand":
      return compareText(product.brand, c, c.op === "contains");
    case "product_type":
      return compareText(product.productType, c);
    case "gender":
      return compareText(product.gender, c);
    case "status":
      return compareText(product.status, c);
    default:
      return false;
  }
}

function compareText(actual: string | null, c: RuleCondition, allowContains = false): boolean {
  const a = (actual ?? "").toLowerCase();
  const v = String(c.value).toLowerCase();
  if (c.op === "equals") return a === v;
  if (c.op === "not_equals") return a !== v;
  if (allowContains || c.op === "contains") return a.includes(v);
  return false;
}

/** Does the product match the (normalised) rules? Empty rules match nothing. */
export function matchesCollectionRules(product: RuleProduct, rules: CollectionRules): boolean {
  const norm = normalizeCollectionRules(rules);
  const all = norm.all ?? [];
  const any = norm.any ?? [];
  if (all.length === 0 && any.length === 0) return false;
  if (!all.every((c) => matchCondition(product, c))) return false;
  if (any.length > 0 && !any.some((c) => matchCondition(product, c))) return false;
  return true;
}
