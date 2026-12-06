/**
 * Tiny in-process TTL cache (robots.txt + fetched page bodies, spec §8.1:
 * a cache of at least 24 hours per URL).
 *
 * Deliberately in-process: a multi-instance deployment needs a shared
 * cache (Redis / DB) instead, or each instance re-fetches after a
 * restart — recorded in DECISIONS.md. The clock is injectable for tests.
 */

export type Clock = () => number;

export class TtlCache<T> {
  private entries = new Map<string, { value: T; expiresAt: number }>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: Clock = () => Date.now(),
  ) {}

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.now() > entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T): void {
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

/** 24 hours, in milliseconds (spec §8.1 minimum cache per URL). */
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
