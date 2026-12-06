/**
 * Login rate limiting — spec §14: 5 failures per 15 minutes per account
 * AND per IP, with CAPTCHA on repeated failures (no provider connected —
 * see the `security` settings key; this limiter is the enforced control).
 *
 * In-memory by design: one process, one map. A multi-instance deployment
 * needs a shared store (Redis) or the limits will not hold across
 * instances — recorded in DECISIONS.md. The limiter is pure (injectable
 * clock) so the rules are unit-testable without waiting 15 minutes.
 */

export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

export interface RateLimitAttempt {
  account: string; // normalised email, lower-cased + trimmed
  ip: string; // client IP as seen by the app (x-forwarded-for first hop)
}

interface Bucket {
  failures: number[];
}

export function normaliseAccount(email: string): string {
  return email.trim().toLowerCase();
}

/** Extract the client IP: first entry of X-Forwarded-For, else the direct peer. */
export function clientIpFromHeaders(headers: { get(name: string): string | null }, directIp?: string): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = headers.get("x-real-ip");
  if (realIp?.trim()) return realIp.trim();
  return directIp ?? "unknown";
}

export class LoginRateLimiter {
  private readonly accountBuckets = new Map<string, Bucket>();
  private readonly ipBuckets = new Map<string, Bucket>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  private prune(bucket: Bucket, now: number): void {
    const cutoff = now - LOGIN_WINDOW_MS;
    bucket.failures = bucket.failures.filter((t) => t > cutoff);
  }

  private bucketFor(map: Map<string, Bucket>, key: string): Bucket {
    let bucket = map.get(key);
    if (!bucket) {
      bucket = { failures: [] };
      map.set(key, bucket);
    }
    return bucket;
  }

  /** True when the account OR the IP has hit the limit in the window. */
  isBlocked(attempt: RateLimitAttempt): boolean {
    const now = this.now();
    const account = this.bucketFor(this.accountBuckets, normaliseAccount(attempt.account));
    const ip = this.bucketFor(this.ipBuckets, attempt.ip);
    this.prune(account, now);
    this.prune(ip, now);
    return account.failures.length >= LOGIN_MAX_FAILURES || ip.failures.length >= LOGIN_MAX_FAILURES;
  }

  /** Record a failed login against both the account and the IP. */
  recordFailure(attempt: RateLimitAttempt): void {
    const now = this.now();
    const account = this.bucketFor(this.accountBuckets, normaliseAccount(attempt.account));
    const ip = this.bucketFor(this.ipBuckets, attempt.ip);
    this.prune(account, now);
    this.prune(ip, now);
    account.failures.push(now);
    ip.failures.push(now);
  }

  /** A successful login clears the account's failures (the IP bucket keeps its history). */
  recordSuccess(attempt: RateLimitAttempt): void {
    this.accountBuckets.delete(normaliseAccount(attempt.account));
  }

  /** Failures counted for the account in the current window (0 when unblocked). */
  failuresFor(attempt: RateLimitAttempt): { account: number; ip: number } {
    const now = this.now();
    const account = this.bucketFor(this.accountBuckets, normaliseAccount(attempt.account));
    const ip = this.bucketFor(this.ipBuckets, attempt.ip);
    this.prune(account, now);
    this.prune(ip, now);
    return { account: account.failures.length, ip: ip.failures.length };
  }
}

/** Message shown to the user when the limit is hit — no hints about which key tripped. */
export const RATE_LIMIT_MESSAGE = "Too many failed login attempts. Try again in 15 minutes.";
