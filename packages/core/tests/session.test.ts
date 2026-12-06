import { describe, expect, it } from "vitest";
import { CUSTOMER_SESSION_SECONDS, STAFF_SESSION_SECONDS, sessionExpiryEpochSeconds, sessionExpirySeconds } from "../src/session.js";

describe("session lifetimes (spec §14)", () => {
  it("staff sessions last 60 minutes", () => {
    expect(STAFF_SESSION_SECONDS).toBe(60 * 60);
    expect(sessionExpirySeconds("staff")).toBe(60 * 60);
  });

  it("customer sessions last 30 days", () => {
    expect(CUSTOMER_SESSION_SECONDS).toBe(30 * 24 * 60 * 60);
    expect(sessionExpirySeconds("customer")).toBe(30 * 24 * 60 * 60);
  });

  it("unknown / missing account types default to the staff lifetime", () => {
    expect(sessionExpirySeconds(undefined)).toBe(STAFF_SESSION_SECONDS);
    expect(sessionExpirySeconds("admin")).toBe(STAFF_SESSION_SECONDS);
  });

  it("expiry epoch is now + the lifetime", () => {
    expect(sessionExpiryEpochSeconds("customer", 1_000_000)).toBe(1_000_000 + 30 * 24 * 60 * 60);
    expect(sessionExpiryEpochSeconds("staff", 1_000_000)).toBe(1_000_000 + 3600);
  });
});
