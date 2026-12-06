"use server";
/**
 * Customer return request action (spec §10). The signed-in customer
 * requests a return on one of their own delivered orders; the service
 * in lib/customers.ts validates ownership and quantities.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { CustomerValidationError, requestCustomerReturn } from "./customers";
import { requireAccount } from "./account-guard";

const schema = z.object({
  lines: z
    .array(z.object({ orderLineId: z.string().min(1), quantity: z.number().int().min(1) }))
    .min(1, "Select at least one item to return"),
  reason: z.string().trim().min(1, "A return reason is required").max(500),
});

export async function requestCustomerReturnAction(
  orderId: string,
  input: { lines: Array<{ orderLineId: string; quantity: number }>; reason: string }
): Promise<{ ok: boolean; errors?: string[]; message?: string }> {
  const account = await requireAccount();
  if (account.accountType !== "customer") {
    return { ok: false, errors: ["Sign in as a customer to request a return."] };
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => i.message) };
  }
  try {
    await requestCustomerReturn(account.id, orderId, parsed.data);
    revalidatePath(`/account/orders/${orderId}`);
    return { ok: true, message: "Return requested — we will confirm it by email once it is received." };
  } catch (e) {
    if (e instanceof CustomerValidationError) return { ok: false, errors: [e.message] };
    return { ok: false, errors: [e instanceof Error ? e.message : "Something went wrong. Please try again."] };
  }
}
