import { describe, expect, it } from "vitest";
import {
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  LoginRateLimiter,
  RATE_LIMIT_MESSAGE,
  clientIpFromHeaders,
  normaliseAccount,
} from "../src/rate-limit.js";

describe("login rate limiting (spec §14: 5 failures / 15 min per account and per IP)", () => {
  it("allows fewer than 5 failures", () => {
    const limiter = new LoginRateLimiter();
    const attempt = { account: "a@example.com", ip: "1.2.3.4" };
    for (let i = 0; i < 4; i++) limiter.recordFailure(attempt);
    expect(limiter.isBlocked(attempt)).toBe(false);
  });

  it("blocks the account after 5 failures", () => {
    const limiter = new LoginRateLimiter();
    const attempt = { account: "a@example.com", ip: "1.2.3.4" };
    for (let i = 0; i < 5; i++) limiter.recordFailure(attempt);
    expect(limiter.isBlocked(attempt)).toBe(true);
    expect(limiter.failuresFor(attempt)).toEqual({ account: 5, ip: 5 });
  });

  it("blocks the IP even for a different account after 5 failures from it", () => {
    const limiter = new LoginRateLimiter();
    for (let i = 0; i < 5; i++) limiter.recordFailure({ account: `user${i}@example.com`, ip: "9.9.9.9" });
    expect(limiter.isBlocked({ account: "someone-else@example.com", ip: "9.9.9.9" })).toBe(true);
    // A different IP is unaffected.
    expect(limiter.isBlocked({ account: "someone-else@example.com", ip: "8.8.8.8" })).toBe(false);
  });

  it("a blocked account does not block a different account from a different IP", () => {
    const limiter = new LoginRateLimiter();
    for (let i = 0; i < 5; i++) limiter.recordFailure({ account: "a@example.com", ip: "1.2.3.4" });
    expect(limiter.isBlocked({ account: "b@example.com", ip: "5.6.7.8" })).toBe(false);
  });

  it("a successful login clears the account's failures (the IP bucket keeps its history)", () => {
    const limiter = new LoginRateLimiter();
    const attempt = { account: "a@example.com", ip: "1.2.3.4" };
    for (let i = 0; i < 5; i++) limiter.recordFailure(attempt);
    expect(limiter.isBlocked(attempt)).toBe(true);
    limiter.recordSuccess(attempt);
    expect(limiter.failuresFor(attempt).account).toBe(0);
    // The same account from a different IP is unblocked again; the original
    // IP stays blocked until its window expires (per-IP limit, spec §14).
    expect(limiter.isBlocked({ account: "a@example.com", ip: "5.6.7.8" })).toBe(false);
    expect(limiter.isBlocked(attempt)).toBe(true);
  });

  it("failures expire after the 15-minute window", () => {
    let now = 1_000_000;
    const limiter = new LoginRateLimiter(() => now);
    const attempt = { account: "a@example.com", ip: "1.2.3.4" };
    for (let i = 0; i < 5; i++) limiter.recordFailure(attempt);
    expect(limiter.isBlocked(attempt)).toBe(true);
    now += LOGIN_WINDOW_MS + 1;
    expect(limiter.isBlocked(attempt)).toBe(false);
  });

  it("account matching is case-insensitive", () => {
    const limiter = new LoginRateLimiter();
    for (let i = 0; i < 5; i++) limiter.recordFailure({ account: "A@Example.com", ip: "1.2.3.4" });
    expect(limiter.isBlocked({ account: "a@example.com", ip: "2.2.2.2" })).toBe(true);
    expect(normaliseAccount("  A@Example.COM ")).toBe("a@example.com");
  });

  it("window is 15 minutes and the limit is 5", () => {
    expect(LOGIN_MAX_FAILURES).toBe(5);
    expect(LOGIN_WINDOW_MS).toBe(15 * 60 * 1000);
    expect(RATE_LIMIT_MESSAGE).toMatch(/15 minutes/);
  });

  it("client IP prefers the first X-Forwarded-For hop", () => {
    const headers = (map: Record<string, string>) => ({ get: (n: string) => map[n.toLowerCase()] ?? null });
    expect(clientIpFromHeaders(headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7");
    expect(clientIpFromHeaders(headers({ "x-real-ip": "203.0.113.8" }))).toBe("203.0.113.8");
    expect(clientIpFromHeaders(headers({}), "127.0.0.1")).toBe("127.0.0.1");
  });
});
