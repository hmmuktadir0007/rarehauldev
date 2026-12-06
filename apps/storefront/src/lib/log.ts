/**
 * Server-side error logging (spec §14): error messages can embed customer
 * input (a zod error quotes the offending value — a phone number, an
 * email), so every logged error goes through `redactPii` first. Only the
 * message is logged, never a raw request body or a full error object.
 */
import { redactPii } from "@ecommerce/core/log-mask";

export function logError(context: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(context, redactPii(message));
}
