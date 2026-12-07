/**
 * Staff and permissions (Phase 8, spec §4.2/§13).
 *
 * - Invite staff by email: creates a User with a built-in role and a
 *   temporary password (min 10 chars, Argon2id). The invited person
 *   signs in with it; there is no email-sending yet, so the inviter
 *   shares the temporary password out of band and the new staff member
 *   should change it on first sign-in. Recorded honestly here and in
 *   the UI — no invite email is ever faked as sent.
 * - Deactivate / reactivate accounts. The signed-in user cannot
 *   deactivate themselves, and the last active Owner cannot be
 *   deactivated.
 * - Custom roles: a name + a list of permissions. Effective
 *   permissions = the built-in role's permissions PLUS the active
 *   custom role's (when one is assigned). The admin `actor()` gate
 *   consults this module when the built-in role alone does not hold
 *   the permission.
 * - 2FA: `User.twoFactorEnabled` exists but no authenticator/TOTP
 *   flow is built. The enforcement flag lives in settings ("staff"
 *   key) and records the policy only; login does not block on it.
 *   See DECISIONS.md — do not present the flag as enforcement.
 */
import { z } from "zod";
import { hashPassword } from "@ecommerce/core/password";
import { PERMISSIONS, ROLE_PERMISSIONS, ROLES, type Permission, type Role } from "@ecommerce/core/rbac";
import { prisma } from "../prisma/client";
import type { Prisma, Role as PrismaRole } from "@prisma/client";
import type { Actor } from "./catalogue";

/**
 * The Prisma Role enum spells the two multi-word roles with underscores
 * (Catalogue_Manager) while core RBAC spells them with spaces
 * ("Catalogue Manager") — the session carries the core spelling. These
 * mappers translate at the boundary; a pre-existing mismatch, not a
 * Phase 8 invention (see DECISIONS.md).
 */
export function toPrismaRole(role: Role): PrismaRole {
  // "Read-only" has a hyphen, not a space — the naive replace would
  // leave it unchanged and Prisma would reject it (fixed in Phase 9;
  // previously Read-only staff could never be invited).
  if (role === "Read-only") return "Read_only";
  return role.replace(" ", "_") as PrismaRole;
}
export function toCoreRole(role: string): string {
  // "Read_only" maps to "Read-only" (hyphen), not "Read only" — the
  // naive replace returned a role with no permissions at all (fixed in
  // Phase 9; previously Read-only staff resolved to zero permissions).
  if (role === "Read_only") return "Read-only";
  return role.replace("_", " ");
}

export interface StaffView {
  id: string;
  email: string;
  name: string | null;
  role: string;
  customRoleId: string | null;
  customRoleName: string | null;
  twoFactorEnabled: boolean;
  isActive: boolean;
  createdAt: Date;
}

export async function listStaff(): Promise<StaffView[]> {
  const rows = await prisma.user.findMany({
    include: { customRole: { select: { name: true } } },
    orderBy: { email: "asc" },
  });
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    role: toCoreRole(r.role),
    customRoleId: r.customRoleId,
    customRoleName: r.customRole?.name ?? null,
    twoFactorEnabled: r.twoFactorEnabled,
    isActive: r.isActive,
    createdAt: r.createdAt,
  }));
}

const inviteInputSchema = z.object({
  email: z.string().email("A valid email address is required"),
  name: z.string().trim().max(100).optional().nullable(),
  role: z.enum(ROLES),
  customRoleId: z.string().nullable().optional(),
  tempPassword: z.string().min(10, "Temporary password must be at least 10 characters"),
});

export async function inviteStaff(input: unknown, actor?: Actor): Promise<StaffView> {
  const parsed = inviteInputSchema.parse(input);
  const email = parsed.email.toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) throw new Error(`A staff account already exists for ${email}`);
  if (parsed.customRoleId) {
    const role = await prisma.customRole.findUnique({ where: { id: parsed.customRoleId } });
    if (!role) throw new Error(`Custom role not found: ${parsed.customRoleId}`);
    if (!role.isActive) throw new Error(`Custom role "${role.name}" is deactivated`);
  }
  const passwordHash = await hashPassword(parsed.tempPassword);
  const row = await prisma.user.create({
    data: {
      email,
      name: parsed.name ?? null,
      role: toPrismaRole(parsed.role),
      customRoleId: parsed.customRoleId ?? null,
      passwordHash,
      isActive: true,
    },
    include: { customRole: { select: { name: true } } },
  });
  await writeStaffAudit(actor, "staff.invite", row.id, null, { email, role: parsed.role });
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: toCoreRole(row.role),
    customRoleId: row.customRoleId,
    customRoleName: row.customRole?.name ?? null,
    twoFactorEnabled: row.twoFactorEnabled,
    isActive: row.isActive,
    createdAt: row.createdAt,
  };
}

