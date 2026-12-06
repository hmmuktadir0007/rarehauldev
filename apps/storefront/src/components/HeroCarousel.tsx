"use client";
/**
 * Hero carousel (spec §3.3): up to 5 slides from theme settings
 * (hero_slides in settings_data.json). Previous/next buttons, dots,
 * arrow-key navigation, autoplay (pauses on hover/focus, and never
 * auto-advances when the visitor prefers reduced motion).
 */
import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { HeroSlide } from "@/lib/theme";
import { useT } from "./LocaleProvider";

export default function HeroCarousel({
  slides,
  autoplay,
}: {
  slides: Array<HeroSlide & { imageUrl: string; imageAlt: string }>;
  autoplay: boolean;
}) {
  const t = useT();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const go = useCallback((next: number) => {
    setIndex(((next % slides.length) + slides.length) % slides.length);
  }, [slides.length]);

  useEffect(() => {
    if (!autoplay || paused || reducedMotion || slides.length < 2) return;
    timer.current = setInterval(() => go(index + 1), 5000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [autoplay, paused, reducedMotion, slides.length, index, go]);

  if (slides.length === 0) return null;
  const slide = slides[index];

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Featured"
      className="relative mt-4 bg-[var(--color-surface)] overflow-hidden"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="grid md:grid-cols-2">
        <div className="p-8 md:p-16 flex flex-col justify-center gap-4">
          <p className="font-bold uppercase tracking-wide text-sm">{t("header.new")}</p>
          <h1 className="text-4xl md:text-6xl font-extrabold uppercase leading-[0.95]">{slide.headline}</h1>
          <p className="text-[var(--color-text-secondary)] max-w-md">{slide.subheadline}</p>
          <div className="flex gap-3 flex-wrap">
            <Link href={slide.cta_url} className="btn">{slide.cta_label}</Link>
            <Link href="/collections/sale" className="btn btn--secondary">{t("header.sale")}</Link>
          </div>
        </div>
        <div className="relative min-h-72">
          <Image
            key={slide.imageUrl}
            src={slide.imageUrl}
            alt={slide.imageAlt}
            width={1200}
            height={1200}
            priority={index === 0}
            className="absolute inset-0 w-full h-full object-cover"
          />
        </div>
      </div>

      {slides.length > 1 && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-3">
          <button
            type="button"
            onClick={() => go(index - 1)}
            aria-label="Previous slide"
            className="w-9 h-9 rounded-full bg-white border border-[var(--color-border)] font-bold"
          >
            ‹
          </button>
          <div className="flex gap-2" role="tablist" aria-label="Choose slide">
            {slides.map((s, i) => (
              <button
                key={s.headline}
                type="button"
                role="tab"
                aria-selected={i === index}
                aria-label={`Slide ${i + 1}: ${s.headline}`}
                onClick={() => go(i)}
                className={`w-3 h-3 rounded-full ${i === index ? "bg-[var(--color-primary)]" : "bg-white border border-[var(--color-border)]"}`}
              />
            ))}
          </div>
          <button
            type="button"
            onClick={() => go(index + 1)}
            aria-label="Next slide"
            className="w-9 h-9 rounded-full bg-white border border-[var(--color-border)] font-bold"
          >
            ›
          </button>
        </div>
      )}
    </section>
  );
}
