import Link from "next/link";
import CodeEditor from "./CodeEditor";

/** Code editor page (Phase 3A). Server component renders the client editor. */
export default async function AdminThemeCodePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <div>
      <p className="text-sm mb-2">
        <Link href="/admin/online-store" className="underline">← Themes</Link>
      </p>
      <CodeEditor themeId={id} />
    </div>
  );
}