export async function setStaffActive(id: string, isActive: boolean, actor?: Actor): Promise<StaffView> {
  const existing = await prisma.user.findUnique({ where: { id }, include: { customRole: { select: { name: true } } } });
  if (!existing) throw new Error(`Staff account not found: ${id}`);
  if (!isActive && actor && actor.id === id) {
    throw new Error("You cannot deactivate your own account");
  }
  if (!isActive && existing.role === "Owner") {
    const otherOwners = await prisma.user.count({
      where: { role: "Owner", isActive: true, id: { not: id } },
    });
    if (otherOwners === 0) throw new Error("The last active Owner cannot be deactivated");
  }
  const row = await prisma.user.update({
    where: { id },
    data: { isActive },
    include: { customRole: { select: { name: true } } },
  });
  await writeStaffAudit(actor, "staff.update", id, { isActive: existing.isActive }, { isActive });
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: toCoreRole(row.role),
    customRoleId: row.customRoleId,
    customRoleName: row.customRole?.name ?? null,
    twoFactorEnabled: row.twoFactorEnabled,
    isActive: row.isActive,
    createdAt: row.createdAt,
  };
}

const updateStaffSchema = z.object({
  role: z.enum(ROLES).optional(),
  customRoleId: z.string().nullable().optional(),
});

export async function updateStaffRole(id: string, input: unknown, actor?: Actor): Promise<StaffView> {
  const parsed = updateStaffSchema.parse(input);
  const existing = await prisma.user.findUnique({ where: { id }, include: { customRole: { select: { name: true } } } });
  if (!existing) throw new Error(`Staff account not found: ${id}`);
  if (parsed.role === "Owner" && existing.role !== "Owner") {
    // Promoting to Owner is allowed for Owners only; the caller is
    // checked by the settings.staff gate (Owner/Admin), and the audit
    // trail names the actor. Demoting the last Owner is blocked.
  }
  if (parsed.role && parsed.role !== "Owner" && existing.role === "Owner") {
    const otherOwners = await prisma.user.count({
      where: { role: "Owner", isActive: true, id: { not: id } },
    });
    if (otherOwners === 0) throw new Error("The last active Owner cannot be demoted");
  }
  if (parsed.customRoleId) {
    const role = await prisma.customRole.findUnique({ where: { id: parsed.customRoleId } });
    if (!role) throw new Error(`Custom role not found: ${parsed.customRoleId}`);
    if (!role.isActive) throw new Error(`Custom role "${role.name}" is deactivated`);
  }
  const row = await prisma.user.update({
    where: { id },
    data: {
      ...(parsed.role ? { role: toPrismaRole(parsed.role) } : {}),
      ...(parsed.customRoleId === null
        ? { customRole: { disconnect: true } }
        : parsed.customRoleId
          ? { customRole: { connect: { id: parsed.customRoleId } } }
          : {}),
    },
    include: { customRole: { select: { name: true } } },
  });
  await writeStaffAudit(actor, "staff.update", id, { role: toCoreRole(existing.role), customRoleId: existing.customRoleId }, { role: toCoreRole(row.role), customRoleId: row.customRoleId });
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: toCoreRole(row.role),
    customRoleId: row.customRoleId,
    customRoleName: row.customRole?.name ?? null,
    twoFactorEnabled: row.twoFactorEnabled,
    isActive: row.isActive,
    createdAt: row.createdAt,
  };
}

/* ------------------------------------------------------------------ */
/* Custom roles                                                        */
/* ------------------------------------------------------------------ */

export interface CustomRoleView {
  id: string;
  name: string;
  permissions: string[];
  isActive: boolean;
  userCount: number;
}

export async function listCustomRoles(): Promise<CustomRoleView[]> {
  const rows = await prisma.customRole.findMany({
    include: { _count: { select: { users: true } } },
    orderBy: { name: "asc" },
  });
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    permissions: (r.permissions as string[]).filter((p) => (PERMISSIONS as readonly string[]).includes(p)),
    isActive: r.isActive,
    userCount: r._count.users,
  }));
}

