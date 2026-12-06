import { notFound } from "next/navigation";
import SizeChartEditor, { type EditorChart } from "@/components/SizeChartEditor";
import { getSizeChartEditorData } from "@/lib/admin-size-charts";
import { getThemeSettings } from "@/lib/theme";

/** Edit a size chart (spec §7.3) — serialises the Prisma chart (dates to
 *  ISO strings) for the client editor. */
export default async function AdminSizeChartEditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await getSizeChartEditorData(id);
  if ("error" in data || !data.chart) notFound();
  const c = data.chart;
  const chart: EditorChart = {
    id: c.id,
    name: c.name,
    category: c.category,
    description: c.description,
    howToMeasure: c.howToMeasure,
    howToMeasureImage: c.howToMeasureImage,
    fitGuide: c.fitGuide,
    status: c.status,
    version: c.version,
    measurements: (c.measurements ?? []) as EditorChart["measurements"],
    sizes: (c.sizes ?? []) as EditorChart["sizes"],
    cells: (c.cells ?? []) as EditorChart["cells"],
    products: c.products.map((p) => ({ id: p.id, title: p.title, handle: p.handle })),
    versions: c.versions.map((v) => ({
      version: v.version,
      createdAt: v.createdAt.toISOString(),
      createdBy: v.createdBy,
      snapshot: v.snapshot as EditorChart["versions"][number]["snapshot"],
    })),
  };
  const settings = getThemeSettings();
  return (
    <SizeChartEditor
      chart={chart}
      products={data.products}
      categories={data.categories}
      collections={data.collections}
      defaultHowToMeasure={settings.size_charts_default_how_to_measure}
    />
  );
}
