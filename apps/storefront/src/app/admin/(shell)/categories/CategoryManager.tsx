"use client";
/**
 * Category tree manager (Phase 2): create/edit/delete with the blocked-
 * delete messages from the service, up to 4 levels deep.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { deleteCategoryAction, saveCategory } from "@/lib/admin-actions";

export interface CategoryRow {
  id: string;
  name: string;
  slug: string;
  description: string;
  parentId: string | null;
  productCount: number;
}

export default function CategoryManager({ categories }: { categories: CategoryRow[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [parentId, setParentId] = useState("");
  const [editing, setEditing] = useState<CategoryRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<CategoryRow | null>(null);

  const depth = (c: CategoryRow): number => {
    let d = 0;
    let p = c.parentId;
    while (p) {
      const parent = categories.find((x) => x.id === p);
      if (!parent) break;
      d++;
      p = parent.parentId;
    }
    return d;
  };

  const tree = [...categories].sort((a, b) => {
    const da = depth(a);
    const db = depth(b);
    if (da !== db) return da - db;
    return a.name.localeCompare(b.name);
  });

  const startEdit = (c: CategoryRow) => {
    setEditing(c);
    setName(c.name);
    setSlug(c.slug);
    setDescription(c.description);
    setParentId(c.parentId ?? "");
  };

  const resetForm = () => {
    setEditing(null);
    setName("");
    setSlug("");
    setDescription("");
    setParentId("");
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const res = await saveCategory({
      id: editing?.id,
      name: name.trim(),
      slug: slug.trim() || undefined,
      description: description.trim() || undefined,
      parentId: parentId || null,
    });
    setBusy(false);
    if (res.ok) {
      setNotice(res.message ?? "Category saved.");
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
    const res = await deleteCategoryAction(row.id);
    setBusy(false);
    if (res.ok) {
      setNotice(res.message ?? "Category deleted.");
      router.refresh();
    } else {
      setError((res.errors ?? ["Delete failed."]).join(" "));
    }
  };

  return (
    <div className="mt-6 space-y-6">
      {error && <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 text-sm">{error}</div>}
      {notice && <div role="status" className="bg-[#007D48]/5 border border-[#007D48] rounded p-3 text-sm">{notice}</div>}

      <form onSubmit={submit} className="bg-white border border-[#E5E5E5] rounded-lg p-5 space-y-4 max-w-2xl">
        <h2 className="font-bold">{editing ? `Edit “${editing.name}”` : "Add category"}</h2>
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="cat-name" className="font-semibold text-sm">Name *</label>
            <input id="cat-name" value={name} onChange={(e) => setName(e.target.value)} required className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
          </div>
          <div>
            <label htmlFor="cat-slug" className="font-semibold text-sm">Slug</label>
            <input id="cat-slug" value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="Auto from name" className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
          </div>
        </div>
        <div>
          <label htmlFor="cat-desc" className="font-semibold text-sm">Description</label>
          <input id="cat-desc" value={description} onChange={(e) => setDescription(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
        </div>
        <div>
          <label htmlFor="cat-parent" className="font-semibold text-sm">Parent category</label>
          <select id="cat-parent" value={parentId} onChange={(e) => setParentId(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white">
            <option value="">Top level</option>
            {categories
              .filter((c) => c.id !== editing?.id && depth(c) < 3)
              .map((c) => <option key={c.id} value={c.id}>{`${"— ".repeat(depth(c))}${c.name}`}</option>)}
          </select>
          <p className="text-xs text-[var(--color-text-muted)] mt-1">Categories can nest up to 4 levels.</p>
        </div>
        <div className="flex gap-3">
          <button type="submit" className="btn !py-2" disabled={busy}>{busy ? "Saving…" : editing ? "Save changes" : "Add category"}</button>
          {editing && <button type="button" onClick={resetForm} className="btn btn--secondary !py-2">Cancel</button>}
        </div>
      </form>

      {tree.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 text-center">
          <p className="font-semibold text-lg">No categories yet</p>
          <p className="text-[var(--color-text-muted)] mt-1">Add your first category above.</p>
        </div>
      ) : (
        <div className="bg-white border border-[#E5E5E5] rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                <th className="p-3">Category</th><th className="p-3">Slug</th><th className="p-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {tree.map((c) => (
                <tr key={c.id} className="border-b border-[#E5E5E5] last:border-0">
                  <td className="p-3 font-semibold">{`${"— ".repeat(depth(c))}${c.name}`}</td>
                  <td className="p-3 font-mono text-xs">{c.slug}</td>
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
            <h2 className="text-lg font-bold">Delete “{confirmDelete.name}”?</h2>
            <p className="text-sm text-[var(--color-text-muted)] mt-2">
              Deleting is blocked while the category has products or subcategories — move them first.
            </p>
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
