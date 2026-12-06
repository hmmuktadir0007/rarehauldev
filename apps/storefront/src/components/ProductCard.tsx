import Link from "next/link";
import Image from "next/image";
import { formatBDT } from "@ecommerce/core/money";
import type { SeedProduct } from "@/lib/catalog";
import { maxCompareAt, minPrice, totalStock } from "@/lib/catalog";

/** Product card (spec §3.4): image, colour count, name, category, price, badge. */
export default function ProductCard({ product }: { product: SeedProduct }) {
  const price = minPrice(product);
  const compareAt = maxCompareAt(product);
  const onSale = compareAt != null && compareAt > price;
  const stock = totalStock(product);
  const colourCount = product.optionValues.Colour?.length ?? 0;
  const image = product.images[0];
  const secondImage = product.images[1];
  const badge = product.tags.includes("new") ? "New" : onSale ? "Sale" : stock === 0 ? "Sold out" : stock <= 5 ? "Low stock" : null;

  return (
    <article className="group">
      <Link href={`/products/${product.handle}`} className="block">
        <div className="relative bg-[var(--color-surface)] aspect-square overflow-hidden">
          {image && (
            <Image
              src={image.url}
              alt={image.altText}
              width={800}
              height={800}
              loading="lazy"
              sizes="(max-width: 768px) 50vw, (max-width: 1280px) 33vw, 25vw"
              className={`w-full h-full object-cover transition-opacity duration-200 ${secondImage ? "group-hover:opacity-0" : ""}`}
            />
          )}
          {secondImage && (
            <Image
              src={secondImage.url}
              alt={secondImage.altText}
              width={800}
              height={800}
              loading="lazy"
              aria-hidden="true"
              sizes="(max-width: 768px) 50vw, (max-width: 1280px) 33vw, 25vw"
              className="absolute inset-0 w-full h-full object-cover opacity-0 transition-opacity duration-200 group-hover:opacity-100"
            />
          )}
          {badge && (
            <span className={`absolute top-3 left-3 px-3 py-1 text-xs font-bold uppercase ${badge === "Sale" ? "bg-[var(--color-sale)] text-white" : "bg-[var(--color-background)]"}`}>
              {badge}
            </span>
          )}
        </div>
        <div className="pt-3">
          <h3 className="font-bold uppercase leading-tight">{product.title}</h3>
          <p className="text-[var(--color-text-muted)] text-sm">{product.productType}</p>
          {colourCount > 1 && <p className="text-[var(--color-text-muted)] text-sm">{colourCount} Colours</p>}
          <p className="mt-1 font-semibold">
            {onSale ? (
              <>
                <span className="text-[var(--color-sale)]">{formatBDT(price)}</span>{" "}
                <s className="text-[var(--color-text-muted)] font-normal">{formatBDT(compareAt!)}</s>
              </>
            ) : (
              formatBDT(price)
            )}
          </p>
        </div>
      </Link>
    </article>
  );
}
