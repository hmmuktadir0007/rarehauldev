import { cmToInches, sizeCharts } from "@/lib/catalog";

/** Size charts (spec §7): the seeded chart, shown in cm with inch equivalents. */
export default function AdminSizeChartsPage() {
  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-extrabold">Size Charts</h1>
        <span className="text-sm text-[#757575]">Chart editor arrives in Phase 4</span>
      </div>
      {sizeCharts.map((chart) => (
        <div key={chart.id} className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
          <h2 className="font-bold text-lg">{chart.name} <span className="text-sm font-normal text-[#757575]">v{chart.version} · {chart.category}</span></h2>
          <p className="text-sm text-[#757575] mt-1">{chart.description}</p>
          <table className="w-full mt-4 text-sm border-collapse">
            <thead>
              <tr>
                <th className="border border-[#E5E5E5] p-2 text-left bg-[#F5F5F5]">Measurement</th>
                {chart.sizes.map((s) => <th key={s.label} className="border border-[#E5E5E5] p-2 bg-[#F5F5F5]">{s.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {chart.measurements.map((m) => (
                <tr key={m.name}>
                  <td className="border border-[#E5E5E5] p-2 font-semibold">{m.name}</td>
                  {chart.sizes.map((s) => {
                    const cell = chart.cells.find((c) => c.measurement === m.name && c.size === s.label);
                    return <td key={s.label} className="border border-[#E5E5E5] p-2 text-center">{cell ? `${cell.minCm}–${cell.maxCm} cm (${cmToInches(cell.minCm)}–${cmToInches(cell.maxCm)} in)` : "—"}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-sm mt-3"><strong>How to measure:</strong> {chart.howToMeasure}</p>
        </div>
      ))}
    </div>
  );
}
