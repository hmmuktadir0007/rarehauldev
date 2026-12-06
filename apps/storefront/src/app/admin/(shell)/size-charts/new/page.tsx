import { notFound } from "next/navigation";
import SizeChartEditor, { type EditorChart } from "@/components/SizeChartEditor";
import { getSizeChartEditorData } from "@/lib/admin-size-charts";
import { getThemeSettings } from "@/lib/theme";

/** New size chart (spec §7.3). */
export default async function AdminSizeChartNewPage() {
  const data = await getSizeChartEditorData();
  if ("error" in data) notFound();
  const settings = getThemeSettings();
  return (
    <SizeChartEditor
      chart={null}
      products={data.products}
      categories={data.categories}
      collections={data.collections}
      defaultHowToMeasure={settings.size_charts_default_how_to_measure}
    />
  );
}
