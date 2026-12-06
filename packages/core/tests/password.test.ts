import { describe, expect, it } from "vitest";
import { hashPassword, validateAdminPassword, verifyPassword } from "../src/password.js";

describe("passwords (spec §14 — Argon2id, min 10 chars)", () => {
  it("rejects short admin passwords", () => {
    expect(validateAdminPassword("short")).toMatch(/at least 10/);
    expect(validateAdminPassword("1234567890")).toBeNull();
  });
  it("hashes with Argon2id and verifies", async () => {
    const hash = await hashPassword("Admin123456");
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(hash, "Admin123456")).toBe(true);
    expect(await verifyPassword(hash, "wrong-password")).toBe(false);
  });
  it("hashPassword refuses short passwords", async () => {
    await expect(hashPassword("short")).rejects.toThrow(/at least 10/);
  });
  it("verifyPassword returns false for a corrupt hash", async () => {
    expect(await verifyPassword("not-a-hash", "whatever")).toBe(false);
  });
});
