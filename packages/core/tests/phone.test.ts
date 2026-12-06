import { describe, expect, it } from "vitest";
import { isValidBDPhone, maskPhone, normalizeBDPhone } from "../src/phone.js";

describe("normalizeBDPhone (spec §15)", () => {
  it("accepts 01XXXXXXXXX", () => { expect(normalizeBDPhone("01712345678")).toBe("+8801712345678"); });
  it("accepts +8801XXXXXXXXX", () => { expect(normalizeBDPhone("+8801712345678")).toBe("+8801712345678"); });
  it("accepts 880 prefix without +", () => { expect(normalizeBDPhone("8801712345678")).toBe("+8801712345678"); });
  it("accepts spaces and hyphens", () => {
    expect(normalizeBDPhone("0171 234 5678")).toBe("+8801712345678");
    expect(normalizeBDPhone("0171-234-5678")).toBe("+8801712345678");
    expect(normalizeBDPhone("+880 1712-345678")).toBe("+8801712345678");
  });
  it("accepts all operator prefixes 013-019", () => {
    for (const p of ["013", "014", "015", "016", "017", "018", "019"]) {
      // Trunk "0" is dropped: 013... -> +88013...
      expect(normalizeBDPhone(`${p}12345678`)).toBe(`+880${p.slice(1)}12345678`);
    }
  });
  it("rejects bad prefixes, short numbers, non-BD numbers", () => {
    expect(() => normalizeBDPhone("01112345678")).toThrow();
    expect(() => normalizeBDPhone("0171234567")).toThrow();
    expect(() => normalizeBDPhone("017123456789")).toThrow();
    expect(() => normalizeBDPhone("+1 415 555 1234")).toThrow();
    expect(() => normalizeBDPhone("")).toThrow();
  });
  it("isValidBDPhone is the boolean twin", () => {
    expect(isValidBDPhone("01712345678")).toBe(true);
    expect(isValidBDPhone("not a phone")).toBe(false);
  });
  it("maskPhone hides the middle digits for logs", () => {
    expect(maskPhone("+8801712345678")).toBe("+8801XXX-XXX678");
  });
});
