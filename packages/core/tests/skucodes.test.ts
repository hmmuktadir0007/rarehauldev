/**
 * Item code (SKU) generator — pure rules (Phase 5 addition).
 * Format `{STORE}-{TYPE}-{NNNN}`; see src/skucodes.ts for the rules.
 */
import { describe, it, expect } from "vitest";
import {
  DEFAULT_STORE_SHORT,
  FALLBACK_TYPE_NAME,
  formatSkuCode,
  parseSkuCode,
  skuCounterPrefix,
  suggestTypeCode,
  validateShortCode,
  validateTypeCode,
} from "../src/skucodes";

describe("formatSkuCode", () => {
  it("formats RH-TSH-0001 and zero-pads to 4 digits", () => {
    expect(formatSkuCode("RH", "TSH", 1)).toBe("RH-TSH-0001");
    expect(formatSkuCode("RH", "TSH", 42)).toBe("RH-TSH-0042");
    expect(formatSkuCode("RH", "TSH", 1234)).toBe("RH-TSH-1234");
    expect(formatSkuCode("RH", "TSH", 12345)).toBe("RH-TSH-12345");
  });

  it("uppercases its parts", () => {
    expect(formatSkuCode("rh", "tsh", 7)).toBe("RH-TSH-0007");
  });

  it("parses a generated code back into parts", () => {
    expect(parseSkuCode("RH-TSH-0001")).toEqual({ storeShort: "RH", typeCode: "TSH", number: 1 });
    expect(parseSkuCode("TEE-XS-BLACK-COTTON")).toBeNull();
    expect(parseSkuCode("RH-TSH-1")).toBeNull();
  });

  it("builds the counter prefix", () => {
    expect(skuCounterPrefix("RH", "TSH")).toBe("RH-TSH");
    expect(DEFAULT_STORE_SHORT).toBe("RH");
    expect(FALLBACK_TYPE_NAME).toBe("General");
  });
});

describe("suggestTypeCode", () => {
  it("suggests the first consonants: T-Shirt → TSH, Panjabi → PNJ, Kurta → KRT", () => {
    expect(suggestTypeCode("T-Shirt")).toBe("TSH");
    expect(suggestTypeCode("Panjabi")).toBe("PNJ");
    expect(suggestTypeCode("Kurta")).toBe("KRT");
    expect(suggestTypeCode("T-Shirt", ["TSH"])).not.toBe("TSH");
  });

  it("falls back to the 4-consonant skeleton, then cycles the last letter", () => {
    // TSH taken → TSHR (4 consonants of T-Shirt) is the next candidate.
    expect(suggestTypeCode("T-Shirt", ["TSH"])).toBe("TSHR");
    // Both taken → last-letter cycle from TSA.
    expect(suggestTypeCode("T-Shirt", ["TSH", "TSHR"])).toBe("TSA");
  });

  it("handles short and vowel-only names", () => {
    expect(suggestTypeCode("Ao")).toBe("AO");
    expect(suggestTypeCode("A")).toBe("AX");
    expect(suggestTypeCode("123")).toBe("XX");
  });
});

describe("validateShortCode / validateTypeCode", () => {
  it("accepts 2–4 uppercase letters, rejects the rest", () => {
    expect(validateShortCode("RH")).toBeNull();
    expect(validateShortCode("TSH")).toBeNull();
    expect(validateShortCode("tsh")).toBeNull();
    expect(validateShortCode("T")).toBe("Code must be 2 to 4 characters");
    expect(validateShortCode("TSHRT")).toBe("Code must be 2 to 4 characters");
    expect(validateShortCode("TS1")).toBe("Code may only contain uppercase letters A–Z");
    expect(validateShortCode("TS-H")).toBe("Code may only contain uppercase letters A–Z");
  });

  it("rejects a code already used by another type", () => {
    expect(validateTypeCode("TSH", ["PNJ", "KRT"])).toBeNull();
    expect(validateTypeCode("TSH", ["TSH", "PNJ"])).toContain("already used");
    expect(validateTypeCode("tsh", ["TSH"])).toContain("already used");
  });
});
