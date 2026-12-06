"use client";
import Link from "next/link";
import Image from "next/image";
import { formatBDT } from "@ecommerce/core/money";
import { useBag } from "./BagProvider";

/** Bag drawer (spec §3.6): slides in from the right on Add to Bag. */
export default function BagDrawer() {
  const { lines, isOpen, closeBag, subtotalPaisa, removeLine, setQuantity, catalogProducts } = useBag();
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Shopping bag">
      <div className="absolute inset-0 bg-black/40" onClick={closeBag} />
      <aside className="absolute right-0 top-0 h-full w-full max-w-md bg-white flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-border)]">
          <h2 className="text-lg font-bold uppercase">Your Bag ({lines.reduce((n, l) => n + l.quantity, 0)})</h2>
          <button type="button" onClick={closeBag} aria-label="Close bag" className="text-2xl leading-none">×</button>
        </div>
        {lines.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-4 px-6 text-center">
            <p className="text-[var(--color-text-muted)]">Your bag is empty.</p>
            <Link href="/collections/new" onClick={closeBag} className="btn">Shop New Arrivals</Link>
          </div>
        ) : (
          <>
            <ul className="flex-1 overflow-y-auto px-6 py-4 space-y-6">
              {lines.map((line) => {
                const product = catalogProducts.find((p) => p.handle === line.productHandle);
                const variant = product?.variants.find((v) => v.id === line.variantId);
                if (!product || !variant) return null;
                const image = product.images.find((i) => i.colours.includes(variant.optionValues.Colour ?? "")) ?? product.images[0];
                return (
                  <li key={line.variantId} className="flex gap-4">
                    <Image src={image.url} alt={image.altText} width={120} height={120} className="w-24 h-24 object-cover bg-[var(--color-surface)]" />
                    <div className="flex-1">
                      <p className="font-bold uppercase leading-tight">{product.title}</p>
                      <p className="text-sm text-[var(--color-text-muted)]">
                        {Object.values(variant.optionValues).join(" / ")}
                      </p>
                      <div className="flex items-center gap-3 mt-2">
                        <label className="sr-only" htmlFor={`qty-${line.variantId}`}>Quantity</label>
                        <select
                          id={`qty-${line.variantId}`}
                          value={line.quantity}
                          onChange={(e) => setQuantity(line.variantId, Number(e.target.value))}
                          className="border border-[var(--color-border)] rounded px-2 py-1"
                        >
                          {Array.from({ length: Math.min(10, variant.stock) }, (_, i) => i + 1).map((n) => (
                            <option key={n} value={n}>{n}</option>
                          ))}
                        </select>
                        <button type="button" onClick={() => removeLine(line.variantId)} className="text-sm underline text-[var(--color-text-muted)]">
                          Remove
                        </button>
                      </div>
                    </div>
                    <p className="font-semibold">{formatBDT(variant.pricePaisa * line.quantity)}</p>
                  </li>
                );
              })}
            </ul>
            <div className="border-t border-[var(--color-border)] px-6 py-4 space-y-3">
              <p className="flex justify-between font-bold"><span>Subtotal</span><span>{formatBDT(subtotalPaisa)}</span></p>
              <p className="text-sm text-[var(--color-text-muted)]">Delivery calculated at checkout. Free delivery on orders over ৳2,000.</p>
              <div className="flex gap-3">
                <Link href="/bag" onClick={closeBag} className="btn btn--secondary flex-1">View Bag</Link>
                <Link href="/checkout" onClick={closeBag} className="btn flex-1">Checkout</Link>
              </div>
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
