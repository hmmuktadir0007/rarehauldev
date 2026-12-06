"use client";
/**
 * Discount create/edit form (spec §11): every field — type, value,
 * scope (with product / collection / variant pickers), minimums,
 * customer group, first-order-only, usage limits, date range in
 * Asia/Dhaka, automatic vs coded, active. Validation errors come back
 * from the server action and stay inline; the form keeps the edits.
 */
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { saveDiscountAction, type DiscountFormInput } from "@/lib/admin-discounts";

export interface PickerProduct {
  id: string;
  title: string;
  variants: Array<{ id: string; sku: string; label: string }>;
}
export interface PickerCollection {
  id: string;
  title: string;
}

const TYPE_OPTIONS = [
  { value: "percentage", label: "Percentage off" },
  { value: "fixed", label: "Fixed amount off" },
  { value: "free_shipping", label: "Free shipping" },
  { value: "buy_x_get_y", label: "Buy X get Y" },
];

const SCOPE_OPTIONS = [
  { value: "order", label: "Whole order" },
  { value: "products", label: "Specific products" },
  { value: "collections", label: "Specific collections" },
  { value: "variants", label: "Specific variants" },
];

const inputCls = "mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white";
const labelCls = "block text-sm font-semibold";

export default function DiscountForm({
  initial,
  products,
  collections,
}: {
  initial: DiscountFormInput | null;
  products: PickerProduct[];
  collections: PickerCollection[];
}) {
  const router = useRouter();
  const [form, setForm] = useState<DiscountFormInput>(
    initial ?? {
      code: "",
      name: "",
      description: "",
      type: "percentage",
      valuePercent: "10",
      valueAmount: "",
      buyQty: "2",
      getQty: "1",
      scope: "order",
      productIds: [],
      collectionIds: [],
      variantIds: [],
      minSubtotal: "",
      minQuantity: "",
      customerGroup: "all",
      firstOrderOnly: false,
      usageLimitTotal: "",
      usageLimitPerCustomer: "",
      startsAt: "",
      endsAt: "",
      isAutomatic: false,
      isActive: true,
    }
  );
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [scopeSearch, setScopeSearch] = useState("");

  const set = (patch: Partial<DiscountFormInput>) => {
    setForm((f) => ({ ...f, ...patch }));
    setSaved(null);
  };

  const toggleId = (field: "productIds" | "collectionIds" | "variantIds", id: string) => {
    setForm((f) => ({
      ...f,
      [field]: f[field].includes(id) ? f[field].filter((x) => x !== id) : [...f[field], id],
    }));
  };

  const filteredProducts = useMemo(() => {
    const q = scopeSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.variants.some((v) => v.sku.toLowerCase().includes(q) || v.label.toLowerCase().includes(q))
    );
  }, [products, scopeSearch]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrors([]);
    setSaved(null);
    setSaving(true);
    const result = await saveDiscountAction(form);
    setSaving(false);
    if (!result.ok) {
      setErrors(result.errors ?? ["Could not save the discount."]);
      return;
    }
    setSaved(result.message ?? "Discount saved");
    router.push("/admin/discounts");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="mt-6 space-y-6 max-w-[860px]">
      {errors.length > 0 && (
        <div role="alert" className="border border-[#D30005] bg-[#FDECEA] p-4 text-sm">
          {errors.map((err, i) => (
            <p key={i} className="text-[#D30005]">{err}</p>
          ))}
        </div>
      )}
      {saved && (
        <div role="status" className="border border-[#007D48] bg-[#E6F4EA] p-4 text-sm">
          <p className="text-[#007D48] font-semibold">{saved}</p>
        </div>
      )}

      <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 space-y-4">
        <h2 className="font-bold text-lg">Discount</h2>
        <div className="grid sm:grid-cols-2 gap-4">
          <label className={labelCls}>
            Name
            <input required minLength={2} maxLength={100} value={form.name} onChange={(e) => set({ name: e.target.value })} className={inputCls} placeholder="e.g. Eid Sale 10% off" />
          </label>
          <label className={labelCls}>
            Type
            <select value={form.type} onChange={(e) => set({ type: e.target.value })} className={inputCls}>
              {TYPE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
        </div>
        <label className={labelCls}>
          Description (optional)
          <textarea value={form.description} onChange={(e) => set({ description: e.target.value })} maxLength={500} rows={2} className={inputCls} placeholder="Shown to staff only, never to customers." />
        </label>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={form.isAutomatic} onChange={(e) => set({ isAutomatic: e.target.checked })} />
          Automatic discount — applies without a code
        </label>
        {!form.isAutomatic && (
          <label className={labelCls}>
            Code
            <input
              required
              value={form.code}
              onChange={(e) => set({ code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 30) })}
              className={inputCls}
              placeholder="e.g. SAVE10"
              aria-describedby="code-help"
            />
            <span id="code-help" className="block text-xs font-normal text-[var(--color-text-muted)] mt-1">4–30 letters or digits, unique (case-insensitive). Customers see only “This code is not valid for your order.” when a code does not apply.</span>
          </label>
        )}

        {form.type === "percentage" && (
          <label className={labelCls}>
            Percentage off
            <span className="flex items-center gap-2">
              <input required type="number" min={1} max={100} step="0.01" value={form.valuePercent} onChange={(e) => set({ valuePercent: e.target.value })} className={inputCls} />
              <span className="text-sm text-[var(--color-text-muted)]">%</span>
            </span>
          </label>
        )}
        {form.type === "fixed" && (
          <label className={labelCls}>
            Amount off (BDT)
            <input required type="text" inputMode="decimal" value={form.valueAmount} onChange={(e) => set({ valueAmount: e.target.value })} className={inputCls} placeholder="e.g. 500" />
            <span className="block text-xs font-normal text-[var(--color-text-muted)] mt-1">Never more than the eligible items’ value — a discount can never make the total negative.</span>
          </label>
        )}
        {form.type === "buy_x_get_y" && (
          <div className="grid sm:grid-cols-2 gap-4">
            <label className={labelCls}>
              Buy (X items)
              <input required type="number" min={1} max={100} value={form.buyQty} onChange={(e) => set({ buyQty: e.target.value })} className={inputCls} />
            </label>
            <label className={labelCls}>
              Get (Y items free)
              <input required type="number" min={1} max={100} value={form.getQty} onChange={(e) => set({ getQty: e.target.value })} className={inputCls} />
            </label>
            <p className="text-xs text-[var(--color-text-muted)] sm:col-span-2">For every complete group of X + Y eligible items, the cheapest Y items in the group are free. Example: buy 2 get 1 on 7 items frees the 2 cheapest.</p>
          </div>
        )}
        {form.type === "free_shipping" && (
          <p className="text-sm text-[var(--color-text-muted)]">Free shipping zeroes the delivery charge on the order. It stacks with a merchandise discount code.</p>
        )}
      </section>

      <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 space-y-4">
        <h2 className="font-bold text-lg">Applies to</h2>
        <label className={labelCls}>
          Scope
          <select value={form.scope} onChange={(e) => set({ scope: e.target.value })} className={inputCls}>
            {SCOPE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </label>
        {form.scope !== "order" && (
          <div>
            <label className={labelCls} htmlFor="scope-search">Search {form.scope}</label>
            <input id="scope-search" type="search" value={scopeSearch} onChange={(e) => setScopeSearch(e.target.value)} className={inputCls} placeholder="Search by title or SKU" />
          </div>
        )}
        {form.scope === "products" && (
          <div className="space-y-1 max-h-72 overflow-y-auto border border-[#E5E5E5] rounded p-3">
            {filteredProducts.length === 0 && <p className="text-sm text-[var(--color-text-muted)]">No products match that search.</p>}
            {filteredProducts.map((p) => (
              <label key={p.id} className="flex items-center gap-2 text-sm py-1">
                <input type="checkbox" checked={form.productIds.includes(p.id)} onChange={() => toggleId("productIds", p.id)} />
                {p.title}
              </label>
            ))}
          </div>
        )}
        {form.scope === "collections" && (
          <div className="space-y-1 max-h-72 overflow-y-auto border border-[#E5E5E5] rounded p-3">
            {collections
              .filter((c) => c.title.toLowerCase().includes(scopeSearch.trim().toLowerCase()))
              .map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-sm py-1">
                  <input type="checkbox" checked={form.collectionIds.includes(c.id)} onChange={() => toggleId("collectionIds", c.id)} />
                  {c.title}
                </label>
              ))}
            {collections.filter((c) => c.title.toLowerCase().includes(scopeSearch.trim().toLowerCase())).length === 0 && (
              <p className="text-sm text-[var(--color-text-muted)]">No collections match that search.</p>
            )}
          </div>
        )}
        {form.scope === "variants" && (
          <div className="space-y-3 max-h-96 overflow-y-auto border border-[#E5E5E5] rounded p-3">
            {filteredProducts.length === 0 && <p className="text-sm text-[var(--color-text-muted)]">No variants match that search.</p>}
            {filteredProducts.map((p) => (
              <div key={p.id}>
                <p className="text-sm font-semibold">{p.title}</p>
                {p.variants.map((v) => (
                  <label key={v.id} className="flex items-center gap-2 text-sm py-1 pl-3">
                    <input type="checkbox" checked={form.variantIds.includes(v.id)} onChange={() => toggleId("variantIds", v.id)} />
                    {v.sku} · {v.label}
                  </label>
                ))}
              </div>
            ))}
          </div>
        )}
        {form.scope !== "order" && (
          <p className="text-xs text-[var(--color-text-muted)]">
            {form.scope === "products" && `${form.productIds.length} product${form.productIds.length === 1 ? "" : "s"} selected.`}
            {form.scope === "collections" && `${form.collectionIds.length} collection${form.collectionIds.length === 1 ? "" : "s"} selected.`}
            {form.scope === "variants" && `${form.variantIds.length} variant${form.variantIds.length === 1 ? "" : "s"} selected.`}
          </p>
        )}
      </section>

      <section className="bg-white border border-[#E5E5E5] rounded-lg p-5 space-y-4">
        <h2 className="font-bold text-lg">Conditions</h2>
        <div className="grid sm:grid-cols-2 gap-4">
          <label className={labelCls}>
            Minimum subtotal (BDT, optional)
            <input type="text" inputMode="decimal" value={form.minSubtotal} onChange={(e) => set({ minSubtotal: e.target.value })} className={inputCls} placeholder="e.g. 2000" />
          </label>
          <label className={labelCls}>
            Minimum quantity (optional)
            <input type="number" min={0} max={1000} value={form.minQuantity} onChange={(e) => set({ minQuantity: e.target.value })} className={inputCls} placeholder="e.g. 3" />
          </label>
          <label className={labelCls}>
            Customer group
            <input value={form.customerGroup} onChange={(e) => set({ customerGroup: e.target.value })} className={inputCls} placeholder="all" />
            <span className="block text-xs font-normal text-[var(--color-text-muted)] mt-1">“all” means every customer. Customer groups do not exist yet — this is stored for later.</span>
          </label>
          <div className="flex items-end gap-2 pb-1">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={form.firstOrderOnly} onChange={(e) => set({ firstOrderOnly: e.target.checked })} />
              First order only
            </label>
          </div>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <label className={labelCls}>
            Usage limit — total (optional)
            <input type="number" min={1} value={form.usageLimitTotal} onChange={(e) => set({ usageLimitTotal: e.target.value })} className={inputCls} placeholder="Unlimited" />
          </label>
          <label className={labelCls}>
            Usage limit — per customer (optional)
            <input type="number" min={1} value={form.usageLimitPerCustomer} onChange={(e) => set({ usageLimitPerCustomer: e.target.value })} className={inputCls} placeholder="Unlimited" />
          </label>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <label className={labelCls}>
            Starts at (Asia/Dhaka, optional)
            <input type="datetime-local" value={form.startsAt} onChange={(e) => set({ startsAt: e.target.value })} className={inputCls} />
          </label>
          <label className={labelCls}>
            Ends at (Asia/Dhaka, optional)
            <input type="datetime-local" value={form.endsAt} onChange={(e) => set({ endsAt: e.target.value })} className={inputCls} />
          </label>
        </div>
        <p className="text-xs text-[var(--color-text-muted)]">Dates are entered in Dhaka time and stored in UTC. A discount with no start applies immediately; with no end it never expires.</p>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={form.isActive} onChange={(e) => set({ isActive: e.target.checked })} />
          Active
        </label>
      </section>

      <div className="flex gap-3">
        <button type="submit" disabled={saving} className="btn disabled:opacity-50">
          {saving ? "Saving…" : initial ? "Save discount" : "Create discount"}
        </button>
        <button type="button" className="btn btn--secondary" onClick={() => router.push("/admin/discounts")}>Discard</button>
      </div>
    </form>
  );
}
