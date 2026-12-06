import { settings } from "@/lib/catalog";

/** Settings (spec §13) — Phase 1: read-only view of current values. Editing lands in Phase 8. */
export default function AdminSettingsPage() {
  const sections = [
    { name: "Store details", items: [["Store name", settings.storeName], ["Currency", settings.currency], ["Timezone", settings.timezone]] },
    { name: "Checkout", items: [["Max quantity per item", String(settings.maxQuantityPerItem)], ["Delivery inside Dhaka", "৳70"], ["Delivery outside Dhaka", "৳120"], ["Free delivery threshold", "৳2,000"]] },
    { name: "Payments", items: [["Cash on Delivery", "Enabled (adapter ready)"], ["SSLCommerz", "Not configured — Phase 6"], ["bKash", "Not configured — Phase 6"], ["Nagad", "Not configured — Phase 6"]] },
  ];
  return (
    <div>
      <h1 className="text-2xl font-extrabold">Settings</h1>
      <p className="text-[#757575] mt-1">Every settings change is validated, confirmed and written to the audit log (Phase 8 editing).</p>
      {sections.map((s) => (
        <div key={s.name} className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
          <h2 className="font-bold">{s.name}</h2>
          <dl className="mt-3 space-y-2 text-sm">
            {s.items.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4"><dt className="text-[#757575]">{k}</dt><dd className="font-semibold text-right">{v}</dd></div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}
