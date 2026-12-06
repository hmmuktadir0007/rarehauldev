/**
 * Attribute mapping — spec §8.5. Pure helper: map source option values
 * to store option values using the admin-editable dictionary. Unmapped
 * values are FLAGGED, never guessed.
 *
 * Lookup order for one (attribute, value): an adapter-specific row
 * wins over a "global" row. Matching is case-insensitive on the
 * attribute name and the value (source data varies in case), after
 * trimming. The matched store value is returned exactly as the admin
 * typed it.
 */

export interface AttributeMappingRow {
  adapterId: string;
  sourceAttribute: string;
  sourceValue: string;
  storeValue: string;
}

export function applyAttributeMappings(
  adapterId: string,
  optionValues: Record<string, string>,
  mappings: AttributeMappingRow[],
): {
  mapped: Record<string, string>;
  unmapped: Array<{ attribute: string; value: string }>;
} {
  const mapped: Record<string, string> = {};
  const unmapped: Array<{ attribute: string; value: string }> = [];
  for (const [attribute, value] of Object.entries(optionValues)) {
    const attrNorm = attribute.trim().toLowerCase();
    const valueNorm = value.trim().toLowerCase();
    const candidates = mappings.filter(
      (m) =>
        m.sourceAttribute.trim().toLowerCase() === attrNorm &&
        m.sourceValue.trim().toLowerCase() === valueNorm,
    );
    const match =
      candidates.find((m) => m.adapterId === adapterId) ??
      candidates.find((m) => m.adapterId === "global");
    if (match) {
      mapped[attribute] = match.storeValue;
    } else {
      mapped[attribute] = value;
      unmapped.push({ attribute, value });
    }
  }
  return { mapped, unmapped };
}
