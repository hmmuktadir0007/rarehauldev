import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getContentPage, CONTENT_PAGES } from "@/lib/content";

export async function generateStaticParams() {
  return CONTENT_PAGES.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const page = getContentPage(slug);
  if (!page) return { title: "Page not found — Rarehaul" };
  return {
    title: `${page.title} — Rarehaul`,
    description: page.body[0],
    alternates: { canonical: `/pages/${slug}` },
  };
}

export default async function ContentPageRoute({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = getContentPage(slug);
  if (!page) notFound();
  return (
    <div className="max-w-[800px] mx-auto px-4 md:px-6 py-10">
      <nav aria-label="Breadcrumb" className="text-sm text-[var(--color-text-muted)]">
        <Link href="/">Home</Link> / {page.title}
      </nav>
      <h1 className="text-3xl font-extrabold uppercase mt-4">{page.title}</h1>
      <div className="mt-6 space-y-4 leading-relaxed">
        {page.body.map((para, i) => (
          <p key={i}>{para}</p>
        ))}
      </div>
      <p className="mt-10">
        <Link href="/" className="underline font-semibold">Back to home</Link>
      </p>
    </div>
  );
}
