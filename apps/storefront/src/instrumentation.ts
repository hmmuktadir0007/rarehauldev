// Runs once when the server starts (dev and production). Refuses to start
// when required environment variables are missing (spec §2).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { validateEnv } = await import("./lib/env");
    validateEnv();
  }
}
