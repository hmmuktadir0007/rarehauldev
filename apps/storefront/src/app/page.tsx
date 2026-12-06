import Link from "next/link";
import Image from "next/image";
import ProductCard from "@/components/ProductCard";
import HeroCarousel from "@/components/HeroCarousel";
import NewsletterForm from "@/components/NewsletterForm";
import { getActiveProducts, getCategories, getProduct, productsInCollection } from "@/lib/catalog-server";
import { getLocale, getTemplateSections, getThemeSettings } from "@/lib/theme";
import { baseScope, renderTemplateSections, seedToCollectionInput, seedToProductInput } from "@/lib/theme-render";
import { buildProductScope } from "@ecommerce/theme-engine";
import { t } from "@/lib/i18n";

/**
 * Home page (spec §3.3, theme template `index.json`): renders its sections
 * in the order declared by themes/default/templates/index.json —
 * announcement-bar (header), hero, rail-new, tiles, rail-sale, newsletter.
 *
 * Phase 3A: the page first tries the Liquid theme engine (live theme);
 * any render failure falls back to the React sections below.
 */
export default async function HomePage(props: { searchParams?: Promise<{ preview_theme?: string }> }) {
  const previewToken = (await props.searchParams)?.preview_theme ?? null;
  const { scope, ctx } = await baseScope(previewToken);
  const newest = await productsInCollection("new");
  const bestSellers = await productsInCollection("best-sellers");
  const sale = await productsInCollection("sale");
  const categories = await getCategories();

  const collectionsByHandle: Record<string, unknown> = {
    new: seedToCollectionInput("new", "New arrivals", newest),
    "best-sellers": seedToCollectionInput("best-sellers", "Best sellers", bestSellers),
    sale: seedToCollectionInput("sale", "Sale", sale),
  };
  for (const c of categories) {
    const first = (await productsInCollection(c.slug)).slice(0, 1);
    collectionsByHandle[c.slug] = seedToCollectionInput(c.slug, c.name, first);
  }
  const liquid = await renderTemplateSections("index", {
    ...scope,
    collections: Object.values(collectionsByHandle),
    collectionsByHandle,
    productsByHandle: Object.fromEntries(
      (await getActiveProducts()).map((p) => [p.handle, buildProductScope(seedToProductInput(p))]),
    ),
  }, ctx);
  if (liquid) {
    return (
      <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12">
        {/* eslint-disable-next-line react/no-danger */}
        <div dangerouslySetInnerHTML={{ __html: liquid.html }} />
      </div>
    );
  }

  const locale = await getLocale();
  const settings = getThemeSettings();
  const sections = getTemplateSections("index");
  const active = await getActiveProducts();

  const slides = [];
  for (const s of settings.hero_slides) {
    const product = await getProduct(s.image_handle);
    const image = product?.images[0];
    if (!image) continue;
    slides.push({ ...s, imageUrl: image.url, imageAlt: image.altText });
  }

  const byId: Record<string, React.ReactNode> = {
    hero: <HeroCarousel slides={slides} autoplay={settings.hero_autoplay} />,
    "rail-new": <Rail title={t(locale, "general.new_arrivals")} products={newest} href="/collections/new" />,
    tiles: (
      <section aria-label={t(locale, "header.shop_by_category")} className="mt-16">
        <h2 className="text-2xl font-extrabold uppercase">{t(locale, "header.shop_by_category")}</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-6">
          {categories.map((c) => {
            const first = active.find((p) => p.category === c.slug);
            return (
              <Link key={c.id} href={`/collections/${c.slug}`} className="group relative bg-[var(--color-surface)] aspect-[4/3] overflow-hidden">
                {first && (
                  <Image src={first.images[0].url} alt={c.name} width={800} height={600} loading="lazy" className="absolute inset-0 w-full h-full object-cover" />
                )}
                <span className="absolute bottom-4 left-4 bg-white px-4 py-2 font-bold uppercase">{c.name}</span>
              </Link>
            );
          })}
        </div>
      </section>
    ),
    "rail-sale": <Rail title={t(locale, "header.sale")} products={sale} href="/collections/sale" />,
    newsletter: (
      <section className="mt-16 mb-4 text-center">
        <h2 className="text-2xl font-extrabold uppercase">{t(locale, "footer.newsletter_title")}</h2>
        <p className="text-[var(--color-text-muted)] mt-2">{t(locale, "footer.newsletter_text")}</p>
        <NewsletterForm />
      </section>
    ),
  };

  return (
    <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12">
      {sections.filter((s) => s.id !== "announcement-bar").map((s) => (
        <div key={s.id}>{byId[s.id] ?? null}</div>
      ))}
      {/* Editorial banner (settings-driven) */}
      <section className="mt-16 bg-[var(--color-primary)] text-white p-8 md:p-16">
        <h2 className="text-3xl md:text-5xl font-extrabold uppercase leading-none">{settings.editorial_banner_headline}</h2>
        <p className="mt-4 max-w-lg text-white/80">{settings.editorial_banner_text}</p>
        <Link href={settings.editorial_banner_cta_url} className="btn mt-6 !bg-white !text-[var(--color-primary)] !border-white">
          {settings.editorial_banner_cta_label}
        </Link>
      </section>
      {/* Best sellers rail (driven by the best-sellers collection) */}
      <Rail title={t(locale, "general.best_sellers")} products={bestSellers} href="/collections/best-sellers" />
    </div>
  );
}

function Rail({ title, products, href }: { title: string; products: Awaited<ReturnType<typeof productsInCollection>>; href: string }) {
  if (products.length === 0) return null;
  return (
    <section aria-label={title} className="mt-16">
      <div className="flex items-baseline justify-between">
        <h2 className="text-2xl font-extrabold uppercase">{title}</h2>
        <Link href={href} className="text-sm font-semibold underline">View all</Link>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 md:gap-6 mt-6">
        {products.slice(0, 8).map((p) => <ProductCard key={p.id} product={p} />)}
      </div>
    </section>
  );
}
