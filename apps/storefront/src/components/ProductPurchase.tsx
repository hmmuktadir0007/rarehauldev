"use client";
/**
 * PDP purchase panel (spec §3.5): colour swatches with thumbnails,
 * size pills in size-chart order, quantity capped by stock, Add to Bag
 * (disabled until colour + size chosen, with a message saying what is
 * missing), wishlist toggle, Notify me for out-of-stock sizes, stock
 * messages, delivery/returns info from theme settings, accordions,
 * reviews placeholder (no fake reviews — real reviews arrive later).
 */
import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { formatBDT } from "@ecommerce/core/money";
import { useBag } from "./BagProvider";
import SizeGuideModal from "./SizeGuideModal";
import NotifyMeForm from "./NotifyMeForm";
import { toggleWishlist, isWishlisted } from "@/lib/wishlist";
import { useT } from "./LocaleProvider";
import type { SeedProduct, SeedSizeChart } from "@/lib/catalog";

export interface PurchaseSettings {
  maxQuantityPerItem: number;
  deliveryText: string;
  returnsText: string;
  paymentText: string;
  reviewsEnabled: boolean;
  /** Size-chart settings (spec §7): default unit + contact channel. */
  defaultUnit?: "cm" | "in";
  contactWhatsapp?: string;
  contactEmail?: string;
  contactPhone?: string;
}

const RECENT_KEY = "rarehaul-recently-viewed-v1";

