/**
 * Customer groups (Phase 8, spec §11/§13) + admin customer lookup.
 * The Discounts workstream stored `customerGroup` (default "all") but
 * built no management UI; this is the minimal management layer so the
 * discount condition is usable: create / rename / deactivate groups,
 * assign a customer to a group, and list customers with their group,
 * order count and lifetime spend.
 */
import { z } from "zod";
import { prisma } from "../prisma/client";
import type { Prisma } from "@prisma/client";
import type { Actor } from "./catalogue";
import { getStoreCreditBalance, listStoreCreditLedger, type StoreCreditEntry } from "./store-credit";

export interface CustomerGroupView {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
  customerCount: number;
}

export async function listCustomerGroups(): Promise<CustomerGroupView[]> {
  const rows = await prisma.customerGroup.findMany({
    include: { _count: { select: { customers: true } } },
    orderBy: { name: "asc" },
  });
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    isActive: r.isActive,
    customerCount: r._count.customers,
  }));
}

const groupInputSchema = z.object({
  name: z.string().trim().min(1, "Group name is required").max(100),
  description: z.string().max(500).optional().nullable(),
});

async function writeGroupAudit(actor: Actor | undefined, action: string, groupId: string, before: unknown, after: unknown) {
  if (!actor) return;
  const user = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!user) return;
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action,
      entity: "CustomerGroup",
      entityId: groupId,
      before: (before ?? null) as unknown as Prisma.InputJsonValue,
      after: (after ?? null) as unknown as Prisma.InputJsonValue,
    },
  });
}

export async function createCustomerGroup(input: unknown, actor?: Actor): Promise<CustomerGroupView> {
  const parsed = groupInputSchema.parse(input);
  const clash = await prisma.customerGroup.findFirst({
    where: { name: { equals: parsed.name, mode: "insensitive" } },
  });
  if (clash) throw new Error(`A customer group named "${parsed.name}" already exists`);
  const row = await prisma.customerGroup.create({
    data: { name: parsed.name, description: parsed.description ?? null },
  });
  await writeGroupAudit(actor, "customer_group.create", row.id, null, { name: row.name });
  return { id: row.id, name: row.name, description: row.description, isActive: row.isActive, customerCount: 0 };
}

export async function updateCustomerGroup(id: string, input: unknown, actor?: Actor): Promise<CustomerGroupView> {
  const parsed = groupInputSchema.parse(input);
  const existing = await prisma.customerGroup.findUnique({ where: { id }, include: { _count: { select: { customers: true } } } });
  if (!existing) throw new Error(`Customer group not found: ${id}`);
  if (parsed.name.toLowerCase() !== existing.name.toLowerCase()) {
    const clash = await prisma.customerGroup.findFirst({
      where: { name: { equals: parsed.name, mode: "insensitive" } },
    });
    if (clash) throw new Error(`A customer group named "${parsed.name}" already exists`);
  }
  const row = await prisma.customerGroup.update({
    where: { id },
    data: { name: parsed.name, description: parsed.description ?? null },
  });
  await writeGroupAudit(actor, "customer_group.update", id, { name: existing.name }, { name: row.name });
  return { id: row.id, name: row.name, description: row.description, isActive: row.isActive, customerCount: existing._count.customers };
}

export async function setCustomerGroupActive(id: string, isActive: boolean, actor?: Actor): Promise<CustomerGroupView> {
  const existing = await prisma.customerGroup.findUnique({ where: { id }, include: { _count: { select: { customers: true } } } });
  if (!existing) throw new Error(`Customer group not found: ${id}`);
  const row = await prisma.customerGroup.update({ where: { id }, data: { isActive } });
  await writeGroupAudit(actor, "customer_group.update", id, { isActive: existing.isActive }, { isActive });
  return { id: row.id, name: row.name, description: row.description, isActive: row.isActive, customerCount: existing._count.customers };
}

