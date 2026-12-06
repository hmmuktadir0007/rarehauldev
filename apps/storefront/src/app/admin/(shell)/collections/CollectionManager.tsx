"use client";
/**
 * Collection manager (Phase 2): create/edit manual + automated collections,
 * rule builder (field / operator / value, ALL or ANY), matched-product
 * preview evaluated live in the browser with the same core matcher the
 * storefront uses.
 */
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { matchesCollectionRules, type RuleCondition, type RuleField, type RuleOp, type StructuredRules } from "@ecommerce/core/collections";
import { deleteCollectionAction, saveCollection } from "@/lib/admin-actions";

export interface CollectionRow {
  id: string;
  title: string;
  handle: string;
  kind: "manual" | "automated";
  rules: StructuredRules | Record<string, unknown> | null;
  productIds: string[];
  productCount: number;
}

export interface PickerProduct {
  id: string;
  title: string;
  handle: string;
  tags: string[];
  minPricePaisa: number;
  hasCompareAt: boolean;
  category: string | null;
  brand: string | null;
  productType: string | null;
  gender: string | null;
  status: string;
}

const FIELDS: Array<{ field: RuleField; label: string; type: "text" | "number" | "boolean" | "select"; options?: string[] }> = [
  { field: "tag", label: "Tag", type: "text" },
  { field: "price", label: "Price (paisa)", type: "number" },
  { field: "compare_at_present", label: "On sale", type: "boolean" },
  { field: "category", label: "Category", type: "text" },
  { field: "brand", label: "Brand", type: "text" },
  { field: "product_type", label: "Product type", type: "text" },
  { field: "gender", label: "Gender", type: "select", options: ["men", "women", "unisex", "kids"] },
  { field: "status", label: "Status", type: "select", options: ["active", "draft", "archived"] },
];

const OPS: Record<string, RuleOp[]> = {
  tag: ["equals", "not_equals", "contains"],
  price: ["lt", "lte", "gt", "gte", "equals"],
  compare_at_present: ["equals"],
  category: ["equals", "not_equals"],
  brand: ["equals", "not_equals", "contains"],
  product_type: ["equals", "not_equals"],
  gender: ["equals", "not_equals"],
  status: ["equals", "not_equals"],
};

function rulesToConditions(rules: CollectionRow["rules"]): RuleCondition[] {
  if (!rules) return [];
  if (Array.isArray((rules as StructuredRules).all)) return (rules as StructuredRules).all!;
  if (Array.isArray((rules as StructuredRules).any)) return (rules as StructuredRules).any!;
  const out: RuleCondition[] = [];
  for (const [key, value] of Object.entries(rules as Record<string, unknown>)) {
    if (key === "tag" && typeof value === "string") out.push({ field: "tag", op: "equals", value });
    else if (key === "compare_at_present" && typeof value === "boolean") out.push({ field: "compare_at_present", op: "equals", value });
    else if (key === "price_lt" && typeof value === "number") out.push({ field: "price", op: "lt", value });
    else if (key === "price_gt" && typeof value === "number") out.push({ field: "price", op: "gt", value });
  }
  return out;
}

