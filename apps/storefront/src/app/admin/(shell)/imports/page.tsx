/** Imports (spec §8) — adapter framework lands in Phase 7; bulk upload in Phase 5. */
export default function AdminImportsPage() {
  return (
    <div>
      <h1 className="text-2xl font-extrabold">Imports</h1>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 space-y-3 text-sm">
        <p><strong>Rules (spec §8.1):</strong> only import from sources that allow it, using their official APIs with the store&apos;s own credentials. The server never scrapes a site, never bypasses login walls, CAPTCHAs or rate limits.</p>
        <p><strong>Adapters registered (Phase 1):</strong> manual-csv — the admin pastes or uploads data they already have.</p>
        <p><strong>Coming in Phase 7:</strong> Amazon SP-API and 1688 open-platform adapters (only with the store&apos;s own credentials), review queue, price markup with exchange rates, rights confirmation before publishing.</p>
        <p><strong>Coming in Phase 5:</strong> CSV/XLSX bulk upload with row validation, error report, preview and idempotent commit.</p>
      </div>
    </div>
  );
}