/** Assign a customer to a group (null removes them). Group must be active. */
export async function assignCustomerToGroup(customerId: string, groupId: string | null, actor?: Actor): Promise<void> {
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) throw new Error(`Customer not found: ${customerId}`);
  if (groupId) {
    const group = await prisma.customerGroup.findUnique({ where: { id: groupId } });
    if (!group) throw new Error(`Customer group not found: ${groupId}`);
    if (!group.isActive) throw new Error(`Customer group "${group.name}" is deactivated`);
  }
  await prisma.customer.update({ where: { id: customerId }, data: { groupId } });
  if (actor) {
    const user = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
    if (user) {
      await prisma.auditLog.create({
        data: {
          userId: actor.id,
          action: "customer.update",
          entity: "Customer",
          entityId: customerId,
          before: { groupId: customer.groupId } as unknown as Prisma.InputJsonValue,
          after: { groupId } as unknown as Prisma.InputJsonValue,
        },
      });
    }
  }
}

/* ------------------------------------------------------------------ */
/* Admin customer list + detail                                        */
/* ------------------------------------------------------------------ */

export interface AdminCustomerRow {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  groupId: string | null;
  groupName: string | null;
  orders: number;
  totalSpentPaisa: number;
  createdAt: Date;
}

export async function listAdminCustomers(input: {
  search?: string;
  groupId?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ items: AdminCustomerRow[]; total: number; page: number; pages: number }> {
  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 25));
  const where: Prisma.CustomerWhereInput = {};
  if (input.search) {
    const q = input.search.trim();
    where.OR = [
      { email: { contains: q, mode: "insensitive" } },
      { firstName: { contains: q, mode: "insensitive" } },
      { lastName: { contains: q, mode: "insensitive" } },
      { phone: { contains: q } },
    ];
  }
  if (input.groupId) where.groupId = input.groupId;
  const [rows, total] = await Promise.all([
    prisma.customer.findMany({
      where,
      include: {
        group: { select: { name: true } },
        orders: { where: { status: { not: "cancelled" } }, select: { totalPaisa: true } },
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.customer.count({ where }),
  ]);
  return {
    items: rows.map((r) => ({
      id: r.id,
      email: r.email,
      firstName: r.firstName,
      lastName: r.lastName,
      phone: r.phone,
      groupId: r.groupId,
      groupName: r.group?.name ?? null,
      orders: r.orders.length,
      totalSpentPaisa: r.orders.reduce((n, o) => n + o.totalPaisa, 0),
      createdAt: r.createdAt,
    })),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export interface AdminCustomerDetail {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  groupId: string | null;
  groupName: string | null;
  addresses: unknown;
  storeCreditBalancePaisa: number;
  creditLedger: StoreCreditEntry[];
  orders: Array<{ id: string; orderNumber: string; totalPaisa: number; status: string; paymentStatus: string; createdAt: Date }>;
  createdAt: Date;
}

export async function getAdminCustomerDetail(id: string): Promise<AdminCustomerDetail | null> {
  const customer = await prisma.customer.findUnique({
    where: { id },
    include: {
      group: { select: { name: true } },
      orders: {
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, orderNumber: true, totalPaisa: true, status: true, paymentStatus: true, createdAt: true },
      },
    },
  });
  if (!customer) return null;
  const [balance, ledger] = await Promise.all([
    getStoreCreditBalance(id),
    listStoreCreditLedger(id),
  ]);
  return {
    id: customer.id,
    email: customer.email,
    firstName: customer.firstName,
    lastName: customer.lastName,
    phone: customer.phone,
    groupId: customer.groupId,
    groupName: customer.group?.name ?? null,
    addresses: customer.addresses,
    storeCreditBalancePaisa: balance,
    creditLedger: ledger,
    orders: customer.orders.map((o) => ({ ...o, status: String(o.status), paymentStatus: String(o.paymentStatus) })),
    createdAt: customer.createdAt,
  };
}