export default function CollectionManager({ collections, products }: { collections: CollectionRow[]; products: PickerProduct[] }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [handle, setHandle] = useState("");
  const [kind, setKind] = useState<"manual" | "automated">("manual");
  const [mode, setMode] = useState<"all" | "any">("all");
  const [conditions, setConditions] = useState<RuleCondition[]>([{ field: "tag", op: "equals", value: "sale" }]);
  const [picked, setPicked] = useState<string[]>([]);
  const [editing, setEditing] = useState<CollectionRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<CollectionRow | null>(null);

  const matched = useMemo(() => {
    if (kind !== "automated") return [];
    const rules: StructuredRules = { [mode]: conditions };
    return products.filter((p) => matchesCollectionRules(p, rules));
  }, [kind, mode, conditions, products]);

  const startEdit = (c: CollectionRow) => {
    setEditing(c);
    setTitle(c.title);
    setHandle(c.handle);
    setKind(c.kind);
    setPicked(c.productIds);
    const conds = rulesToConditions(c.rules);
    setConditions(conds.length > 0 ? conds : [{ field: "tag", op: "equals", value: "sale" }]);
    setMode(Array.isArray((c.rules as StructuredRules | null)?.any) ? "any" : "all");
  };

  const resetForm = () => {
    setEditing(null);
    setTitle("");
    setHandle("");
    setKind("manual");
    setMode("all");
    setConditions([{ field: "tag", op: "equals", value: "sale" }]);
    setPicked([]);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const res = await saveCollection({
      id: editing?.id,
      title: title.trim(),
      handle: handle.trim() || undefined,
      kind,
      rules: kind === "automated" ? { [mode]: conditions } : undefined,
      productIds: kind === "manual" ? picked : undefined,
    });
    setBusy(false);
    if (res.ok) {
      setNotice(res.message ?? "Collection saved.");
      resetForm();
      router.refresh();
    } else {
      setError((res.errors ?? ["Save failed."]).join(" "));
    }
  };

  const doDelete = async () => {
    if (!confirmDelete) return;
    const row = confirmDelete;
    setConfirmDelete(null);
    setBusy(true);
    const res = await deleteCollectionAction(row.id);
    setBusy(false);
    if (res.ok) {
      setNotice(res.message ?? "Collection deleted.");
      router.refresh();
    } else {
      setError((res.errors ?? ["Delete failed."]).join(" "));
    }
  };

  return (
    <div className="mt-6 space-y-6">
      {error && <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 text-sm">{error}</div>}
      {notice && <div role="status" className="bg-[#007D48]/5 border border-[#007D48] rounded p-3 text-sm">{notice}</div>}

      <form onSubmit={submit} className="bg-white border border-[#E5E5E5] rounded-lg p-5 space-y-4 max-w-3xl">
        <h2 className="font-bold">{editing ? `Edit “${editing.title}”` : "Add collection"}</h2>
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="col-title" className="font-semibold text-sm">Title *</label>
            <input id="col-title" value={title} onChange={(e) => setTitle(e.target.value)} required className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
          </div>
          <div>
            <label htmlFor="col-handle" className="font-semibold text-sm">Handle</label>
            <input id="col-handle" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="Auto from title" className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
          </div>
        </div>
        <fieldset>
          <legend className="font-semibold text-sm">Type</legend>
          <div className="flex gap-4 mt-1">
            <label className="flex items-center gap-2 text-sm"><input type="radio" name="col-kind" checked={kind === "manual"} onChange={() => setKind("manual")} /> Manual — hand-picked products</label>
            <label className="flex items-center gap-2 text-sm"><input type="radio" name="col-kind" checked={kind === "automated"} onChange={() => setKind("automated")} /> Automated — matches by rules</label>
          </div>
        </fieldset>

        {kind === "manual" ? (
          <fieldset>
            <legend className="font-semibold text-sm">Products ({picked.length} picked)</legend>
            {products.length === 0 ? (
              <p className="text-sm text-[var(--color-text-muted)] mt-1">No products yet.</p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-2 mt-2 max-h-64 overflow-y-auto">
                {products.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-sm border border-[#E5E5E5] rounded px-3 py-2">
                    <input type="checkbox" checked={picked.includes(p.id)}
                      onChange={(e) => setPicked((prev) => e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id))} />
                    <span className="truncate">{p.title}</span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        ) : (
          <fieldset>
            <legend className="font-semibold text-sm">Rules</legend>
            <label className="flex items-center gap-2 text-sm mt-2">
              Match
              <select value={mode} onChange={(e) => setMode(e.target.value as "all" | "any")} className="border border-[#E5E5E5] rounded px-2 py-1 bg-white">
                <option value="all">ALL of these (AND)</option>
                <option value="any">ANY of these (OR)</option>
              </select>
            </label>
            <div className="space-y-2 mt-3">
              {conditions.map((c, i) => {
                const def = FIELDS.find((f) => f.field === c.field)!;
                return (
                  <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2 items-center">
                    <select value={c.field} aria-label="Rule field"
                      onChange={(e) => {
                        const field = e.target.value as RuleField;
                        setConditions((prev) => prev.map((x, j) => (j === i ? { field, op: OPS[field][0], value: field === "price" ? 200000 : field === "compare_at_present" ? true : "" } : x)));
                      }}
                      className="border border-[#E5E5E5] rounded px-2 py-1.5 bg-white text-sm">
                      {FIELDS.map((f) => <option key={f.field} value={f.field}>{f.label}</option>)}
                    </select>
                    <select value={c.op} aria-label="Rule operator"
                      onChange={(e) => setConditions((prev) => prev.map((x, j) => (j === i ? { ...x, op: e.target.value as RuleOp } : x)))}
                      className="border border-[#E5E5E5] rounded px-2 py-1.5 bg-white text-sm">
                      {OPS[c.field].map((op) => <option key={op} value={op}>{op.replace("_", " ")}</option>)}
                    </select>
                    {def.type === "boolean" ? (
                      <select value={String(c.value)} aria-label="Rule value"
                        onChange={(e) => setConditions((prev) => prev.map((x, j) => (j === i ? { ...x, value: e.target.value === "true" } : x)))}
                        className="border border-[#E5E5E5] rounded px-2 py-1.5 bg-white text-sm">
                        <option value="true">true</option>
                        <option value="false">false</option>
                      </select>
                    ) : def.type === "select" ? (
                      <select value={String(c.value)} aria-label="Rule value"
                        onChange={(e) => setConditions((prev) => prev.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                        className="border border-[#E5E5E5] rounded px-2 py-1.5 bg-white text-sm">
                        {def.options!.map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    ) : (
                      <input value={String(c.value)} aria-label="Rule value" type={def.type === "number" ? "number" : "text"}
                        onChange={(e) => setConditions((prev) => prev.map((x, j) => (j === i ? { ...x, value: def.type === "number" ? Number(e.target.value) : e.target.value } : x)))}
                        className="border border-[#E5E5E5] rounded px-2 py-1.5 text-sm" />
                    )}
                    <button type="button" onClick={() => setConditions((prev) => prev.filter((_, j) => j !== i))} disabled={conditions.length <= 1}
                      aria-label="Remove rule" className="text-[#D30005] px-2 disabled:opacity-30">×</button>
                  </div>
                );
              })}
            </div>
            <button type="button" onClick={() => setConditions((prev) => [...prev, { field: "tag", op: "equals", value: "" }])}
              className="btn btn--secondary !py-1.5 mt-3">Add rule</button>
            <p className="text-sm mt-3">
              <strong>Matched products ({matched.length}):</strong>{" "}
              {matched.length === 0 ? "none yet" : matched.slice(0, 10).map((p) => p.title).join(", ") + (matched.length > 10 ? ` and ${matched.length - 10} more` : "")}
            </p>
          </fieldset>
        )}
        <div className="flex gap-3">
          <button type="submit" className="btn !py-2" disabled={busy}>{busy ? "Saving…" : editing ? "Save changes" : "Add collection"}</button>
          {editing && <button type="button" onClick={resetForm} className="btn btn--secondary !py-2">Cancel</button>}
        </div>
      </form>

      {collections.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 text-center">
          <p className="font-semibold text-lg">No collections yet</p>
          <p className="text-[var(--color-text-muted)] mt-1">Add your first collection above.</p>
        </div>
      ) : (
        <div className="bg-white border border-[#E5E5E5] rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                <th className="p-3">Collection</th><th className="p-3">Type</th><th className="p-3">Rules</th><th className="p-3">Products</th><th className="p-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {collections.map((c) => (
                <tr key={c.id} className="border-b border-[#E5E5E5] last:border-0">
                  <td className="p-3">
                    <Link href={`/collections/${c.handle}`} className="font-semibold hover:underline">{c.title}</Link>
                    <span className="block text-[var(--color-text-muted)]">{c.handle}</span>
                  </td>
                  <td className="p-3">{c.kind}</td>
                  <td className="p-3 font-mono text-xs">{c.kind === "automated" ? JSON.stringify(c.rules) : "—"}</td>
                  <td className="p-3">{c.productCount}</td>
                  <td className="p-3 whitespace-nowrap">
                    <button type="button" onClick={() => startEdit(c)} className="underline mr-3">Edit</button>
                    <button type="button" disabled={busy} onClick={() => setConfirmDelete(c)} className="underline text-[#D30005]">Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true" aria-label="Confirm delete">
          <div className="absolute inset-0 bg-black/40" onClick={() => setConfirmDelete(null)} />
          <div className="relative bg-white rounded-lg p-6 max-w-md w-full mx-4 shadow-xl">
            <h2 className="text-lg font-bold">Delete “{confirmDelete.title}”?</h2>
            <p className="text-sm text-[var(--color-text-muted)] mt-2">The collection is removed. Products in it are not deleted.</p>
            <div className="flex gap-3 mt-5 justify-end">
              <button type="button" onClick={() => setConfirmDelete(null)} className="btn btn--secondary">Cancel</button>
              <button type="button" onClick={doDelete} className="btn">Delete</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
