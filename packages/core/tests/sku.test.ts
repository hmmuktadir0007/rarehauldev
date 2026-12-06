import { describe, expect, it } from "vitest";
import { detectBarcodeType, isSkuUnique, validateBarcode, validateSku } from "../src/sku.js";

describe("validateSku (spec §5.1)", () => {
  it("accepts valid SKUs and preserves leading zeros", () => {
    expect(validateSku("TEE-M-BLACK")).toBeNull();
    expect(validateSku("0123")).toBeNull(); // leading zeros are text, never numbers
    expect(validateSku("SKU_001-x")).toBeNull();
  });
  it("rejects empty, too-long and illegal characters", () => {
    expect(validateSku("")).toMatch(/required/);
    expect(validateSku("a".repeat(65))).toMatch(/at most 64/);
    expect(validateSku("SKU 001")).toMatch(/only contain/);
    expect(validateSku("SKU/001")).toMatch(/only contain/);
  });
  it("uniqueness is case-insensitive and trims", () => {
    expect(isSkuUnique("tee-m-black", ["TEE-M-BLACK"])).toBe(false);
    expect(isSkuUnique(" TEE-M-BLACK ", ["tee-m-black"])).toBe(false);
    expect(isSkuUnique("TEE-M-WHITE", ["TEE-M-BLACK"])).toBe(true);
  });
});

describe("validateBarcode (spec §5.1)", () => {
  it("optional: empty passes", () => {
    expect(validateBarcode(null)).toBeNull();
    expect(validateBarcode("")).toBeNull();
  });
  it("validates EAN-13 with check digit", () => {
    expect(validateBarcode("5901234123457")).toBeNull(); // known-valid EAN-13
    expect(validateBarcode("5901234123458")).toMatch(/check digit/);
    expect(detectBarcodeType("5901234123457")).toBe("EAN-13");
  });
  it("validates UPC-A with check digit", () => {
    expect(validateBarcode("036000291452")).toBeNull(); // known-valid UPC-A
    expect(validateBarcode("036000291453")).toMatch(/check digit/);
    expect(detectBarcodeType("036000291452")).toBe("UPC-A");
  });
  it("accepts Code 128 alphanumeric", () => {
    expect(validateBarcode("ABC-1234")).toBeNull();
    expect(detectBarcodeType("ABC-1234")).toBe("CODE128");
  });
});
