import { available, STOCK_ADJUST_REASONS } from "@ecommerce/core/inventory";
import { listInventory } from "@ecommerce/db/catalogue";
import InventoryAdjust from "./InventoryAdjust";

/** Inventory (spec §9) — Phase 2: DB-backed levels with an adjust form
 *  (reason required, never below zero). */
export default async function AdminInventoryPage() {
  const { location, levels } = await listInventory().catch(() => ({
    location: { id: "loc-main", name: "Main Warehouse" },
    levels: [] as never[],
  }));
  const low = levels.filter((l) => available({ onHand: l.onHand, reserved: l.reserved }) <= 2 && l.onHand > 0);

  return (
    <div>
      <h1 className="text-2xl font-extrabold">Inventory</h1>
      <p className="text-[#757575] mt-1">Location: {location.name} · {levels.length} variant levels · {low.length} low-stock variants (threshold 2)</p>
      {levels.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center">
          <p className="font-semibold text-lg">No inventory levels yet</p>
          <p className="text-[#757575] mt-1">Create a product and its variants will appear here.</p>
        </div>
      ) : (
        <div className="bg-white border border-[#E5E5E5] rounded-lg mt-6 overflow-x-auto max-h-[70vh] overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-white">
              <tr className="border-b border-[#E5E5E5] text-left text-[#757575]">
                <th className="p-3">SKU</th><th className="p-3">Product</th><th className="p-3">Variant</th>
                <th className="p-3">On hand</th><th className="p-3">Reserved</th><th className="p-3">Available</th><th className="p-3">Status</th>
                <th className="p-3">Adjust</th>
              </tr>
            </thead>
            <tbody>
              {levels.map((l) => {
                const avail = available({ onHand: l.onHand, reserved: l.reserved });
                return (
                  <tr key={l.id} className="border-b border-[#E5E5E5] last:border-0">
                    <td className="p-3 font-mono text-xs">{l.variant.sku}</td>
                    <td className="p-3">{l.variant.product.title}</td>
                    <td className="p-3">{Object.values((l.variant.optionValues ?? {}) as Record<string, string>).join(" / ")}</td>
                    <td className="p-3">{l.onHand}</td>
                    <td className="p-3">{l.reserved}</td>
                    <td className="p-3 font-semibold">{avail}</td>
                    <td className="p-3">{avail === 0 ? <span className="text-[#D30005] font-semibold">Sold out</span> : avail <= 2 ? <span className="text-[#D30005]">Low stock</span> : <span className="text-[#007D48]">OK</span>}</td>
                    <td className="p-3"><InventoryAdjust variantId={l.variantId} onHand={l.onHand} reasons={STOCK_ADJUST_REASONS} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
