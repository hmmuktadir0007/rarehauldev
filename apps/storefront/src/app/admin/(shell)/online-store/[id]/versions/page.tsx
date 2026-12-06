import Link from "next/link";
import VersionsView from "./VersionsView";

/** Theme versions page (Phase 3A). Server component renders the client view. */
export default async function AdminThemeVersionsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <div>
      <p className="text-sm mb-2">
        <Link href="/admin/online-store" className="underline">← Themes</Link>
      </p>
      <VersionsView themeId={id} />
    </div>
  );
}
