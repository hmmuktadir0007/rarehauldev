"use client";
/**
 * PDP image gallery (spec §3.5): main image with zoom on hover (desktop),
 * swipe carousel (mobile), thumbnails on the left (desktop) and below
 * (mobile). The active image follows the selected colour when the parent
 * passes a colour-filtered image list.
 */
import Image from "next/image";
import { useRef, useState } from "react";
import type { SeedImage } from "@/lib/catalog";

export default function ProductGallery({ images, title }: { images: SeedImage[]; title: string }) {
  const [active, setActive] = useState(0);
  const [zooming, setZooming] = useState(false);
  const [origin, setOrigin] = useState("50% 50%");
  const touchX = useRef<number | null>(null);

  const current = images[Math.min(active, images.length - 1)] ?? images[0];
  if (!current) return null;

  const onMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    setOrigin(`${x}% ${y}%`);
  };

  const onTouchStart = (e: React.TouchEvent) => {
    touchX.current = e.touches[0].clientX;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    if (touchX.current === null) return;
    const dx = e.changedTouches[0].clientX - touchX.current;
    if (Math.abs(dx) > 40) {
      setActive((a) => Math.max(0, Math.min(images.length - 1, a + (dx < 0 ? 1 : -1))));
    }
    touchX.current = null;
  };

  const thumbs = (
    <div className="flex lg:flex-col gap-2 mt-2 lg:mt-0 overflow-x-auto lg:overflow-visible" role="list" aria-label="Product images">
      {images.map((img, i) => (
        <button
          key={img.id}
          type="button"
          role="listitem"
          aria-label={`View image ${i + 1} of ${images.length}`}
          aria-pressed={i === active}
          onClick={() => setActive(i)}
          className={`shrink-0 w-20 h-20 overflow-hidden bg-[var(--color-surface)] border-2 ${i === active ? "border-[var(--color-primary)]" : "border-transparent"}`}
        >
          <Image src={img.url} alt={img.altText} width={160} height={160} loading="lazy" className="w-full h-full object-cover" />
        </button>
      ))}
    </div>
  );

  return (
    <div className="flex flex-col-reverse lg:flex-row gap-2">
      <div className="hidden lg:block">{thumbs}</div>
      <div className="flex-1">
        <div
          className="bg-[var(--color-surface)] aspect-square overflow-hidden relative"
          onMouseEnter={() => setZooming(true)}
          onMouseLeave={() => setZooming(false)}
          onMouseMove={onMouseMove}
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
        >
          <Image
            key={current.id}
            src={current.url}
            alt={current.altText}
            width={1200}
            height={1200}
            priority
            sizes="(max-width: 1024px) 100vw, 50vw"
            className="w-full h-full object-cover transition-transform duration-200"
            style={zooming ? { transform: "scale(2)", transformOrigin: origin } : undefined}
          />
          {images.length > 1 && (
            <>
              <button
                type="button"
                aria-label="Previous image"
                onClick={() => setActive((a) => (a - 1 + images.length) % images.length)}
                className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white shadow font-bold"
              >
                ‹
              </button>
              <button
                type="button"
                aria-label="Next image"
                onClick={() => setActive((a) => (a + 1) % images.length)}
                className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white shadow font-bold"
              >
                ›
              </button>
            </>
          )}
        </div>
        <div className="lg:hidden">{thumbs}</div>
        <p className="sr-only">{title}</p>
      </div>
    </div>
  );
}
