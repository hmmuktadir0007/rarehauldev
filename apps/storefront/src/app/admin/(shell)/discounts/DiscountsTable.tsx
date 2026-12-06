"use client";
/**
 * Discounts table (spec §11/§4.1): status, type, usage, dates.
 * Enable/disable inline; delete asks for confirmation repeating the
 * discount name and is blocked by the server while orders used it.
 */
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatDhaka } from "@ecommerce/core/time";
import { setDiscountActiveAction, deleteDiscountAction } from "@/lib/admin-discounts";

export interface DiscountRow {
  id: string;
  code: string | null;
  name: string;
  type: string;
  scope: string;
  isAutomatic: boolean;
  isActive: boolean;
  startsAt: string | null;
  endsAt: string | null;
  usageLimitTotal: number | null;
  usageCount: number;
  orderCount: number;
  createdAt: string;
}

const TYPE_LABELS: Record<string, string> = {
  percentage: "Percentage off",
  fixed: "Fixed amount off",
  free_shipping: "Free shipping",
  buy_x_get_y: "Buy X get Y",
};

function statusOf(d: DiscountRow, now: number): { label: string; tone: string } {
  if (!d.isActive) return { label: "Disabled", tone: "text-[var(--color-text-muted)]" };
  if (d.startsAt && new Date(d.startsAt).getTime() > now) return { label: "Scheduled", tone: "text-[#1151FF]" };
  if (d.endsAt && new Date(d.endsAt).getTime() < now) return { label: "Expired", tone: "text-[#D30005]" };
  return { label: "Active", tone: "text-[#007D48]" };
}

export default function DiscountsTable({ discounts }: { discounts: DiscountRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<DiscountRow | null>(null);
  const now = Date.now();

  async function toggle(d: DiscountRow) {
    setBusy(d.id);
    setError(null);
    const result = await setDiscountActiveAction(d.id, !d.isActive);
    setBusy(null);
    if (!result.ok) {
      setError(result.errors?.join(" ") ?? "Could not update the discount.");
      return;
    }
    router.refresh();
  }

  async function remove(d: DiscountRow) {
    setBusy(d.id);
    setError(null);
    const result = await deleteDiscountAction(d.id);
    setBusy(null);
    setConfirmDelete(null);
    if (!result.ok) {
      setError(result.errors?.join(" ") ?? "Could not delete the discount.");
      return;
    }
    router.refresh();
  }

  return (
    <div className="mt-6">
      {error && (
        <div role="alert" className="border border-[#D30005] bg-[#FDECEA] p-4 text-sm mb-4">
          <p className="font-semibold text-[#D30005]">{error}</p>
        </div>
      )}
      <div className="bg-white border border-[#E5E5E5] rounded-lg overflow-x-auto">
        <table className="w-full text-sm min-w-[760px]">
          <thead>
            <tr className="text-left border-b border-[#E5E5E5] text-[var(--color-text-muted)]">
              <th className="px-4 py-3 font-semibold">Discount</th>
              <th className="px-4 py-3 font-semibold">Type</th>
              <th className="px-4 py-3 font-semibold">Status</th>
              <th className="px-4 py-3 font-semibold">Usage</th>
              <th className="px-4 py-3 font-semibold">Dates (Dhaka)</th>
              <th className="px-4 py-3 font-semibold text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {discounts.map((d) => {
              const status = statusOf(d, now);
              return (
                <tr key={d.id} className="border-b border-[#F5F5F5] last:border-0">
                  <td className="px-4 py-3">
                    <Link href={`/admin/discounts/${d.id}`} className="font-bold hover:underline">
                      {d.code ?? d.name}
                    </Link>
                    <span className="block text-xs text-[var(--color-text-muted)]">
                      {d.isAutomatic ? "Automatic" : `Code · ${d.name}`}
                      {d.scope !== "order" ? ` · ${d.scope}` : ""}
                    </span>
                  </td>
                  <td className="px-4 py-3">{TYPE_LABELS[d.type] ?? d.type}</td>
                  <td className={`px-4 py-3 font-semibold ${status.tone}`}>{status.label}</td>
                  <td className="px-4 py-3">
                    {d.usageCount}
                    {d.usageLimitTotal != null ? ` / ${d.usageLimitTotal}` : ""}
                    {d.usageCount > 0 && (
                      <Link href={`/admin/discounts/${d.id}/usage`} className="block text-xs underline">View usage</Link>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {d.startsAt ? formatDhaka(d.startsAt) : "—"}
                    <span className="block text-[var(--color-text-muted)]">to {d.endsAt ? formatDhaka(d.endsAt) : "no end"}</span>
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <Link href={`/admin/discounts/${d.id}`} className="underline mr-3">Edit</Link>
                    <button
                      type="button"
                      disabled={busy === d.id}
                      onClick={() => void toggle(d)}
                      className="underline mr-3 disabled:opacity-50"
                    >
                      {d.isActive ? "Disable" : "Enable"}
                    </button>
                    <button
                      type="button"
                      disabled={busy === d.id}
                      onClick={() => setConfirmDelete(d)}
                      className="underline text-[#D30005] disabled:opacity-50"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {confirmDelete && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50" role="dialog" aria-modal="true" aria-label="Confirm delete">
          <div className="bg-white rounded-lg p-6 max-w-md w-full">
            <h2 className="font-bold text-lg">Delete discount “{confirmDelete.code ?? confirmDelete.name}”?</h2>
            <p className="text-sm text-[var(--color-text-muted)] mt-2">
              This cannot be undone. {confirmDelete.usageCount > 0
                ? `This discount has been used on ${confirmDelete.usageCount} order${confirmDelete.usageCount === 1 ? "" : "s"}, so deletion will be blocked — disable it instead.`
                : "It has never been used, so it will be deleted permanently."}
            </p>
            <div className="flex justify-end gap-3 mt-5">
              <button type="button" className="btn btn--secondary" onClick={() => setConfirmDelete(null)}>Cancel</button>
              <button type="button" className="btn !bg-[#D30005]" disabled={busy === confirmDelete.id} onClick={() => void remove(confirmDelete)}>
                {busy === confirmDelete.id ? "Deleting…" : "Delete discount"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
