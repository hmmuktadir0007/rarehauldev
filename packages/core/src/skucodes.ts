/**
 * Item code (SKU) generator — Phase 5 addition.
 * Format: `{STORE}-{TYPE}-{NNNN}`, e.g. `RH-TSH-0001`.
 * - STORE: store short code, default "RH" (Rarehaul), a setting.
 * - TYPE: per-type short code, e.g. T-Shirt → TSH, Panjabi → PNJ,
 *   Kurta → KRT, Frock → FRK. Managed in settings; a new type gets an
 *   auto-suggested code (first consonants of the name) that the admin
 *   can override.
 * - NNNN: sequential per type prefix, zero-padded to 4 digits. Each type
 *   has its own counter; the counter increment is atomic in Postgres
 *   (see @ecommerce/db/skucodes).
 * Codes are per variant: a T-shirt in 3 sizes gets three sequential
 * codes. Generated codes pass the same `validateSku` as manual ones.
 */

export const DEFAULT_STORE_SHORT = "RH";

/** Default type → code mapping (the user's examples). */
export const DEFAULT_TYPE_CODES: Array<{ name: string; code: string }> = [
  { name: "T-Shirt", code: "TSH" },
  { name: "Panjabi", code: "PNJ" },
  { name: "Kurta", code: "KRT" },
  { name: "Frock", code: "FRK" },
];

/** Fallback type when a product has neither a type nor a category. */
export const FALLBACK_TYPE_NAME = "General";

const CODE_PATTERN = /^[A-Z]{2,4}$/;

/** A store short or type code: uppercase A–Z only, 2–4 characters. */
export function validateShortCode(code: string): string | null {
  const v = (code ?? "").trim().toUpperCase();
  if (v.length < 2 || v.length > 4) return "Code must be 2 to 4 characters";
  if (!CODE_PATTERN.test(v)) return "Code may only contain uppercase letters A–Z";
  return null;
}

/**
 * Suggest a type code from a type name: the first consonants of the
 * name, uppercased. "T-Shirt" → TSH, "Panjabi" → PNJ, "Kurta" → KRT.
 * (The user's "Frock" → FRK is a seeded default, not a suggestion —
 * the consonant rule gives FRC, which is still sensible.) Candidates are
 * tried in order until one is free among `taken` (uppercased codes):
 * 3-consonant skeleton, 4-consonant skeleton, then the 3-consonant
 * skeleton with its last letter cycled A–Z.
 */
export function suggestTypeCode(name: string, taken: Iterable<string> = []): string {
  const takenSet = new Set([...taken].map((c) => c.trim().toUpperCase()));
  const letters = (name ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  const consonants = [...letters].filter((c) => !"AEIOU".includes(c)).join("");
  const base = consonants.length >= 2 ? consonants : letters;
  const candidates: string[] = [];
  if (base.length >= 3) candidates.push(base.slice(0, 3));
  if (base.length >= 4) candidates.push(base.slice(0, 4));
  if (base.length >= 3) {
    const stem = base.slice(0, 2);
    for (let i = 0; i < 26; i++) {
      candidates.push(stem + String.fromCharCode(65 + i));
    }
  } else if (base.length === 2) {
    candidates.push(base);
  } else if (base.length === 1) {
    candidates.push(base + "X");
  }
  candidates.push("XX");
  for (const c of candidates) {
    if (!takenSet.has(c)) return c;
  }
  return "XX";
}

/** Validate one type-code entry against the codes already in use. */
export function validateTypeCode(code: string, taken: Iterable<string> = []): string | null {
  const err = validateShortCode(code);
  if (err) return err;
  const v = code.trim().toUpperCase();
  const takenSet = new Set([...taken].map((c) => c.trim().toUpperCase()));
  if (takenSet.has(v)) return `Code "${v}" is already used by another type`;
  return null;
}

/** Format a full item code: `RH-TSH-0001`. Number is zero-padded to 4. */
export function formatSkuCode(storeShort: string, typeCode: string, n: number): string {
  return `${storeShort.trim().toUpperCase()}-${typeCode.trim().toUpperCase()}-${String(n).padStart(4, "0")}`;
}

/** Parse a generated code back into its parts, or null when it isn't one. */
export function parseSkuCode(sku: string): { storeShort: string; typeCode: string; number: number } | null {
  const m = /^([A-Z]{2,4})-([A-Z]{2,4})-(\d{4,})$/.exec((sku ?? "").trim());
  if (!m) return null;
  return { storeShort: m[1], typeCode: m[2], number: Number(m[3]) };
}

/** The counter prefix for a type: `RH-TSH`. */
export function skuCounterPrefix(storeShort: string, typeCode: string): string {
  return `${storeShort.trim().toUpperCase()}-${typeCode.trim().toUpperCase()}`;
}
