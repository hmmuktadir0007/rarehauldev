import { hasPermission } from "@ecommerce/core/rbac";
import { getStaffSettings } from "@ecommerce/db/settings";
import { listStaff, listCustomRoles } from "@ecommerce/db/staff";
import { auth } from "@/lib/auth";
import { saveStaffPolicyAction } from "@/lib/admin-settings";
import { SettingsSectionForm, type SettingsField } from "../SettingsSectionForm";
import { InviteStaffForm, StaffTable, CustomRolesManager } from "./StaffClient";

const POLICY_FIELDS: SettingsField[] = [
  { name: "enforce2faOwnerAdmin", label: "Enforce two-factor authentication for Owner and Admin roles", type: "checkbox", help: "This records the policy. No authenticator (TOTP) setup is built yet, so the flag is NOT enforced at sign-in — enforcing it without an authenticator would lock staff out. The setting is stored so the policy is visible and ready when authenticator setup lands." },
];

export default async function StaffSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const userId = (session?.user as unknown as { id?: string } | undefined)?.id ?? "";
  const canManage = hasPermission(role, "staff.manage");
  const [staff, roles, policy] = await Promise.all([listStaff(), listCustomRoles(), getStaffSettings()]);
  return (
    <div className="space-y-6">
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Staff &amp; permissions</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Staff accounts are managed by the Owner only (staff.manage). Invited staff sign in with a temporary
          password shared out of band — no invite email is sent yet.
        </p>
        {canManage ? (
          <div className="mt-4">
            <InviteStaffForm customRoles={roles} />
          </div>
        ) : (
          <p className="text-sm text-[var(--color-text-muted)] mt-4">Only the Owner can invite or change staff.</p>
        )}
      </div>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Staff accounts</h2>
        {canManage ? (
          <div className="mt-2">
            <StaffTable staff={staff} customRoles={roles} currentUserId={userId} />
          </div>
        ) : (
          <ul className="mt-3 space-y-2 text-sm">
            {staff.map((s) => (
              <li key={s.id} className="flex justify-between">
                <span>{s.email}</span>
                <span className="text-[var(--color-text-muted)]">{s.role}{s.customRoleName ? ` + ${s.customRoleName}` : ""}{s.isActive ? "" : " (deactivated)"}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Custom roles</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">A custom role adds permissions on top of a staff member’s built-in role. Permission checks run on the server.</p>
        {canManage ? (
          <div className="mt-2">
            <CustomRolesManager roles={roles} />
          </div>
        ) : (
          <ul className="mt-3 space-y-2 text-sm">
            {roles.map((r) => (
              <li key={r.id}>{r.name} — {r.permissions.join(", ") || "no permissions"}</li>
            ))}
            {roles.length === 0 && <li className="text-[var(--color-text-muted)]">No custom roles yet.</li>}
          </ul>
        )}
      </div>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Two-factor authentication</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          The store records whether staff have 2FA enabled, but there is no authenticator setup flow yet — staff
          cannot enrol a TOTP authenticator from the admin, and sign-in does not ask for a code. The toggle below
          records the enforcement policy for Owner/Admin roles; it does not block sign-in until the authenticator
          flow is built.
        </p>
        <div className="mt-4">
          <SettingsSectionForm fields={POLICY_FIELDS} initial={policy as unknown as Record<string, unknown>} save={saveStaffPolicyAction} disabled={!canManage} />
        </div>
      </div>
    </div>
  );
}
