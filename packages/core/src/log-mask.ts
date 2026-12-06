/**
 * Log masking — spec §14: phone numbers and addresses are masked in logs.
 * Nothing that can identify a customer (phone, email, street address) may
 * reach a log line, an error message stored in the DB, or an audit entry
 * in full. Use `redactPii` on any free-text error before logging it, and
 * `maskEmail` / `maskAddress` when a value must be shown at all. Phone
 * masking reuses the canonical `maskPhone` from phone.ts.
 */

import { maskPhone } from "./phone";

export { maskPhone };

const BD_PHONE_RE = /(?:\+?880|0)1[3-9]\d{8}/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** asha@example.com → a***@example.com */
export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return "****";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  return `${local.slice(0, 1)}***@${domain}`;
}

/** Keep only the district/postcode tail of a free-text address; drop house/street detail. */
export function maskAddress(address: string): string {
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length <= 1) return "****";
  return `****, ${parts.slice(-1)[0]}`;
}

/** Replace Bangladeshi phone numbers and email addresses inside free text with masked forms. */
export function redactPii(text: string): string {
  return text.replace(BD_PHONE_RE, (m) => maskPhone(m)).replace(EMAIL_RE, (m) => maskEmail(m));
}
