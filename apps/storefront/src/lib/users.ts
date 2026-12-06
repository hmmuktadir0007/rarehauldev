/**
 * User lookup for sign-in (Phase 2, extended Phase 3). Prisma staff users
 * first, storefront customers second, seed users as the fallback so login
 * keeps working when no DB is configured. A DB probe that times out never
 * blocks sign-in.
 */
import "server-only";
import { prisma } from "@ecommerce/db/client";
import { users as seedUsers, type SeedUser } from "./server-catalog";

export type AccountType = "staff" | "customer";

/** A sign-in identity: a staff User, a seed user, or a storefront Customer. */
export type AuthUser = SeedUser & { accountType: AccountType };

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("user lookup timeout")), ms)),
  ]);
}

export async function findUserByEmail(email: string): Promise<AuthUser | null> {
  const lower = email.toLowerCase();
  try {
    const dbUser = await withTimeout(
      prisma.user.findUnique({ where: { email: lower } }),
      2000
    );
    if (dbUser) {
      return {
        id: dbUser.id,
        email: dbUser.email,
        name: dbUser.name ?? "",
        role: dbUser.role as SeedUser["role"],
        passwordHash: dbUser.passwordHash ?? "",
        accountType: "staff",
      };
    }
  } catch {
    /* DB unreachable or timed out: fall through to customers, then seed users */
  }
  try {
    const customer = await withTimeout(
      prisma.customer.findFirst({ where: { email: { equals: lower, mode: "insensitive" } } }),
      2000
    );
    if (customer) {
      const name = [customer.firstName, customer.lastName].filter(Boolean).join(" ");
      return {
        id: customer.id,
        email: customer.email,
        name,
        role: "Customer",
        // Null for guest-checkout customers: authorize() rejects those.
        passwordHash: customer.passwordHash ?? "",
        accountType: "customer",
      };
    }
  } catch {
    /* DB unreachable or timed out: fall through to seed users */
  }
  const seed = seedUsers.find((u) => u.email.toLowerCase() === lower);
  return seed ? { ...seed, accountType: "staff" } : null;
}
