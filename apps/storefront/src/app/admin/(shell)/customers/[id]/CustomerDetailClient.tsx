"use client";
/** Customer detail actions: group assignment, store-credit moves,
 *  data export / deletion (Phase 8, spec §10/§11/§14). */
import { useState } from "react";
import {
  assignCustomerGroupAction,
  issueStoreCreditAction,
  useStoreCreditAction,
  refundStoreCreditAction,
  deleteCustomerDataAction,
} from "@/lib/admin-settings";
import { toPaisa } from "@ecommerce/core/money";
import type { CustomerGroupView } from "@ecommerce/db/customer-groups";

type Result = { ok: boolean; errors?: string[]; message?: string };

export function CustomerDetailActions({
  customerId,
  groupId,
  groups,
  canEdit,
  exportUrl,
}: {
  customerId: string;
  groupId: string | null;
  groups: CustomerGroupView[];
  canEdit: boolean;
  exportUrl: string;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function run(fn: () => Promise<Result>) {
    setBusy(true);
    setMessage(null);
    setError(null);
    const result = await fn();
    setBusy(false);
    if (result.ok) setMessage(result.message ?? "Saved");
    else setError(result.errors?.join(" ") ?? "Save failed.");
  }

  function creditPayload() {
    try {
      return { amountPaisa: toPaisa(amount), note: note || undefined };
    } catch {
      return null;
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h3 className="font-bold">Customer group</h3>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">Discounts can target this group instead of all customers.</p>
        <div className="flex gap-2 mt-3">
          <label className="sr-only" htmlFor="cust-group-select">Customer group</label>
          <select
            id="cust-group-select"
            value={groupId ?? ""}
            disabled={!canEdit || busy}
            onChange={(e) => run(() => assignCustomerGroupAction(customerId, e.target.value || null))}
            className="border border-[#E5E5E5] rounded px-3 py-2 bg-white"
          >
            <option value="">No group (all customers)</option>
            {groups.filter((g) => g.isActive).map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <h3 className="font-bold">Store credit</h3>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">Issue, spend or refund credit. Spending can never exceed the balance.</p>
        <div className="flex gap-2 mt-3 flex-wrap">
          <label className="sr-only" htmlFor="credit-amount">Amount in taka</label>
          <input id="credit-amount" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount (৳)" inputMode="decimal" disabled={!canEdit || busy} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white w-36" />
          <label className="sr-only" htmlFor="credit-note">Note</label>
          <input id="credit-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" disabled={!canEdit || busy} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white flex-1" />
        </div>
        <div className="flex gap-2 mt-3 flex-wrap">
          <button type="button" disabled={!canEdit || busy} className="btn !py-2" onClick={() => { const p = creditPayload(); if (!p) { setError("Enter an amount in taka, e.g. 500"); return; } run(() => issueStoreCreditAction(customerId, p)); }}>Issue credit</button>
          <button type="button" disabled={!canEdit || busy} className="btn btn--secondary !py-2" onClick={() => { const p = creditPayload(); if (!p) { setError("Enter an amount in taka, e.g. 500"); return; } run(() => useStoreCreditAction(customerId, p)); }}>Use credit</button>
          <button type="button" disabled={!canEdit || busy} className="btn btn--secondary !py-2" onClick={() => { const p = creditPayload(); if (!p) { setError("Enter an amount in taka, e.g. 500"); return; } run(() => refundStoreCreditAction(customerId, p)); }}>Refund credit</button>
        </div>
      </div>

      {message && <p role="status" className="text-sm text-[#007D48]">{message}</p>}
      {error && <p role="alert" className="text-sm text-[#D30005]">{error}</p>}

      <div>
        <h3 className="font-bold">Customer data</h3>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Export returns the customer, addresses, orders and credit ledger as JSON. Deletion anonymises the
          customer and unlinks their orders (kept as financial records); the credit balance is forfeited.
        </p>
        <div className="flex gap-2 mt-3 flex-wrap">
          <a href={exportUrl} className="btn btn--secondary !py-2">Export customer data (JSON)</a>
          {confirmDelete ? (
            <span className="flex gap-2 items-center text-sm">
              <span>Delete this customer’s data?</span>
              <button type="button" disabled={busy} className="btn !py-2" onClick={() => { setConfirmDelete(false); run(() => deleteCustomerDataAction(customerId)); }}>Yes, delete</button>
              <button type="button" disabled={busy} className="btn btn--secondary !py-2" onClick={() => setConfirmDelete(false)}>Cancel</button>
            </span>
          ) : (
            <button type="button" disabled={!canEdit || busy} className="btn btn--secondary !py-2" onClick={() => setConfirmDelete(true)}>Delete customer data</button>
          )}
        </div>
      </div>
    </div>
  );
}
