/**
 * Customer data export + deletion (Phase 8, spec §13/§14).
 *
 * Export: the customer's record, addresses, orders (with lines),
 * group and store-credit ledger, as one JSON document.
 *
 * Deletion: customers can ask for their data to be deleted. Orders are
 * financial records, so they are KEPT but unlinked from the customer
 * (customerId set to null, order data itself is the store's record of
 * the sale). The customer row itself is anonymised in place — email,
 * name, phone and addresses replaced with deletion markers — rather
 * than hard-deleted, so the unique-email index never collides with a
 * future account for the same address and the anonymisation itself is
 * auditable. Store-credit ledger rows are kept (they are financial
 * records) but the balance is zeroed first: a deleted customer cannot
 * keep spendable credit.
 */
import { prisma } from "../prisma/client";
import type { Prisma } from "@prisma/client";
import type { Actor } from "./catalogue";

export async function exportCustomerData(customerId: string): Promise<Record<string, unknown>> {
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    include: {
      group: { select: { name: true } },
      orders: {
        include: { lines: true },
        orderBy: { createdAt: "desc" },
      },
      creditLedger: { orderBy: { createdAt: "desc" } },
    },
  });
  if (!customer) throw new Error(`Customer not found: ${customerId}`);
  return {
    exportedAt: new Date().toISOString(),
    customer: {
      id: customer.id,
      email: customer.email,
      firstName: customer.firstName,
      lastName: customer.lastName,
      phone: customer.phone,
      group: customer.group?.name ?? null,
      addresses: customer.addresses,
      createdAt: customer.createdAt.toISOString(),
    },
    storeCreditBalancePaisa: customer.storeCreditBalancePaisa,
    storeCreditLedger: customer.creditLedger.map((l) => ({
      kind: l.kind,
      amountPaisa: l.amountPaisa,
      balanceAfterPaisa: l.balanceAfterPaisa,
      orderId: l.orderId,
      returnId: l.returnId,
      note: l.note,
      createdAt: l.createdAt.toISOString(),
    })),
    orders: customer.orders.map((o) => ({
      orderNumber: o.orderNumber,
      status: o.status,
      paymentStatus: o.paymentStatus,
      channel: o.channel,
      subtotalPaisa: o.subtotalPaisa,
      discountPaisa: o.discountPaisa,
      shippingPaisa: o.shippingPaisa,
      taxPaisa: o.taxPaisa,
      totalPaisa: o.totalPaisa,
      paymentMethod: o.paymentMethod,
      shippingAddress: o.shippingAddress,
      createdAt: o.createdAt.toISOString(),
      lines: o.lines.map((l) => ({
        productTitle: l.productTitle,
        sku: l.sku,
        size: l.size,
        colour: l.colour,
        quantity: l.quantity,
        unitPricePaisa: l.unitPricePaisa,
        discountPaisa: l.discountPaisa,
      })),
    })),
  };
}

/**
 * Anonymise a customer on request. Returns the new (anonymised) email
 * so the admin can confirm the outcome. Throws when the customer does
 * not exist or was already deleted.
 */
export async function deleteCustomerData(customerId: string, actor?: Actor): Promise<{ anonymisedEmail: string }> {
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) throw new Error(`Customer not found: ${customerId}`);
  if (customer.email.startsWith("deleted-")) {
    throw new Error("This customer's data was already deleted");
  }
  const anonymisedEmail = `deleted-${customer.id.slice(0, 8)}@deleted.invalid`;
  await prisma.$transaction(async (tx) => {
    if (customer.storeCreditBalancePaisa > 0) {
      await tx.storeCreditLedger.create({
        data: {
          customerId,
          kind: "use",
          amountPaisa: customer.storeCreditBalancePaisa,
          balanceAfterPaisa: 0,
          note: "Credit forfeited on data-deletion request",
          createdById: actor?.id ?? null,
        },
      });
    }
    await tx.customer.update({
      where: { id: customerId },
      data: {
        email: anonymisedEmail,
        firstName: null,
        lastName: null,
        phone: null,
        passwordHash: null,
        addresses: [] as unknown as Prisma.InputJsonValue,
        groupId: null,
        storeCreditBalancePaisa: 0,
      },
    });
    await tx.order.updateMany({ where: { customerId }, data: { customerId: null } });
  });
  if (actor) {
    const user = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
    if (user) {
      await prisma.auditLog.create({
        data: {
          userId: actor.id,
          action: "customer.delete_data",
          entity: "Customer",
          entityId: customerId,
          before: { email: customer.email } as unknown as Prisma.InputJsonValue,
          after: { email: anonymisedEmail } as unknown as Prisma.InputJsonValue,
        },
      });
    }
  }
  return { anonymisedEmail };
}
