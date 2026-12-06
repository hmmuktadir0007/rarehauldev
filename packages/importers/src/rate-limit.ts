/**
 * Per-domain rate limiting — spec §8.1: maximum 1 request every
 * 3 seconds per domain, with exponential backoff on 429/503.
 *
 * The clock and the sleep function are injectable so tests can drive
 * time without waiting for real seconds. One limiter instance is
 * shared by the adapter's robots.txt fetch and its page fetches, so
 * both count against the same per-domain budget.
 */

export const MIN_REQUEST_INTERVAL_MS = 3000;

/** Backoff delay for the n-th retry (0-based): 3s, 6s, 12s. */
export function backoffDelayMs(attempt: number): number {
  return MIN_REQUEST_INTERVAL_MS * 2 ** Math.max(0, attempt);
}

export type Clock = () => number;
export type Sleeper = (ms: number) => Promise<void>;

const defaultSleep: Sleeper = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class DomainRateLimiter {
  private lastFetchAt = new Map<string, number>();

  constructor(
    private readonly now: Clock = () => Date.now(),
    private readonly sleep: Sleeper = defaultSleep,
  ) {}

  /**
   * Wait until at least MIN_REQUEST_INTERVAL_MS have passed since the
   * last fetch to this domain, then record this fetch. Returns the
   * milliseconds actually waited (0 when no wait was needed).
   */
  async waitForSlot(domain: string): Promise<number> {
    const last = this.lastFetchAt.get(domain.toLowerCase());
    let waited = 0;
    if (last !== undefined) {
      const wait = MIN_REQUEST_INTERVAL_MS - (this.now() - last);
      if (wait > 0) {
        await this.sleep(wait);
        waited = wait;
      }
    }
    this.lastFetchAt.set(domain.toLowerCase(), this.now());
    return waited;
  }

  /** For tests: pretend a fetch to this domain happened at `at`. */
  markFetched(domain: string, at?: number): void {
    this.lastFetchAt.set(domain.toLowerCase(), at ?? this.now());
  }
}
