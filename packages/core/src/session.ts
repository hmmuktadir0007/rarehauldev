/**
 * Session lifetimes — spec §14: idle timeout 60 minutes for admin (staff),
 * 30 days for customers. Auth.js has a single global `session.maxAge`, so
 * the per-account-type expiry is applied in the `jwt` callback: when a user
 * signs in, `token.exp` is set from this helper. The value is an absolute
 * expiry, not an idle timeout — a staff session does not extend on activity
 * (Auth.js `updateAge` is not used); staff sign in again after 60 minutes.
 */

export type AccountType = "staff" | "customer";

export const STAFF_SESSION_SECONDS = 60 * 60; // 60 minutes
export const CUSTOMER_SESSION_SECONDS = 30 * 24 * 60 * 60; // 30 days

export function sessionExpirySeconds(accountType: AccountType | string | undefined): number {
  return accountType === "customer" ? CUSTOMER_SESSION_SECONDS : STAFF_SESSION_SECONDS;
}

/** Absolute `exp` (seconds since epoch) for a session starting now. */
export function sessionExpiryEpochSeconds(
  accountType: AccountType | string | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): number {
  return nowSeconds + sessionExpirySeconds(accountType);
}
