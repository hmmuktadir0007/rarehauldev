/**
 * Store-credit ledger (Phase 8, spec §10). Phase 6 recorded store credit
 * as a note + amount on the return only; this is the real ledger:
 * every issue / use / refund is a row, and the running balance lives on
 * the customer row, moved ONLY by conditional updates — so a "use" can
 * never exceed the balance, even under concurrency (the update matches
 * zero rows and the call fails with the current balance named).
 *
 * Kinds: "issue" adds credit, "use" spends it, "refund" returns credit
 * to the customer (e.g. an order paid with credit is cancelled).
 * amountPaisa is always positive; the kind gives the direction.
 */
import { z } from "zod";
import { prisma } from "../prisma/client";
import type { Prisma } from "@prisma/client";
import type { Actor } from "./catalogue";

export type StoreCreditKind = "issue" | "use" | "refund";

export interface StoreCreditEntry {
  id: string;
  customerId: string;
  kind: StoreCreditKind;
  amountPaisa: number;
  balanceAfterPaisa: number;
  orderId: string | null;
  orderNumber: string | null;
  returnId: string | null;
  note: string | null;
  createdAt: Date;
}

const amountSchema = z.number().int().min(1, "Amount must be at least ৳0.01").max(100_000_000);

export async function getStoreCreditBalance(customerId: string): Promise<number> {
  const customer = await prisma.customer.findUnique({ where: { id: customerId }, select: { storeCreditBalancePaisa: true } });
  if (!customer) throw new Error(`Customer not found: ${customerId}`);
  return customer.storeCreditBalancePaisa;
}

export async function listStoreCreditLedger(customerId: string): Promise<StoreCreditEntry[]> {
  const rows = await prisma.storeCreditLedger.findMany({
    where: { customerId },
    include: { order: { select: { orderNumber: true } } },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return rows.map((r) => ({
    id: r.id,
    customerId: r.customerId,
    kind: r.kind as StoreCreditKind,
    amountPaisa: r.amountPaisa,
    balanceAfterPaisa: r.balanceAfterPaisa,
    orderId: r.orderId,
    orderNumber: r.order?.orderNumber ?? null,
    returnId: r.returnId,
    note: r.note,
    createdAt: r.createdAt,
  }));
}

type Tx = Prisma.TransactionClient;

interface CreditMoveOpts {
  orderId?: string | null;
  returnId?: string | null;
  note?: string;
  actor?: Actor;
}

/**
 * Move the balance inside an existing transaction (used by
 * orders.receiveReturn so the credit lands atomically with the return).
 */
export async function moveStoreCreditTx(
  tx: Tx,
  customerId: string,
  kind: StoreCreditKind,
  amountPaisa: number,
  opts: CreditMoveOpts = {},
): Promise<number> {
  const amount = amountSchema.parse(amountPaisa);
  const customer = await tx.customer.findUnique({ where: { id: customerId }, select: { id: true } });
  if (!customer) throw new Error(`Customer not found: ${customerId}`);
  if (kind === "use") {
    const res = await tx.customer.updateMany({
      where: { id: customerId, storeCreditBalancePaisa: { gte: amount } },
      data: { storeCreditBalancePaisa: { decrement: amount } },
    });
    if (res.count === 0) {
      const current = await tx.customer.findUnique({ where: { id: customerId }, select: { storeCreditBalancePaisa: true } });
      const balance = current?.storeCreditBalancePaisa ?? 0;
      throw new Error(
        `Store credit balance is only ৳${(balance / 100).toFixed(2)} — cannot use ৳${(amount / 100).toFixed(2)}`,
      );
    }
  } else {
    await tx.customer.update({
      where: { id: customerId },
      data: { storeCreditBalancePaisa: { increment: amount } },
    });
  }
  const after = await tx.customer.findUnique({ where: { id: customerId }, select: { storeCreditBalancePaisa: true } });
  const balanceAfter = after?.storeCreditBalancePaisa ?? 0;
  await tx.storeCreditLedger.create({
    data: {
      customerId,
      kind,
      amountPaisa: amount,
      balanceAfterPaisa: balanceAfter,
      orderId: opts.orderId ?? null,
      returnId: opts.returnId ?? null,
      note: opts.note ?? null,
      createdById: opts.actor?.id ?? null,
    },
  });
  return balanceAfter;
}

/** Issue credit to a customer (e.g. from a return). */
export async function issueStoreCredit(
  customerId: string,
  amountPaisa: number,
  opts: CreditMoveOpts = {},
): Promise<number> {
  return prisma.$transaction((tx) => moveStoreCreditTx(tx, customerId, "issue", amountPaisa, opts));
}

/**
 * Spend a customer's credit against an order. Fails when the amount
 * exceeds the balance — the caller must not proceed with the order.
 */
export async function useStoreCredit(
  customerId: string,
  amountPaisa: number,
  opts: CreditMoveOpts = {},
): Promise<number> {
  return prisma.$transaction((tx) => moveStoreCreditTx(tx, customerId, "use", amountPaisa, opts));
}

/** Return credit to a customer (e.g. an order paid with credit is cancelled). */
export async function refundStoreCredit(
  customerId: string,
  amountPaisa: number,
  opts: CreditMoveOpts = {},
): Promise<number> {
  return prisma.$transaction((tx) => moveStoreCreditTx(tx, customerId, "refund", amountPaisa, opts));
}
