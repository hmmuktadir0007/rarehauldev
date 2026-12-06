/**
 * Process-wide login rate limiter (spec §14). One instance per server
 * process — see packages/core/src/rate-limit.ts for the rules and the
 * multi-instance caveat (a shared Redis store is needed if the app ever
 * runs on more than one instance).
 */
import { LoginRateLimiter } from "@ecommerce/core/rate-limit";

export const loginRateLimiter = new LoginRateLimiter();
