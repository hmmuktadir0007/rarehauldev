/** Shared auth gate for /api/admin/* routes (spec §4.2). */
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { hasPermission, type Permission } from "@ecommerce/core/rbac";
import { getEffectivePermissions } from "@ecommerce/db/staff";

async function userCan(userId: string, role: string, permission: Permission): Promise<boolean> {
  if (hasPermission(role as never, permission)) return true;
  // Custom roles (Settings → Staff) add permissions on top of the
  // built-in role (Phase 8, spec §4.2).
  const effective = await getEffectivePermissions(userId).catch(() => [] as Permission[]);
  return effective.includes(permission);
}

export async function requireAdmin(permission: Permission) {
  const session = await auth();
  const user = session?.user as unknown as { id?: string; role?: string; name?: string } | undefined;
  if (!session?.user || !user?.role || !user?.id || !(await userCan(user.id, user.role, permission))) {
    return { error: NextResponse.json({ error: "Not authorised" }, { status: 403 }) } as const;
  }
  return { actor: { id: user.id, name: user.name }, session } as const;
}

/**
 * Same gate, but distinguishes the two failures the way the Phase 5
 * import routes report them: 401 when there is no signed-in user,
 * 403 when the signed-in role lacks the permission.
 */
export async function requireAdminStatus(permission: Permission) {
  const session = await auth();
  const user = session?.user as unknown as { id?: string; role?: string; name?: string; email?: string } | undefined;
  if (!session?.user || !user?.role || !user?.id) {
    return { error: NextResponse.json({ error: "Sign in required" }, { status: 401 }) } as const;
  }
  if (!(await userCan(user.id, user.role, permission))) {
    return { error: NextResponse.json({ error: "You do not have permission to do that" }, { status: 403 }) } as const;
  }
  return { actor: { id: user.id, email: user.email ?? "", role: user.role }, session } as const;
}

export async function readJson(req: Request): Promise<Record<string, unknown> | { error: string }> {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Expected a JSON object body" };
    return body;
  } catch {
    return { error: "Request body is not valid JSON" };
  }
}
