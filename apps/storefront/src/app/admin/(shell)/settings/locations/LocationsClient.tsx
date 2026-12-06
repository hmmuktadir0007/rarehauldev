"use client";
/** Locations manager (spec §13): add, rename, activate/deactivate. */
import { useState } from "react";
import { saveLocationAction, setLocationActiveAction } from "@/lib/admin-settings";
import type { LocationView } from "@ecommerce/db/settings";

function Feedback({ message, error }: { message: string | null; error: string | null }) {
  if (message) return <p role="status" className="text-sm text-[#007D48]">{message}</p>;
  if (error) return <p role="alert" className="text-sm text-[#D30005]">{error}</p>;
  return null;
}

export function LocationsManager({ locations, canEdit }: { locations: LocationView[]; canEdit: boolean }) {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [editing, setEditing] = useState<Record<string, { name: string; address: string }>>({});

  async function run(fn: () => Promise<{ ok: boolean; errors?: string[]; message?: string }>) {
    setBusy(true);
    setMessage(null);
    setError(null);
    const result = await fn();
    setBusy(false);
    if (result.ok) setMessage(result.message ?? "Saved");
    else setError(result.errors?.join(" ") ?? "Save failed.");
  }

  return (
    <div>
      {locations.length === 0 ? (
        <p className="text-sm text-[var(--color-text-muted)]">No stock locations yet.</p>
      ) : (
        <ul className="space-y-3">
          {locations.map((loc) => {
            const edit = editing[loc.id];
            return (
              <li key={loc.id} className="border border-[#E5E5E5] rounded p-3 text-sm">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <span className="font-semibold">{loc.name}</span>{" "}
                    {loc.isDefault && <span className="text-xs bg-[#F5F5F5] rounded-full px-2 py-0.5">Default</span>}{" "}
                    {!loc.isActive && <span className="text-xs bg-[#F5F5F5] rounded-full px-2 py-0.5">Deactivated</span>}
                    <span className="text-[var(--color-text-muted)]"> — {loc.variantCount} variant{loc.variantCount === 1 ? "" : "s"} stocked</span>
                    {loc.address && <p className="text-[var(--color-text-muted)]">{loc.address}</p>}
                  </div>
                  {canEdit && (
                    <div className="flex gap-2">
                      <button type="button" disabled={busy} className="btn btn--secondary !py-1 !px-3" onClick={() => setEditing((e) => ({ ...e, [loc.id]: { name: loc.name, address: loc.address ?? "" } }))}>
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busy || (loc.isDefault && loc.isActive)}
                        title={loc.isDefault ? "The default location cannot be deactivated" : undefined}
                        className="btn btn--secondary !py-1 !px-3"
                        onClick={() => run(() => setLocationActiveAction(loc.id, !loc.isActive))}
                      >
                        {loc.isActive ? "Deactivate" : "Activate"}
                      </button>
                    </div>
                  )}
                </div>
                {edit && canEdit && (
                  <form
                    className="mt-3 flex gap-2 flex-wrap"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      await run(() => saveLocationAction(loc.id, { name: edit.name, address: edit.address || null }));
                      setEditing((prev) => {
                        const next = { ...prev };
                        delete next[loc.id];
                        return next;
                      });
                    }}
                  >
                    <label className="sr-only" htmlFor={`loc-name-${loc.id}`}>Location name</label>
                    <input id={`loc-name-${loc.id}`} value={edit.name} onChange={(e) => setEditing((prev) => ({ ...prev, [loc.id]: { ...edit, name: e.target.value } }))} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white" />
                    <label className="sr-only" htmlFor={`loc-addr-${loc.id}`}>Address</label>
                    <input id={`loc-addr-${loc.id}`} value={edit.address} placeholder="Address" onChange={(e) => setEditing((prev) => ({ ...prev, [loc.id]: { ...edit, address: e.target.value } }))} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white flex-1" />
                    <button type="submit" disabled={busy} className="btn !py-2">Save</button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Feedback message={message} error={error} />
      {canEdit && (
        <form
          className="mt-6 border-t border-[#E5E5E5] pt-4"
          onSubmit={async (e) => {
            e.preventDefault();
            await run(() => saveLocationAction(null, { name, address: address || null }));
            setName("");
            setAddress("");
          }}
        >
          <h3 className="font-bold">Add a location</h3>
          <div className="flex gap-2 mt-3 flex-wrap">
            <label className="sr-only" htmlFor="loc-new-name">Location name</label>
            <input id="loc-new-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Location name" required className="border border-[#E5E5E5] rounded px-3 py-2 bg-white" />
            <label className="sr-only" htmlFor="loc-new-addr">Address</label>
            <input id="loc-new-addr" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Address (optional)" className="border border-[#E5E5E5] rounded px-3 py-2 bg-white flex-1" />
            <button type="submit" disabled={busy} className="btn !py-2">Add location</button>
          </div>
        </form>
      )}
    </div>
  );
}
