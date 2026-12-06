import { describe, expect, it } from "vitest";
import { maskAddress, maskEmail, maskPhone, redactPii } from "../src/log-mask.js";

describe("log masking (spec §14: phone numbers and addresses masked in logs)", () => {
  it("masks a Bangladeshi mobile, keeping prefix and last digits (canonical phone.ts format)", () => {
    expect(maskPhone("01712345678")).toBe("+0171XXX-XXX678");
    expect(maskPhone("+8801712345678")).toBe("+8801XXX-XXX678");
  });

  it("masks an email, keeping the first letter and the domain", () => {
    expect(maskEmail("asha@example.com")).toBe("a***@example.com");
    expect(maskEmail("not-an-email")).toBe("****");
  });

  it("masks an address, keeping only the last segment", () => {
    expect(maskAddress("House 12, Road 5, Dhanmondi, Dhaka")).toBe("****, Dhaka");
    expect(maskAddress("Dhaka")).toBe("****");
  });

  it("redacts phones and emails inside free text (e.g. an error message)", () => {
    const text = redactPii("checkout failed for asha@example.com phone 01712345678 order ORD-10001");
    expect(text).toContain("a***@example.com");
    expect(text).toContain("+0171XXX-XXX678");
    expect(text).toContain("ORD-10001");
    expect(text).not.toContain("asha@example.com");
    expect(text).not.toContain("01712345678");
  });

  it("leaves text without PII untouched", () => {
    expect(redactPii("Payment gateway timeout")).toBe("Payment gateway timeout");
  });
});
