"use client";
/**
 * Attribute mapping dictionary (spec §8.5): source attribute values
 * mapped to store option values. Unmapped values are flagged on the
 * review screen, never guessed. Uniqueness is adapter + source
 * attribute + source value — saving the same triple updates the store
 * value instead of creating a duplicate row.
 */
import { useState } from "react";
import { ADAPTERS, adapterLabel } from "@/lib/source-import-ui";

interface Mapping {
  id: string;
  adapterId: string;
  sourceAttribute: string;
  sourceValue: string;
  storeValue: string;
}

export default function MappingsEditor({
  initialMappings,
  prefill,
  canRun,
}: {
  initialMappings: Mapping[];
  prefill: { adapterId: string; sourceAttribute: string; sourceValue: string };
  canRun: boolean;
}) {
  const [mappings, setMappings] = useState(initialMappings);
  const [adapterId, setAdapterId] = useState(prefill.adapterId || "global");
  const [sourceAttribute, setSourceAttribute] = useState(prefill.sourceAttribute);
  const [sourceValue, setSourceValue] = useState(prefill.sourceValue);
  const [storeValue, setStoreValue] = useState("");
  const [filterAdapter, setFilterAdapter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function refresh() {
    const res = await fetch("/api/admin/sources/mappings");
    if (res.ok) {
      const data = await res.json();
      setMappings(data.mappings);
    }
  }

  async function save() {
    setError(null);
    setNotice(null);
    if (!sourceAttribute.trim() || !sourceValue.trim() || !storeValue.trim()) {
      setError("Source attribute, source value and store value are all required.");
      return;
    }
    setBusy("save");
    const res = await fetch("/api/admin/sources/mappings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ adapterId, sourceAttribute, sourceValue, storeValue }),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    setBusy(null);
    if (!res.ok) {
      setError(String(json.error ?? "Could not save the mapping."));
      return;
    }
    setNotice("Mapping saved.");
    setStoreValue("");
    await refresh();
  }

  async function remove(id: string, label: string) {
    if (!window.confirm(`Delete the mapping "${label}"? Imported items will show that value as unmapped again.`)) return;
    setBusy(`delete-${id}`);
    const res = await fetch(`/api/admin/sources/mappings/${id}`, { method: "DELETE" });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    setBusy(null);
    if (!res.ok) setError(String(json.error ?? "Could not delete the mapping."));
    else {
      setNotice("Mapping deleted.");
      await refresh();
    }
  }

  const shown = mappings.filter((m) => !filterAdapter || m.adapterId === filterAdapter);

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 text-sm">{error}</div>
      )}
      {notice && (
        <div role="status" className="bg-[#007D48]/5 border border-[#007D48] rounded p-3 text-sm">{notice}</div>
      )}

      {canRun && (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
          <h2 className="font-bold">Add a mapping</h2>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">
            Uniqueness rule: one store value per adapter + source attribute + source value. Saving the same
            triple again updates the store value. An adapter-specific mapping beats the global one for that adapter.
          </p>
          <div className="grid md:grid-cols-2 gap-4 mt-4">
            <label className="block text-sm">
              <span className="font-semibold block mb-1">Adapter</span>
              <select value={adapterId} onChange={(e) => setAdapterId(e.target.value)} className="w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white">
                <option value="global">Global (all adapters)</option>
                {ADAPTERS.map((a) => (
                  <option key={a.id} value={a.id}>{a.label}</option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              <span className="font-semibold block mb-1">Source attribute (e.g. Colour)</span>
              <input value={sourceAttribute} onChange={(e) => setSourceAttribute(e.target.value)} className="w-full border border-[#E5E5E5] rounded px-3 py-2" placeholder="Colour" />
            </label>
            <label className="block text-sm">
              <span className="font-semibold block mb-1">Source value</span>
              <input value={sourceValue} onChange={(e) => setSourceValue(e.target.value)} className="w-full border border-[#E5E5E5] rounded px-3 py-2" placeholder="Navy Blue" />
            </label>
            <label className="block text-sm">
              <span className="font-semibold block mb-1">Store value</span>
              <input value={storeValue} onChange={(e) => setStoreValue(e.target.value)} className="w-full border border-[#E5E5E5] rounded px-3 py-2" placeholder="Navy" />
            </label>
          </div>
          <button type="button" className="btn mt-4 !py-2" disabled={busy === "save"} onClick={save}>
            {busy === "save" ? "Saving…" : "Save mapping"}
          </button>
        </div>
      )}

      <div className="bg-white border border-[#E5E5E5] rounded-lg overflow-x-auto">
        <div className="flex items-center gap-3 p-4 border-b border-[#E5E5E5] flex-wrap">
          <h2 className="font-bold">Mappings ({shown.length})</h2>
          <select value={filterAdapter} onChange={(e) => setFilterAdapter(e.target.value)} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white text-sm ml-auto">
            <option value="">All adapters</option>
            <option value="global">Global</option>
            {ADAPTERS.map((a) => (
              <option key={a.id} value={a.id}>{a.label}</option>
            ))}
          </select>
        </div>
        {shown.length === 0 ? (
          <p className="p-5 text-sm text-[var(--color-text-muted)]">No mappings yet. Add one above — or from the review screen when an unmapped value is flagged.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                <th className="p-3">Adapter</th>
                <th className="p-3">Source attribute</th>
                <th className="p-3">Source value</th>
                <th className="p-3">Store value</th>
                {canRun && <th className="p-3">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((m) => (
                <tr key={m.id} className="border-b border-[#E5E5E5] last:border-0">
                  <td className="p-3">{m.adapterId === "global" ? "Global" : adapterLabel(m.adapterId)}</td>
                  <td className="p-3">{m.sourceAttribute}</td>
                  <td className="p-3">{m.sourceValue}</td>
                  <td className="p-3 font-semibold">{m.storeValue}</td>
                  {canRun && (
                    <td className="p-3">
                      <button
                        type="button"
                        className="underline text-[#D30005]"
                        disabled={busy === `delete-${m.id}`}
                        onClick={() => remove(m.id, `${m.sourceAttribute}: ${m.sourceValue} → ${m.storeValue}`)}
                      >
                        Delete
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
