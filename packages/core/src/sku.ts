/**
 * SKU / barcode validation — spec §5.1 and §15.
 * SKU: A-Z, 0-9, hyphen, underscore; max 64 chars; globally unique,
 * case-insensitive, trimmed. Leading zeros are preserved (read as text).
 */

const SKU_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function validateSku(sku: string): string | null {
  if (typeof sku !== "string" || !sku.trim()) return "SKU is required";
  const trimmed = sku.trim();
  if (trimmed.length > 64) return "SKU must be at most 64 characters";
  if (!SKU_PATTERN.test(trimmed)) {
    return "SKU may only contain letters, digits, hyphens and underscores";
  }
  return null;
}

/** Case-insensitive uniqueness check against existing SKUs. */
export function isSkuUnique(sku: string, existingSkus: Iterable<string>): boolean {
  const norm = sku.trim().toLowerCase();
  for (const existing of existingSkus) {
    if (existing.trim().toLowerCase() === norm) return false;
  }
  return true;
}

export type BarcodeType = "EAN-13" | "UPC-A" | "CODE128";

/** Detect barcode type from its shape, or null if unrecognised. */
export function detectBarcodeType(barcode: string): BarcodeType | null {
  const v = barcode.trim();
  if (/^\d{13}$/.test(v)) return "EAN-13";
  if (/^\d{12}$/.test(v)) return "UPC-A";
  if (/^[\x20-\x7E]{4,48}$/.test(v)) return "CODE128";
  return null;
}

function eanChecksumValid(digits: string): boolean {
  // EAN-13 / UPC-A check digit: sum odd positions x1 + even positions x3 (from the right, excluding check digit).
  const body = digits.slice(0, -1);
  const check = Number(digits[digits.length - 1]);
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const d = Number(body[body.length - 1 - i]);
    sum += i % 2 === 0 ? d * 3 : d;
  }
  return (10 - (sum % 10)) % 10 === check;
}

/** Validate a barcode. Empty/undefined is allowed (barcode is optional). */
export function validateBarcode(barcode: string | null | undefined): string | null {
  if (barcode == null || barcode.trim() === "") return null;
  const v = barcode.trim();
  const type = detectBarcodeType(v);
  if (!type) return "Barcode must be a valid EAN-13, UPC-A or Code 128 value";
  if ((type === "EAN-13" || type === "UPC-A") && !eanChecksumValid(v)) {
    return `Barcode check digit is invalid for ${type}`;
  }
  return null;
}