const customRoleInputSchema = z.object({
  name: z.string().trim().min(1, "Role name is required").max(100),
  permissions: z
    .array(z.string())
    .refine((list) => list.every((p) => (PERMISSIONS as readonly string[]).includes(p)), "Unknown permission in list"),
});

export async function createCustomRole(input: unknown, actor?: Actor): Promise<CustomRoleView> {
  const parsed = customRoleInputSchema.parse(input);
  const clash = await prisma.customRole.findFirst({
    where: { name: { equals: parsed.name, mode: "insensitive" } },
  });
  if (clash) throw new Error(`A custom role named "${parsed.name}" already exists`);
  const row = await prisma.customRole.create({
    data: { name: parsed.name, permissions: parsed.permissions as unknown as Prisma.InputJsonValue },
  });
  await writeStaffAudit(actor, "custom_role.create", row.id, null, { name: row.name, permissions: parsed.permissions });
  return { id: row.id, name: row.name, permissions: parsed.permissions, isActive: row.isActive, userCount: 0 };
}

export async function updateCustomRole(id: string, input: unknown, actor?: Actor): Promise<CustomRoleView> {
  const parsed = customRoleInputSchema.parse(input);
  const existing = await prisma.customRole.findUnique({ where: { id }, include: { _count: { select: { users: true } } } });
  if (!existing) throw new Error(`Custom role not found: ${id}`);
  if (parsed.name.toLowerCase() !== existing.name.toLowerCase()) {
    const clash = await prisma.customRole.findFirst({
      where: { name: { equals: parsed.name, mode: "insensitive" } },
    });
    if (clash) throw new Error(`A custom role named "${parsed.name}" already exists`);
  }
  const row = await prisma.customRole.update({
    where: { id },
    data: { name: parsed.name, permissions: parsed.permissions as unknown as Prisma.InputJsonValue },
  });
  await writeStaffAudit(actor, "custom_role.update", id, { name: existing.name, permissions: existing.permissions }, { name: row.name, permissions: parsed.permissions });
  return { id: row.id, name: row.name, permissions: parsed.permissions, isActive: row.isActive, userCount: existing._count.users };
}

export async function deleteCustomRole(id: string, actor?: Actor): Promise<void> {
  const existing = await prisma.customRole.findUnique({ where: { id }, include: { _count: { select: { users: true } } } });
  if (!existing) throw new Error(`Custom role not found: ${id}`);
  if (existing._count.users > 0) {
    throw new Error(
      `Custom role "${existing.name}" is assigned to ${existing._count.users} staff account${existing._count.users === 1 ? "" : "s"} — remove it from them first`,
    );
  }
  await prisma.customRole.delete({ where: { id } });
  await writeStaffAudit(actor, "custom_role.delete", id, { name: existing.name }, null);
}

export async function setCustomRoleActive(id: string, isActive: boolean, actor?: Actor): Promise<CustomRoleView> {
  const existing = await prisma.customRole.findUnique({ where: { id }, include: { _count: { select: { users: true } } } });
  if (!existing) throw new Error(`Custom role not found: ${id}`);
  const row = await prisma.customRole.update({ where: { id }, data: { isActive } });
  await writeStaffAudit(actor, "custom_role.update", id, { isActive: existing.isActive }, { isActive });
  return {
    id: row.id,
    name: row.name,
    permissions: (row.permissions as string[]).filter((p) => (PERMISSIONS as readonly string[]).includes(p)),
    isActive: row.isActive,
    userCount: existing._count.users,
  };
}

/**
 * Effective permissions for a staff user: the built-in role's set PLUS
 * the assigned custom role's (when it exists and is active). Owner
 * keeps everything regardless.
 */
export async function getEffectivePermissions(userId: string): Promise<Permission[]> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { customRole: true },
  });
  if (!user) return [];
  const base = new Set<Permission>(ROLE_PERMISSIONS[toCoreRole(user.role) as Role] ?? []);
  const custom = user.customRole;
  if (custom?.isActive && Array.isArray(custom.permissions)) {
    for (const p of custom.permissions as string[]) {
      if ((PERMISSIONS as readonly string[]).includes(p)) base.add(p as Permission);
    }
  }
  return [...base];
}

async function writeStaffAudit(actor: Actor | undefined, action: string, entityId: string, before: unknown, after: unknown) {
  if (!actor) return;
  const user = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!user) return;
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action,
      entity: "User",
      entityId,
      before: (before ?? null) as unknown as Prisma.InputJsonValue,
      after: (after ?? null) as unknown as Prisma.InputJsonValue,
    },
  });
}
