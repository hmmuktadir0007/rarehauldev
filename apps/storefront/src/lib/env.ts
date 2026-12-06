/**
 * Environment validation (spec §2). The app refuses to start if a required
 * variable is missing and prints the missing variable name.
 * Called from instrumentation.ts (server start) — never from client code.
 */

export const REQUIRED_ENV_VARS = [
  "DATABASE_URL",
  "REDIS_URL",
  "NEXTAUTH_SECRET",
  "NEXTAUTH_URL",
] as const;

export function missingEnvVars(env: NodeJS.ProcessEnv = process.env): string[] {
  return REQUIRED_ENV_VARS.filter((name) => !env[name] || env[name]?.trim() === "");
}

/** Throws naming every missing required variable. */
export function validateEnv(env: NodeJS.ProcessEnv = process.env): void {
  const missing = missingEnvVars(env);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(", ")}. ` +
        `Copy .env.example to .env and fill them in. See README.md.`
    );
  }
  const secret = env.NEXTAUTH_SECRET ?? "";
  if (secret.length < 32 && process.env.NODE_ENV === "production") {
    throw new Error("NEXTAUTH_SECRET must be at least 32 characters in production.");
  }
}

/** Store settings that come from the environment (public, safe for client use). */
export function publicEnv() {
  return {
    storeName: process.env.STORE_NAME || "Rarehaul",
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000",
    currency: process.env.DEFAULT_CURRENCY || "BDT",
    timezone: process.env.DEFAULT_TIMEZONE || "Asia/Dhaka",
  };
}