export default function ProductPurchase({
  product, sizeChart, settings,
}: {
  product: SeedProduct;
  sizeChart: SeedSizeChart | null;
  settings: PurchaseSettings;
}) {
  const t = useT();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { addLine, openBag } = useBag();
  const [notice, setNotice] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [wishlisted, setWishlisted] = useState(false);

  // Recently viewed (localStorage, newest first, max 8, de-duplicated).
  useEffect(() => {
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      const list: string[] = raw ? (JSON.parse(raw) as string[]) : [];
      const next = [product.handle, ...list.filter((h) => h !== product.handle)].slice(0, 8);
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch { /* ignore */ }
    setWishlisted(isWishlisted(product.handle));
  }, [product.handle]);

  const colourAxis = product.optionNames.includes("Colour") ? "Colour" : null;
  const sizeAxis = product.optionNames.includes("Size") ? "Size" : null;
  const colours = product.optionValues.Colour ?? [];
  // Sizes in size-chart order when a chart exists, else option order.
  const chartOrder = sizeChart ? new Map(sizeChart.sizes.map((s, i) => [s.label, i])) : null;
  const sizes = useMemo(() => {
    const list = [...(product.optionValues.Size ?? [])];
    if (chartOrder) list.sort((a, b) => (chartOrder.get(a.value) ?? 999) - (chartOrder.get(b.value) ?? 999));
    return list;
  }, [product, chartOrder]);

  const selectedVariantId = searchParams.get("variant");
  const selected = useMemo(
    () => product.variants.find((v) => v.id === selectedVariantId),
    [product, selectedVariantId]
  );
  const selectedColour = selected?.optionValues.Colour;
  const selectedSize = selected?.optionValues.Size;

  const pick = (updates: Partial<Record<string, string>>) => {
    const next = { ...(selected?.optionValues ?? {}), ...updates };
    const match = product.variants.find((v) =>
      Object.entries(next).every(([axis, value]) => v.optionValues[axis] === value)
    ) ?? product.variants.find((v) =>
      Object.entries(updates).every(([axis, value]) => v.optionValues[axis] === value)
    );
    if (match) router.replace(`/products/${product.handle}?variant=${match.id}`, { scroll: false });
  };

  const missing: string[] = [];
  if (colourAxis && !selectedColour) missing.push(t("product.select_colour"));
  if (sizeAxis && !selectedSize) missing.push(t("product.select_size"));
  const canAdd = missing.length === 0 && selected != null && selected.stock > 0;

  const maxQty = selected ? Math.min(settings.maxQuantityPerItem, selected.stock) : settings.maxQuantityPerItem;
  const onAdd = () => {
    if (!selected) return;
    const result = addLine(selected.id, product.handle, Math.min(quantity, maxQty));
    if (result.ok) {
      setNotice(null);
      openBag();
    } else {
      setNotice(result.message ?? "Could not add to bag.");
    }
  };

  const chart = sizeChart ?? undefined;
  const sizesWithStock = sizes.map((s) => {
    const variantsForSize = product.variants.filter((v) => v.optionValues.Size === s.value);
    const available = variantsForSize.some((v) => v.stock > 0);
    const inSelectedColour = selectedColour
      ? variantsForSize.find((v) => v.optionValues.Colour === selectedColour)
      : undefined;
    return { ...s, available, selectedVariant: inSelectedColour };
  });

  return (
    <div className="space-y-5">
      <div>
        <p className="text-[var(--color-text-muted)]">{product.productType}</p>
        <h1 className="text-3xl md:text-4xl font-extrabold uppercase leading-none mt-1">{product.title}</h1>
        <p className="mt-3 text-[var(--color-text-secondary)]">{product.description}</p>
      </div>

      <div aria-live="polite">
        {selected ? (
          <p className="text-xl font-bold">
            {formatBDT(selected.pricePaisa)}{" "}
            {selected.compareAtPaisa && selected.compareAtPaisa > selected.pricePaisa && (
              <>
                <s className="text-[var(--color-text-muted)] font-normal">{formatBDT(selected.compareAtPaisa)}</s>{" "}
                <span className="text-[var(--color-sale)] text-base">
                  {t("product.save", { amount: formatBDT(selected.compareAtPaisa - selected.pricePaisa) })}
                </span>
              </>
            )}
          </p>
        ) : (
          <p className="text-xl font-bold">{t("product.from_price", { price: formatBDT(Math.min(...product.variants.map((v) => v.pricePaisa))) })}</p>
        )}
      </div>

      {colourAxis && (
        <fieldset>
          <legend className="font-semibold">{t("product.select_colour")}{selectedColour ? `: ${selectedColour}` : ""}</legend>
          <div className="flex gap-3 mt-2" role="group" aria-label={t("product.select_colour")}>
            {colours.map((c) => {
              const hasStock = product.variants.some((v) => v.optionValues.Colour === c.value && v.stock > 0);
              const thumb = product.images.find((i) => i.colours.includes(c.value));
              return (
                <button
                  key={c.value}
                  type="button"
                  className={`swatch ${hasStock ? "" : "swatch--unavailable"}`}
                  style={thumb ? { backgroundImage: `url(${thumb.url})`, backgroundSize: "cover", backgroundPosition: "center" } : { backgroundColor: c.swatchHex ?? "var(--color-border)" }}
                  aria-label={`${t("product.select_colour")}: ${c.value}${hasStock ? "" : ` (${t("product.sold_out")})`}`}
                  aria-pressed={selectedColour === c.value}
                  onClick={() => pick({ Colour: c.value })}
                />
              );
            })}
          </div>
        </fieldset>
      )}

      {sizeAxis && (
        <fieldset>
          <legend className="font-semibold flex items-center justify-between w-full">
            <span>{t("product.select_size")}{selectedSize ? `: ${selectedSize}` : ""}</span>
            {chart && <SizeGuideModal chart={chart} selectedSize={selectedSize} defaultUnit={settings.defaultUnit ?? "cm"} contact={{ whatsapp: settings.contactWhatsapp, email: settings.contactEmail, phone: settings.contactPhone }} />}
          </legend>
          <div className="flex flex-wrap gap-2 mt-2" role="group" aria-label={t("product.select_size")}>
            {sizesWithStock.map((s) => (
              <button
                key={s.value}
                type="button"
                className={`size-pill ${s.available ? "" : "size-pill--oos"}`}
                aria-pressed={selectedSize === s.value}
                aria-label={`${t("product.select_size")} ${s.value}${s.available ? "" : ` (${t("product.sold_out")})`}`}
                onClick={() => pick({ Size: s.value })}
              >
                {s.value}
              </button>
            ))}
          </div>
          {!chart && product.sizeChart && (
            <p className="text-sm text-[var(--color-text-muted)] mt-2">Size guide not available for this size.</p>
          )}
        </fieldset>
      )}

      {selected && (
        <div aria-live="polite" className="text-sm">
          {selected.stock === 0 ? (
            <p className="text-[var(--color-sale)] font-semibold">{t("product.sold_out")}</p>
          ) : selected.stock <= 2 ? (
            <p className="text-[var(--color-sale)] font-semibold">{t("product.only_left", { count: selected.stock })} — {t("product.ships_in")}</p>
          ) : (
            <p className="text-[var(--color-success)] font-semibold">{t("product.in_stock")}</p>
          )}
          <p className="text-[var(--color-text-muted)] mt-1">SKU: {selected.sku}</p>
        </div>
      )}
      {selected && selected.stock === 0 && (
        <NotifyMeForm variantId={selected.id} productHandle={product.handle} />
      )}

      <div className="flex items-center gap-3">
        <label htmlFor="pdp-qty" className="font-semibold">{t("product.qty")}</label>
        <select
          id="pdp-qty"
          value={Math.min(quantity, Math.max(1, maxQty))}
          onChange={(e) => setQuantity(Number(e.target.value))}
          disabled={maxQty < 1}
          className="border border-[var(--color-border)] rounded px-3 py-2"
        >
          {Array.from({ length: Math.max(1, maxQty) }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
        </select>
        {selected && selected.stock > 0 && selected.stock < settings.maxQuantityPerItem && (
          <span className="text-sm text-[var(--color-text-muted)]">{t("product.only_left", { count: selected.stock })}</span>
        )}
      </div>

      <div className="flex gap-3">
        <button type="button" className="btn flex-1" disabled={!canAdd} onClick={onAdd}>
          {t("product.add_to_bag")}
        </button>
        <button
          type="button"
          aria-label={wishlisted ? "Remove from wishlist" : "Save to wishlist"}
          aria-pressed={wishlisted}
          onClick={() => {
            setWishlisted(toggleWishlist(product.handle));
          }}
          className="w-14 shrink-0 border border-[var(--color-border)] rounded-full text-2xl"
        >
          {wishlisted ? "♥" : "♡"}
        </button>
      </div>
      {missing.length > 0 && (
        <p role="alert" className="text-sm text-[var(--color-sale)]">
          {missing.join(" ")}
        </p>
      )}
      {notice && <p role="alert" className="text-sm text-[var(--color-sale)]">{notice}</p>}

      <div className="border-t border-[var(--color-border)] pt-4 text-sm space-y-1">
        <p><strong>Delivery:</strong> {settings.deliveryText}</p>
        <p><strong>Returns:</strong> {settings.returnsText}</p>
        <p><strong>Payment:</strong> {settings.paymentText}</p>
      </div>

      <details className="border-t border-[var(--color-border)] pt-4">
        <summary className="font-semibold cursor-pointer">{t("product.description")}</summary>
        <p className="text-sm mt-2">{product.description}</p>
      </details>
      <details className="border-t border-[var(--color-border)] pt-4">
        <summary className="font-semibold cursor-pointer">{t("product.details_specs")}</summary>
        <ul className="text-sm mt-2 space-y-1">
          <li>{t("product.brand")}: {product.brand}</li>
          <li>{t("product.product_type")}: {product.productType}</li>
          <li>{t("product.gender")}: {product.gender}</li>
          {product.ageGroup && <li>{t("product.age_group")}: {product.ageGroup}</li>}
          <li>{t("product.tags")}: {product.tags.join(", ")}</li>
        </ul>
      </details>
      <details className="border-t border-[var(--color-border)] pt-4">
        <summary className="font-semibold cursor-pointer">{t("product.materials_care")}</summary>
        <p className="text-sm mt-2">{t("product.materials_care_text")}</p>
      </details>
      <details className="border-t border-[var(--color-border)] pt-4">
        <summary className="font-semibold cursor-pointer">{t("product.shipping_returns")}</summary>
        <p className="text-sm mt-2">{t("product.shipping_returns_text")}</p>
      </details>

      {settings.reviewsEnabled && (
        <section aria-label={t("product.reviews")} className="border-t border-[var(--color-border)] pt-4">
          <h2 className="font-semibold">{t("product.reviews")}</h2>
          <p className="text-sm text-[var(--color-text-muted)] mt-2">{t("product.reviews_coming_soon")}</p>
        </section>
      )}
    </div>
  );
}
