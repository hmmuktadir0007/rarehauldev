"use client";
/** Staff + custom roles forms (spec §4.2/§13). Owner-only (staff.manage). */
import { useState } from "react";
import { PERMISSIONS, ROLES } from "@ecommerce/core/rbac";
import {
  inviteStaffAction,
  setStaffActiveAction,
  updateStaffRoleAction,
  saveCustomRoleAction,
  deleteCustomRoleAction,
  setCustomRoleActiveAction,
} from "@/lib/admin-settings";
import type { StaffView, CustomRoleView } from "@ecommerce/db/staff";

type Result = { ok: boolean; errors?: string[]; message?: string };

function useFeedback() {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<Result>) {
    setBusy(true);
    setMessage(null);
    setError(null);
    const result = await fn();
    setBusy(false);
    if (result.ok) setMessage(result.message ?? "Saved");
    else setError(result.errors?.join(" ") ?? "Save failed.");
  }
  return { message, error, busy, run };
}

function Feedback({ message, error }: { message: string | null; error: string | null }) {
  if (message) return <p role="status" className="text-sm text-[#007D48]">{message}</p>;
  if (error) return <p role="alert" className="text-sm text-[#D30005]">{error}</p>;
  return null;
}

export function InviteStaffForm({ customRoles }: { customRoles: CustomRoleView[] }) {
  const fb = useFeedback();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("Support");
  const [customRoleId, setCustomRoleId] = useState("");
  const [tempPassword, setTempPassword] = useState("");
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        await fb.run(() =>
          inviteStaffAction({ email, name: name || null, role, customRoleId: customRoleId || null, tempPassword }),
        );
        setEmail("");
        setName("");
        setTempPassword("");
      }}
      className="space-y-3"
    >
      <div className="grid sm:grid-cols-2 gap-3">
        <div>
          <label htmlFor="invite-email" className="block text-sm font-semibold">Email</label>
          <input id="invite-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} disabled={fb.busy} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white" />
        </div>
        <div>
          <label htmlFor="invite-name" className="block text-sm font-semibold">Name</label>
          <input id="invite-name" value={name} onChange={(e) => setName(e.target.value)} disabled={fb.busy} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white" />
        </div>
        <div>
          <label htmlFor="invite-role" className="block text-sm font-semibold">Built-in role</label>
          <select id="invite-role" value={role} onChange={(e) => setRole(e.target.value)} disabled={fb.busy} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white">
            {ROLES.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="invite-custom" className="block text-sm font-semibold">Custom role (optional, adds permissions)</label>
          <select id="invite-custom" value={customRoleId} onChange={(e) => setCustomRoleId(e.target.value)} disabled={fb.busy} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white">
            <option value="">None</option>
            {customRoles.filter((r) => r.isActive).map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="invite-pass" className="block text-sm font-semibold">Temporary password</label>
          <input id="invite-pass" type="password" required minLength={10} value={tempPassword} onChange={(e) => setTempPassword(e.target.value)} disabled={fb.busy} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white" />
          <p className="text-sm text-[var(--color-text-muted)] mt-1">At least 10 characters. No invite email is sent yet — share this password with them out of band and ask them to change it on first sign-in.</p>
        </div>
      </div>
      <Feedback message={fb.message} error={fb.error} />
      <button type="submit" disabled={fb.busy} className="btn">{fb.busy ? "Inviting…" : "Invite staff"}</button>
    </form>
  );
}

