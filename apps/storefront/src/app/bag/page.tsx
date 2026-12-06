"use client";
/**
 * Bag page (spec §3.6): line items with edit (change size, colour,
 * quantity) and remove, coupon field (format validated only — no
 * discount engine until Phase 8), order summary. Stock is re-checked
 * on load and on every change. Checkout itself lands in Phase 6.
 */
import Link from "next/link";
import Image from "next/image";
import { useState } from "react";
import { formatBDT } from "@ecommerce/core/money";
import { validateCouponFormat } from "@ecommerce/core/storefront";
import { useBag } from "@/components/BagProvider";
import { useT } from "@/components/LocaleProvider";
import { settings } from "@/lib/catalog";

export default function BagPage() {
  const t = useT();
  const { lines, subtotalPaisa, removeLine, setQuantity, changeVariant, catalogProducts } = useBag();
  const [coupon, setCoupon] = useState("");
  const [couponError, setCouponError] = useState<string | null>(null);
  const [couponNote, setCouponNote] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const delivery =
    subtotalPaisa >= 200000 ? 0 : settings.deliveryChargeInsideDhakaPaisa;
  const total = subtotalPaisa + delivery;

  // Lines whose variant vanished or sold out since they were added.
  const problems = lines.filter((l) => {
    const p = catalogProducts.find((x) => x.handle === l.productHandle);
    const v = p?.variants.find((x) => x.id === l.variantId);
    return !v || v.stock < l.quantity;
  });

  const applyCoupon = (e: React.FormEvent) => {
    e.preventDefault();
    const result = validateCouponFormat(coupon);
    if (!result.ok) {
      setCouponError(t("cart.coupon_invalid"));
      setCouponNote(false);
      return;
    }
    setCouponError(null);
    setCouponNote(true); // format is valid; discounts themselves arrive in Phase 8
  };

  return (
    <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 py-6">
      <h1 className="text-3xl font-extrabold uppercase">{t("cart.your_bag")}</h1>
      {lines.length === 0 ? (
        <div className="text-center py-20">
          <p className="text-lg">{t("cart.empty")}</p>
          <Link href="/collections/new" className="btn mt-4">{t("cart.bag_empty_cta")}</Link>
        </div>
      ) : (
        <div className="grid lg:grid-cols-[1fr_360px] gap-10 mt-6">
          <div>
            {problems.length > 0 && (
              <p role="alert" className="bg-[var(--color-warning-bg)] border border-[var(--color-warning)] p-4 mb-4 text-sm">
                {t("cart.bag_changed")}
              </p>
            )}
            {editError && (
              <p role="alert" className="text-sm text-[var(--color-sale)] mb-4">{editError}</p>
            )}
            <ul className="space-y-6">
              {lines.map((line) => {
                const product = catalogProducts.find((p) => p.handle === line.productHandle);
                const variant = product?.variants.find((v) => v.id === line.variantId);
                if (!product || !variant) {
                  return (
                    <li key={line.variantId} className="border border-[var(--color-border)] p-4">
                      <p>{t("cart.item_unavailable")}</p>
                      <button type="button" onClick={() => removeLine(line.variantId)} className="underline text-sm mt-2">{t("cart.remove")}</button>
                    </li>
                  );
                }
                const image = product.images.find((i) => i.colours.includes(variant.optionValues.Colour ?? "")) ?? product.images[0];
                const overStock = line.quantity > variant.stock;
                const colours = product.optionValues.Colour ?? [];
                const sizes = product.optionValues.Size ?? [];
                return (
                  <li key={line.variantId} className="flex gap-4 border-b border-[var(--color-border)] pb-6">
                    <Link href={`/products/${product.handle}?variant=${variant.id}`}>
                      <Image src={image.url} alt={image.altText} width={160} height={160} className="w-28 h-28 object-cover bg-[var(--color-surface)]" />
                    </Link>
                    <div className="flex-1">
                      <Link href={`/products/${product.handle}?variant=${variant.id}`} className="font-bold uppercase">{product.title}</Link>
                      <p className="text-sm text-[var(--color-text-muted)]">{Object.values(variant.optionValues).join(" / ")}</p>
                      <p className="text-sm text-[var(--color-text-muted)]">SKU: {variant.sku}</p>
                      {overStock && (
                        <p role="alert" className="text-sm text-[var(--color-sale)] mt-1">{t("cart.only_left_bag", { count: Math.max(0, variant.stock) })}</p>
                      )}
                      <div className="flex flex-wrap items-center gap-3 mt-3">
                        {colours.length > 1 && (
                          <span>
                            <label htmlFor={`bag-colour-${line.variantId}`} className="sr-only">{t("collection.colour")}</label>
                            <select
                              id={`bag-colour-${line.variantId}`}
                              value={variant.optionValues.Colour ?? ""}
                              onChange={(e) => {
                                const next = product.variants.find((v) =>
                                  v.optionValues.Colour === e.target.value &&
                                  v.optionValues.Size === variant.optionValues.Size
                                ) ?? product.variants.find((v) => v.optionValues.Colour === e.target.value);
                                if (!next) return;
                                const r = changeVariant(line.variantId, next.id);
                                setEditError(r.ok ? null : (r.message ?? null));
                              }}
                              className="border border-[var(--color-border)] rounded px-2 py-1 text-sm"
                            >
                              {colours.map((c) => <option key={c.value} value={c.value}>{c.value}</option>)}
                            </select>
                          </span>
                        )}
                        {sizes.length > 1 && (
                          <span>
                            <label htmlFor={`bag-size-${line.variantId}`} className="sr-only">{t("collection.size")}</label>
                            <select
                              id={`bag-size-${line.variantId}`}
                              value={variant.optionValues.Size ?? ""}
                              onChange={(e) => {
                                const next = product.variants.find((v) =>
                                  v.optionValues.Size === e.target.value &&
                                  v.optionValues.Colour === variant.optionValues.Colour
                                );
                                if (!next) return;
                                const r = changeVariant(line.variantId, next.id);
                                setEditError(r.ok ? null : (r.message ?? null));
                              }}
                              className="border border-[var(--color-border)] rounded px-2 py-1 text-sm"
                            >
                              {sizes.map((s) => <option key={s.value} value={s.value}>{s.value}</option>)}
                            </select>
                          </span>
                        )}
                        <label htmlFor={`bag-qty-${line.variantId}`} className="sr-only">{t("cart.quantity")}</label>
                        <select
                          id={`bag-qty-${line.variantId}`}
                          value={Math.min(line.quantity, Math.max(1, variant.stock))}
                          onChange={(e) => setQuantity(line.variantId, Number(e.target.value))}
                          className="border border-[var(--color-border)] rounded px-2 py-1"
                        >
                          {Array.from({ length: Math.min(10, Math.max(1, variant.stock)) }, (_, i) => i + 1).map((n) => (
                            <option key={n} value={n}>{n}</option>
                          ))}
                        </select>
                        <button type="button" onClick={() => removeLine(line.variantId)} className="text-sm underline text-[var(--color-text-muted)]">{t("cart.remove")}</button>
                      </div>
                    </div>
                    <p className="font-semibold">{formatBDT(variant.pricePaisa * line.quantity)}</p>
                  </li>
                );
              })}
            </ul>
          </div>
          <aside aria-label={t("cart.order_summary")} className="bg-[var(--color-surface)] p-6 h-fit lg:sticky lg:top-24">
            <h2 className="font-bold uppercase">{t("cart.order_summary")}</h2>
            <dl className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between"><dt>{t("cart.subtotal")}</dt><dd className="font-semibold">{formatBDT(subtotalPaisa)}</dd></div>
              <div className="flex justify-between"><dt>{t("cart.delivery")}</dt><dd className="font-semibold">{delivery === 0 ? t("cart.free") : formatBDT(delivery)}</dd></div>
              <div className="flex justify-between border-t border-[var(--color-border)] pt-2 text-base"><dt className="font-bold">{t("cart.total")}</dt><dd className="font-bold">{formatBDT(total)}</dd></div>
            </dl>
            <form className="mt-4 flex gap-2" onSubmit={applyCoupon} noValidate>
              <label htmlFor="coupon" className="sr-only">{t("cart.coupon")}</label>
              <input
                id="coupon" name="coupon" value={coupon} onChange={(e) => setCoupon(e.target.value)}
                placeholder={t("cart.coupon_placeholder")}
                aria-describedby={couponError ? "coupon-error" : couponNote ? "coupon-note" : undefined}
                aria-invalid={couponError ? true : undefined}
                className="border border-[var(--color-border)] rounded-full px-4 py-2 flex-1 min-w-0 bg-white"
              />
              <button type="submit" className="btn btn--secondary !py-2">{t("cart.apply")}</button>
            </form>
            {couponError && <p id="coupon-error" role="alert" className="text-sm text-[var(--color-sale)] mt-2">{couponError}</p>}
            {couponNote && <p id="coupon-note" role="status" className="text-sm text-[var(--color-text-muted)] mt-2">{t("cart.coupon_not_yet")}</p>}
            {!couponError && !couponNote && <p className="text-xs text-[var(--color-text-muted)] mt-2">{t("cart.coupon_not_yet")}</p>}
            <Link href="/checkout" className="btn w-full mt-4">{t("cart.checkout")}</Link>
            <p className="text-xs text-[var(--color-text-muted)] mt-2">{t("cart.checkout_note")}</p>
          </aside>
        </div>
      )}
    </div>
  );
}
