/**
 * Bangladesh phone normalisation — spec §15.
 * Accepts 01XXXXXXXXX, +8801XXXXXXXXX, with spaces or hyphens.
 * Normalises to +8801XXXXXXXXX. Throws on anything else.
 */
export function normalizeBDPhone(input: string): string {
  if (typeof input !== "string") throw new Error("Phone number must be text");
  const digitsOnly = input.trim().replace(/[\s-]/g, "");
  let national: string;
  if (/^\+8801[3-9]\d{8}$/.test(digitsOnly)) {
    return digitsOnly;
  } else if (/^8801[3-9]\d{8}$/.test(digitsOnly)) {
    national = digitsOnly.slice(3); // drop the "880" country code, keep "1XXXXXXXXX"
  } else if (/^01[3-9]\d{8}$/.test(digitsOnly)) {
    national = digitsOnly.slice(1); // drop the trunk "0", keep "1XXXXXXXXX"
  } else {
    throw new Error(
      `Invalid Bangladesh phone number: "${input}" (expected 01XXXXXXXXX or +8801XXXXXXXXX)`
    );
  }
  return `+880${national}`;
}

export function isValidBDPhone(input: string): boolean {
  try {
    normalizeBDPhone(input);
    return true;
  } catch {
    return false;
  }
}

/** Mask a phone number for logs (spec §14): +8801XXX-XXX456. */
export function maskPhone(normalized: string): string {
  const digits = normalized.replace(/\D/g, "");
  if (digits.length < 6) return "****";
  return `+${digits.slice(0, 4)}XXX-XXX${digits.slice(-3)}`;
}