export function StaffTable({ staff, customRoles, currentUserId }: { staff: StaffView[]; customRoles: CustomRoleView[]; currentUserId: string }) {
  const fb = useFeedback();
  return (
    <div>
      <Feedback message={fb.message} error={fb.error} />
      {staff.length === 0 ? (
        <p className="text-sm text-[var(--color-text-muted)]">No staff accounts yet.</p>
      ) : (
        <ul className="space-y-3 mt-3">
          {staff.map((s) => (
            <li key={s.id} className="border border-[#E5E5E5] rounded p-3 text-sm">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <span className="font-semibold">{s.email}</span>
                  {s.name ? ` — ${s.name}` : ""}{" "}
                  <span className="text-[var(--color-text-muted)]">({s.role}{s.customRoleName ? ` + ${s.customRoleName}` : ""})</span>{" "}
                  {s.twoFactorEnabled && <span className="text-xs bg-[#F5F5F5] rounded-full px-2 py-0.5">2FA on</span>}{" "}
                  {!s.isActive && <span className="text-xs bg-[#F5F5F5] rounded-full px-2 py-0.5">Deactivated</span>}
                  {s.id === currentUserId && <span className="text-xs bg-[#F5F5F5] rounded-full px-2 py-0.5">You</span>}
                </div>
                <div className="flex gap-2 items-center flex-wrap">
                  <label className="sr-only" htmlFor={`staff-role-${s.id}`}>Role for {s.email}</label>
                  <select
                    id={`staff-role-${s.id}`}
                    value={s.role}
                    disabled={fb.busy}
                    onChange={(e) => fb.run(() => updateStaffRoleAction(s.id, { role: e.target.value }))}
                    className="border border-[#E5E5E5] rounded px-2 py-1 bg-white"
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </select>
                  <label className="sr-only" htmlFor={`staff-custom-${s.id}`}>Custom role for {s.email}</label>
                  <select
                    id={`staff-custom-${s.id}`}
                    value={s.customRoleId ?? ""}
                    disabled={fb.busy}
                    onChange={(e) => fb.run(() => updateStaffRoleAction(s.id, { customRoleId: e.target.value || null }))}
                    className="border border-[#E5E5E5] rounded px-2 py-1 bg-white"
                  >
                    <option value="">No custom role</option>
                    {customRoles.filter((r) => r.isActive).map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={fb.busy || s.id === currentUserId}
                    title={s.id === currentUserId ? "You cannot deactivate your own account" : undefined}
                    className="btn btn--secondary !py-1 !px-3"
                    onClick={() => fb.run(() => setStaffActiveAction(s.id, !s.isActive))}
                  >
                    {s.isActive ? "Deactivate" : "Reactivate"}
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function CustomRolesManager({ roles }: { roles: CustomRoleView[] }) {
  const fb = useFeedback();
  const [name, setName] = useState("");
  const [permissions, setPermissions] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  return (
    <div>
      <Feedback message={fb.message} error={fb.error} />
      {roles.length === 0 ? (
        <p className="text-sm text-[var(--color-text-muted)]">No custom roles yet.</p>
      ) : (
        <ul className="space-y-3 mt-3">
          {roles.map((r) => (
            <li key={r.id} className="border border-[#E5E5E5] rounded p-3 text-sm">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <span className="font-semibold">{r.name}</span>{" "}
                  {!r.isActive && <span className="text-xs bg-[#F5F5F5] rounded-full px-2 py-0.5">Deactivated</span>}
                  <span className="text-[var(--color-text-muted)]"> — {r.userCount} staff · {r.permissions.length} permission{r.permissions.length === 1 ? "" : "s"}</span>
                  <p className="text-[var(--color-text-muted)] mt-1">{r.permissions.join(", ") || "No permissions"}</p>
                </div>
                <div className="flex gap-2">
                  <button type="button" disabled={fb.busy} className="btn btn--secondary !py-1 !px-3" onClick={() => fb.run(() => setCustomRoleActiveAction(r.id, !r.isActive))}>
                    {r.isActive ? "Deactivate" : "Activate"}
                  </button>
                  {confirmDelete === r.id ? (
                    <span className="flex gap-2 items-center">
                      <span>Delete “{r.name}”?</span>
                      <button type="button" disabled={fb.busy} className="btn !py-1 !px-3" onClick={() => { setConfirmDelete(null); fb.run(() => deleteCustomRoleAction(r.id)); }}>Yes, delete</button>
                      <button type="button" disabled={fb.busy} className="btn btn--secondary !py-1 !px-3" onClick={() => setConfirmDelete(null)}>Cancel</button>
                    </span>
                  ) : (
                    <button type="button" disabled={fb.busy} className="btn btn--secondary !py-1 !px-3" onClick={() => setConfirmDelete(r.id)}>Delete</button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      <form
        className="mt-6 border-t border-[#E5E5E5] pt-4"
        onSubmit={async (e) => {
          e.preventDefault();
          await fb.run(() => saveCustomRoleAction(null, { name, permissions }));
          setName("");
          setPermissions([]);
        }}
      >
        <h3 className="font-bold">Create a custom role</h3>
        <label htmlFor="role-name" className="block text-sm font-semibold mt-3">Role name</label>
        <input id="role-name" value={name} onChange={(e) => setName(e.target.value)} required className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white" />
        <fieldset className="mt-3">
          <legend className="text-sm font-semibold">Permissions</legend>
          <div className="grid sm:grid-cols-2 gap-2 mt-2">
            {PERMISSIONS.map((p) => (
              <label key={p} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={permissions.includes(p)}
                  disabled={fb.busy}
                  onChange={(e) =>
                    setPermissions((prev) => (e.target.checked ? [...prev, p] : prev.filter((x) => x !== p)))
                  }
                />
                {p}
              </label>
            ))}
          </div>
        </fieldset>
        <button type="submit" disabled={fb.busy} className="btn mt-4">{fb.busy ? "Creating…" : "Create role"}</button>
      </form>
    </div>
  );
}
