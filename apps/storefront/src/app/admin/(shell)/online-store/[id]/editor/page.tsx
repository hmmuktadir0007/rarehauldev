import Link from "next/link";
import ThemeEditor from "./ThemeEditor";

/** Theme editor page (Phase 3A). Server component renders the client editor. */
export default async function AdminThemeEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <div>
      <p className="text-sm mb-2">
        <Link href="/admin/online-store" className="underline">← Themes</Link>
      </p>
      <ThemeEditor themeId={id} />
    </div>
  );
}
