import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import type { Metadata } from "next";
import ProductPurchase from "@/components/ProductPurchase";
import ProductGallery from "@/components/ProductGallery";
import ProductCard from "@/components/ProductCard";
import RecentlyViewed from "@/components/RecentlyViewed";
import { firstAvailableVariant, variantById } from "@/lib/catalog";
import { getActiveProducts, getProduct, getSizeChart } from "@/lib/catalog-server";
import { getThemeSettings } from "@/lib/theme";
import { baseScope, renderTemplateSections, seedToCollectionInput, seedToProductInput } from "@/lib/theme-render";
import { buildProductScope } from "@ecommerce/theme-engine";

/** PDP (spec §3.5, theme template `product.json`): gallery, sticky info
 *  column, selectors, JSON-LD, related + recently viewed rails. */
export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const { handle } = await params;
  const product = await getProduct(handle);
  const base = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  if (!product) return { title: "Product not found — Rarehaul" };
  const title = product.seoTitle || `${product.title} — Rarehaul`;
  return {
    title,
    description: product.seoDescription,
    alternates: { canonical: `/products/${product.handle}` },
    openGraph: {
      title: product.title,
      description: product.seoDescription,
      url: `${base}/products/${product.handle}`,
      type: "website",
      images: product.images[0] ? [{ url: product.images[0].url, alt: product.images[0].altText }] : [],
    },
  };
}

export default async function ProductPage({
  params, searchParams,
}: {
  params: Promise<{ handle: string }>;
  searchParams: Promise<{ variant?: string; preview_theme?: string }>;
}) {
  const { handle } = await params;
  const { variant, preview_theme } = await searchParams;
  const product = await getProduct(handle);
  if (!product || product.status !== "active") notFound();

  const selected = variantById(product, variant) ?? firstAvailableVariant(product);
  const selectedColour = selected?.optionValues.Colour;
  // Gallery: images for the selected colour first, then the rest.
  const galleryImages = selectedColour
    ? [
        ...product.images.filter((i) => i.colours.includes(selectedColour)),
        ...product.images.filter((i) => !i.colours.includes(selectedColour)),
      ]
    : product.images;
  const related = (await getActiveProducts())
    .filter((p) => p.handle !== product.handle && (p.category === product.category || p.tags.some((t) => product.tags.includes(t))))
    .slice(0, 4);
  const sizeChart = await getSizeChart(product.sizeChart);
  const settings = getThemeSettings();

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.title,
    // Size chart data appears in JSON-LD only as plain text, never as a
    // structured table (spec §7.4).
    description: sizeChart ? `${product.description} Size guide: ${sizeChart.name}.` : product.description,
    image: product.images.map((i) => i.url),
    brand: { "@type": "Brand", name: product.brand },
    offers: product.variants.map((v) => ({
      "@type": "Offer",
      url: `${process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"}/products/${product.handle}?variant=${v.id}`,
      sku: v.sku,
      price: (v.pricePaisa / 100).toFixed(2),
      priceCurrency: "BDT",
      availability: v.stock > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
      itemCondition: "https://schema.org/NewCondition",
    })),
  };

  // Phase 3A: try the Liquid theme engine first (live theme); any render
  // failure falls back to the React PDP below.
  const { scope, ctx } = await baseScope(preview_theme ?? null);
  const liquid = await renderTemplateSections("product", {
    ...scope,
    product: buildProductScope(seedToProductInput(product, sizeChart), selected?.id),
    collectionsByHandle: {
      new: seedToCollectionInput("new", "New arrivals", (await getActiveProducts()).slice(0, 8)),
    },
    productsByHandle: Object.fromEntries(
      (await getActiveProducts()).map((p) => [p.handle, buildProductScope(seedToProductInput(p))]),
    ),
  }, ctx);
  if (liquid) {
    return (
      <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 py-6">
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
        {/* eslint-disable-next-line react/no-danger */}
        <div dangerouslySetInnerHTML={{ __html: liquid.html }} />
        <RecentlyViewed currentHandle={product.handle} />
      </div>
    );
  }

  return (
    <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 py-6">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <nav aria-label="Breadcrumb" className="text-sm text-[var(--color-text-muted)]">
        <Link href="/">Home</Link> / <Link href={`/collections/${product.category}`}>{product.category}</Link> / {product.title}
      </nav>
      <div className="grid lg:grid-cols-2 gap-8 lg:gap-12 mt-4">
        <ProductGallery images={galleryImages} title={product.title} />
        <div className="lg:sticky lg:top-24 self-start">
          <Suspense fallback={<p>Loading…</p>}>
            <ProductPurchase
              product={product}
              sizeChart={sizeChart}
              settings={{
                maxQuantityPerItem: settings.max_quantity_per_item,
                deliveryText: settings.delivery_text,
                returnsText: settings.returns_text,
                paymentText: settings.payment_text,
                reviewsEnabled: settings.reviews_enabled,
                defaultUnit: settings.size_charts_default_unit,
                contactWhatsapp: settings.contact_whatsapp,
                contactEmail: settings.contact_email,
                contactPhone: settings.contact_phone,
              }}
            />
          </Suspense>
        </div>
      </div>

      {related.length > 0 && (
        <section aria-label="You may also like" className="mt-16">
          <h2 className="text-2xl font-extrabold uppercase">You may also like</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 md:gap-6 mt-6">
            {related.map((p) => <ProductCard key={p.id} product={p} />)}
          </div>
        </section>
      )}
      <RecentlyViewed currentHandle={product.handle} />
    </div>
  );
}
