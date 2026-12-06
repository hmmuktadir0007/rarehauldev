/**
 * Handles (URL slugs) — spec §5.1: lowercase, hyphens only, max 120 chars,
 * auto-generated from the title, editable.
 */

export function handleize(input: string, maxLength = 120): string {
  const slug = input
    .trim()
    .toLowerCase()
    // Bengali and other non-Latin letters are transliterated away by the
    // generic rule below; Latin diacritics are stripped to ASCII.
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, maxLength).replace(/-+$/, "");
}

export function validateHandle(handle: string): string | null {
  if (!handle) return "Handle is required";
  if (handle.length > 120) return "Handle must be at most 120 characters";
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(handle)) {
    return "Handle must be lowercase letters and digits separated by single hyphens";
  }
  return null;
}

/** Make a handle unique by appending -2, -3, ... when it already exists. */
export function uniqueHandle(base: string, existing: Set<string>): string {
  const clean = handleize(base);
  if (!existing.has(clean)) return clean;
  let n = 2;
  while (existing.has(`${clean}-${n}`)) n++;
  return `${clean}-${n}`;
}
