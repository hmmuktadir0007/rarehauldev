/**
 * Secrets tests — spec §14 (Phase 6). Uses a throwaway test key only;
 * no real key is ever committed.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { encryptSecret, decryptSecret, maskSecret, hmacHex } from "../src/secrets";

const TEST_KEY = Buffer.alloc(32, 7).toString("hex"); // 64 hex chars, test-only
const ORIGINAL_KEY = process.env.ENCRYPTION_KEY;

describe("secrets (AES-256-GCM)", () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = TEST_KEY;
  });
  afterAll(() => {
    if (ORIGINAL_KEY === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = ORIGINAL_KEY;
  });

  it("round-trips a secret and produces a v1: ciphertext", () => {
    const cipher = encryptSecret("sslcommerz-store-password-123");
    expect(cipher.startsWith("v1:")).toBe(true);
    expect(cipher).not.toContain("sslcommerz");
    expect(decryptSecret(cipher)).toBe("sslcommerz-store-password-123");
  });

  it("produces different ciphertexts for the same plaintext (random IV)", () => {
    const a = encryptSecret("same-value");
    const b = encryptSecret("same-value");
    expect(a).not.toBe(b);
    expect(decryptSecret(a)).toBe("same-value");
    expect(decryptSecret(b)).toBe("same-value");
  });

  it("refuses to decrypt with the wrong key or a tampered ciphertext", () => {
    const cipher = encryptSecret("top-secret");
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("hex");
    expect(() => decryptSecret(cipher)).toThrow();
    process.env.ENCRYPTION_KEY = TEST_KEY;
    const tampered = cipher.slice(0, -4) + "AAAA";
    expect(() => decryptSecret(tampered)).toThrow();
    expect(() => decryptSecret("not-a-cipher")).toThrow(/Unrecognised/);
  });

  it("throws a clear error when ENCRYPTION_KEY is unset — never a hard-coded fallback", () => {
    delete process.env.ENCRYPTION_KEY;
    expect(() => encryptSecret("x")).toThrow(/ENCRYPTION_KEY is not set/);
    expect(() => decryptSecret("v1:AAAA")).toThrow(/ENCRYPTION_KEY is not set/);
    process.env.ENCRYPTION_KEY = TEST_KEY;
  });

  it("rejects a malformed key and empty plaintext", () => {
    process.env.ENCRYPTION_KEY = "too-short";
    expect(() => encryptSecret("x")).toThrow(/32 bytes/);
    process.env.ENCRYPTION_KEY = TEST_KEY;
    expect(() => encryptSecret("")).toThrow(/empty secret/);
  });

  it("masks secrets for display", () => {
    expect(maskSecret("abcdefghijklmnop")).toBe("abcd…mnop");
    expect(maskSecret("short")).toBe("****");
    expect(maskSecret("")).toBe("—");
  });

  it("hmacHex is deterministic and key-dependent", () => {
    const a = hmacHex("simulate:bkash:ORD-10001");
    const b = hmacHex("simulate:bkash:ORD-10001");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(hmacHex("simulate:bkash:ORD-10002")).not.toBe(a);
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("hex");
    expect(hmacHex("simulate:bkash:ORD-10001")).not.toBe(a);
    process.env.ENCRYPTION_KEY = TEST_KEY;
  });
});
