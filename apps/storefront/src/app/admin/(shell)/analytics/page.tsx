import Link from "next/link";
import { formatBDT } from "@ecommerce/core/money";
import { getSalesReport } from "@ecommerce/db/reporting";

/** Analytics (spec §10/§13): sales reports from real orders in
 *  Postgres, with Asia/Dhaka date ranges and a CSV export. */
export default async function AdminAnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const { from, to } = await searchParams;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
  const fromDate = from ?? today;
  const toDate = to ?? today;
  const report = await getSalesReport({ from: fromDate, to: toDate }).catch((e: unknown) => ({
    error: e instanceof Error ? e.message : "Could not load the report.",
  }));

  return (
    <div>
      <h1 className="text-2xl font-extrabold">Analytics</h1>
      <p className="text-[var(--color-text-muted)] mt-1">Sales reports from real orders. Dates are Asia/Dhaka calendar days. Cancelled orders are excluded from revenue.</p>

      <form method="get" className="flex gap-3 mt-4 flex-wrap items-end">
        <div>
          <label htmlFor="rep-from" className="block text-sm font-semibold">From</label>
          <input id="rep-from" name="from" type="date" defaultValue={fromDate} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white" />
        </div>
        <div>
          <label htmlFor="rep-to" className="block text-sm font-semibold">To</label>
          <input id="rep-to" name="to" type="date" defaultValue={toDate} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white" />
        </div>
        <button type="submit" className="btn !py-2">Show report</button>
        <Link href={`/api/admin/reports/sales.csv?from=${fromDate}&to=${toDate}`} className="btn btn--secondary !py-2">Download CSV</Link>
      </form>

      {"error" in report ? (
        <p role="alert" className="mt-6 text-[#D30005]">{report.error}</p>
      ) : (
        <>
          <div className="grid sm:grid-cols-3 gap-4 mt-6">
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
              <p className="text-3xl font-extrabold">{formatBDT(report.revenuePaisa)}</p>
              <p className="text-[var(--color-text-muted)]">Revenue</p>
            </div>
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
              <p className="text-3xl font-extrabold">{report.orders}</p>
              <p className="text-[var(--color-text-muted)]">Orders</p>
            </div>
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
              <p className="text-3xl font-extrabold">{formatBDT(report.averageOrderValuePaisa)}</p>
              <p className="text-[var(--color-text-muted)]">Average order value</p>
            </div>
          </div>

          <div className="grid lg:grid-cols-2 gap-6 mt-6">
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
              <h2 className="font-bold">Top products</h2>
              {report.topProducts.length === 0 ? (
                <p className="text-sm text-[var(--color-text-muted)] mt-3">No sales in this range.</p>
              ) : (
                <ul className="mt-3 space-y-2 text-sm">
                  {report.topProducts.map((p) => (
                    <li key={p.productTitle} className="flex justify-between gap-3">
                      <span>{p.productTitle}</span>
                      <span className="text-[var(--color-text-muted)]">{p.quantity} sold · {formatBDT(p.revenuePaisa)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
              <h2 className="font-bold">Sales by day</h2>
              {report.daily.length === 0 ? (
                <p className="text-sm text-[var(--color-text-muted)] mt-3">No sales in this range.</p>
              ) : (
                <ul className="mt-3 space-y-2 text-sm">
                  {report.daily.map((d) => (
                    <li key={d.date} className="flex justify-between gap-3">
                      <span>{d.date}</span>
                      <span className="text-[var(--color-text-muted)]">{d.orders} orders · {formatBDT(d.revenuePaisa)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
              <h2 className="font-bold">Sales by channel</h2>
              {report.byChannel.length === 0 ? (
                <p className="text-sm text-[var(--color-text-muted)] mt-3">No sales in this range.</p>
              ) : (
                <ul className="mt-3 space-y-2 text-sm">
                  {report.byChannel.map((c) => (
                    <li key={c.channel} className="flex justify-between gap-3">
                      <span className="capitalize">{c.channel}</span>
                      <span className="text-[var(--color-text-muted)]">{c.orders} orders · {formatBDT(c.revenuePaisa)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
              <h2 className="font-bold">Sales by payment method</h2>
              {report.byPaymentMethod.length === 0 ? (
                <p className="text-sm text-[var(--color-text-muted)] mt-3">No sales in this range.</p>
              ) : (
                <ul className="mt-3 space-y-2 text-sm">
                  {report.byPaymentMethod.map((p) => (
                    <li key={p.paymentMethod} className="flex justify-between gap-3">
                      <span className="capitalize">{p.paymentMethod}</span>
                      <span className="text-[var(--color-text-muted)]">{p.orders} orders · {formatBDT(p.revenuePaisa)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
