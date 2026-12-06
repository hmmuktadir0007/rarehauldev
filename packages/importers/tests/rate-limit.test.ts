/**
 * Per-domain rate limiting — spec §8.1: max 1 request every 3 seconds
 * per domain, exponential backoff 3s/6s/12s on 429/503.
 */
import { describe, it, expect } from "vitest";
import { DomainRateLimiter, backoffDelayMs, MIN_REQUEST_INTERVAL_MS } from "../src/rate-limit";

describe("backoffDelayMs", () => {
  it("gives 3s, 6s, 12s for the first three retries", () => {
    expect(backoffDelayMs(0)).toBe(3000);
    expect(backoffDelayMs(1)).toBe(6000);
    expect(backoffDelayMs(2)).toBe(12000);
  });
});

describe("DomainRateLimiter", () => {
  function setup() {
    let now = 0;
    const sleeps: number[] = [];
    const limiter = new DomainRateLimiter(
      () => now,
      async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    );
    return { limiter, sleeps, advance: (ms: number) => { now += ms; }, now: () => now };
  }

  it("lets the first fetch through immediately", async () => {
    const { limiter, sleeps } = setup();
    expect(await limiter.waitForSlot("example.com")).toBe(0);
    expect(sleeps).toEqual([]);
  });

  it("waits the remainder of 3s for a second fetch to the same domain", async () => {
    const { limiter, sleeps, advance } = setup();
    await limiter.waitForSlot("example.com");
    advance(1000);
    expect(await limiter.waitForSlot("example.com")).toBe(2000);
    expect(sleeps).toEqual([2000]);
  });

  it("does not wait once 3s have passed", async () => {
    const { limiter, sleeps, advance } = setup();
    await limiter.waitForSlot("example.com");
    advance(3000);
    expect(await limiter.waitForSlot("example.com")).toBe(0);
    expect(sleeps).toEqual([]);
  });

  it("limits per domain independently", async () => {
    const { limiter, sleeps } = setup();
    await limiter.waitForSlot("a.com");
    expect(await limiter.waitForSlot("b.com")).toBe(0);
    expect(await limiter.waitForSlot("a.com")).toBe(MIN_REQUEST_INTERVAL_MS);
    expect(sleeps).toEqual([3000]);
  });

  it("treats domains case-insensitively", async () => {
    const { limiter, sleeps } = setup();
    await limiter.waitForSlot("Example.COM");
    expect(await limiter.waitForSlot("example.com")).toBe(3000);
    expect(sleeps).toEqual([3000]);
  });
});
