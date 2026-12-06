import { describe, it, expect } from "vitest";
import { createThemeEngine } from "../src/engine";
import { formatMoney, formatMoneyWithoutTrailingZeros } from "../src/money";

const baseFiles = {
  "snippets/price.liquid": "{{ p | money }}",
  "snippets/self.liquid": "{% render 'self' %}",
  "snippets/greet.liquid": "Hello {{ name | escape }}",
  "sections/hero.liquid": "<h2>{{ section.settings.heading }}</h2>{% render 'greet', name: section.settings.heading %}\n{% schema %}{\"name\": \"Hero\", \"settings\": [{\"type\": \"text\", \"id\": \"heading\", \"label\": \"Heading\", \"default\": \"Hi\"}]}{% endschema %}",
  "layout/theme.liquid": "<html><head><title>{{ page_title }}</title></head><body>{% section 'header' %}<main>{{ content_for_layout }}</main></body></html>",
  "sections/header.liquid": "<header>{{ shop.name }}</header>\n{% schema %}{\"name\": \"Header\", \"settings\": []}{% endschema %}",
};

function engine(files = baseFiles, opts: Record<string, unknown> = {}) {
  return createThemeEngine(files, {
    locales: { en: { "product.add_to_bag": "Add to Bag", "product.sold_out": "Sold out", "product.in_stock": "In stock", "product.only_left": "Only {{count}} left" }, bn: {} },
    globals: { shop: { name: "Rarehaul", currency: "BDT" }, settings: {}, routes: {}, localization: { language: { iso_code: "en" } } },
    ...opts,
  });
}

describe("money filters (spec §3A.4, integer paisa)", () => {
  it("formats BDT with the taka sign", () => {
    expect(formatMoney(125000)).toBe("৳1,250.00");
    expect(formatMoney(0)).toBe("৳0.00");
    expect(formatMoneyWithoutTrailingZeros(125000)).toBe("৳1,250");
    expect(formatMoneyWithoutTrailingZeros(125050)).toBe("৳1,250.5"); // Shopify semantics: drops trailing zeros
  });

  it("renders money through Liquid", async () => {
    const e = engine();
    expect(await e.renderSource("{{ 125000 | money }}", {})).toBe("৳1,250.00");
    expect(await e.renderSource("{{ 125000 | money_without_currency }}", {})).toBe("1,250.00");
    expect(await e.renderSource("{{ 125000 | money_with_currency }}", {})).toBe("৳1,250.00 BDT");
  });
});

describe("escaping + raw (spec §3A.2)", () => {
  it("escapes output by default", async () => {
    const e = engine();
    expect(await e.renderSource(`{{ "<b>x</b>" }}`, {})).toBe("&lt;b&gt;x&lt;/b&gt;");
    expect(await e.renderSource(`{{ "<script>alert(1)</script>" }}`, {})).toBe(
      "&lt;script&gt;alert(1)&lt;/script&gt;",
    );
  });

  it("raw filter outputs unescaped HTML", async () => {
    const e = engine();
    expect(await e.renderSource(`{{ "<b>x</b>" | raw }}`, {})).toBe("<b>x</b>");
  });

  it("img_tag output is not double-escaped and carries alt", async () => {
    const e = engine();
    const html = await e.renderSource(
      `{{ image | img_tag: image.alt }}`, 
      { image: { url: "/img/a.jpg", alt: "A tee" } },
    );
    expect(html).toContain('<img src="/img/a.jpg"');
    expect(html).toContain('alt="A tee"');
    expect(html).not.toContain("&lt;img");
  });
});

describe("render tag + depth cap (spec §3A.2, §3A.14)", () => {
  it("resolves short snippet names", async () => {
    const e = engine();
    expect(await e.renderSource("{% render 'price', p: 125000 %}", {})).toBe("৳1,250.00");
  });

  it("blocks a snippet calling itself at depth 10", async () => {
    const e = engine();
    await expect(e.renderSource("{% render 'self' %}", {})).rejects.toThrow(/nesting exceeded/);
  });

  it("errors on an unknown filter", async () => {
    const e = engine();
    await expect(e.renderSource("{{ x | nosuchfilter }}", { x: 1 })).rejects.toThrow(/nosuchfilter/);
  });

  it("errors on Liquid syntax errors with line info", async () => {
    const e = engine();
    try {
      await e.renderSource("line1\n{{ x | nosuchfilter }}", { x: 1 });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).toMatch(/line:2/);
    }
  });
});

describe("for-loop cap (spec §3A.2)", () => {
  it("renders loops under the cap", async () => {
    const e = engine();
    expect(await e.renderSource("{% for i in (1..3) %}{{ i }}{% endfor %}", {})).toBe("123");
  });

  it("throws over 1,000 iterations", async () => {
    const e = engine();
    const big = Array.from({ length: 1001 }, (_, i) => i);
    await expect(
      e.renderSource("{% for i in items %}{{ i }}{% endfor %}", { items: big }),
    ).rejects.toThrow(/1,000-iteration/);
  });

  it("supports limit/offset/reversed and forloop", async () => {
    const e = engine();
    // Liquid applies limit/offset first, then reversed: [2,3] reversed → [3,2].
    expect(
      await e.renderSource(
        "{% for i in items limit: 2 offset: 1 reversed %}{{ i }}:{{ forloop.index }};{% endfor %}",
        { items: [1, 2, 3, 4] },
      ),
    ).toBe("3:1;2:2;");
  });
});

describe("sections + page render (spec §3A.6)", () => {
  it("renders a template's sections in order with schema defaults", async () => {
    const e = engine();
    const result = await e.renderPage(
      {
        sections: {
          hero: { type: "hero", settings: { heading: "Sale!" }, blocks: {}, block_order: [] },
          hidden: { type: "hero", settings: {}, blocks: {}, block_order: [], disabled: true },
        },
        order: ["hero", "hidden"],
      },
      { page_title: "Home" },
    );
    expect(result.html).toContain("<h2>Sale!</h2>");
    expect(result.html).toContain("Hello Sale!");
    expect(result.html).toContain("<header>Rarehaul</header>");
    expect(result.html).toContain("<title>Home</title>");
    expect(result.sectionErrors).toEqual([]);
  });

  it("skips a missing section type and records the error (page still renders)", async () => {
    const e = engine();
    const result = await e.renderPage(
      {
        sections: {
          hero: { type: "hero", settings: {}, blocks: {}, block_order: [] },
          gone: { type: "deleted-section", settings: {}, blocks: {}, block_order: [] },
        },
        order: ["hero", "gone"],
      },
      { page_title: "Home" },
    );
    expect(result.html).toContain("<h2>Hi</h2>"); // schema default
    expect(result.missingSections).toContain("deleted-section");
    expect(result.sectionErrors).toHaveLength(1);
  });

  it("section timeout surfaces as a section error, not a page failure", async () => {
    const slowFiles = {
      ...baseFiles,
      "sections/slow.liquid": "{% for i in (1..2000000) %}{{ i }}{% endfor %}",
      "layout/theme.liquid": "<html><body>{{ content_for_layout }}</body></html>",
    };
    const e = createThemeEngine(slowFiles, { sectionTimeoutMs: 50, pageTimeoutMs: 5000 });
    const result = await e.renderPage(
      { sections: { s: { type: "slow", settings: {}, blocks: {}, block_order: [] } }, order: ["s"] },
      {},
    );
    expect(result.sectionErrors).toHaveLength(1);
    expect(result.sectionErrors[0].error).toMatch(/limit/);
  });
});

describe("sandbox (spec §3A.2)", () => {
  it("cannot read files outside the theme map", async () => {
    const e = engine();
    await expect(
      e.renderSource("{% render '../secret' %}", {}),
    ).rejects.toThrow();
  });

  it("has no access to environment or process", async () => {
    const e = engine();
    const out = await e.renderSource("{{ process }} {{ env }}", {});
    expect(out).toBe(" ");
  });
});

describe("i18n + date (spec §3A.4)", () => {
  it("t falls back to English, then the key", async () => {
    const e = engine();
    expect(await e.renderSource(`{{ 'product.add_to_bag' | t }}`, {})).toBe("Add to Bag");
    expect(await e.renderSource(`{{ 'no.such.key' | t }}`, {})).toBe("no.such.key");
  });

  it("t walks nested locale objects (real theme locale files are nested)", async () => {
    const nested = createThemeEngine(
      {},
      {
        locales: {
          en: { collection: { no_results: "No products match these filters", products_count: "{{ count }} products" }, product: { reviews: "Reviews" } } as never,
          bn: { collection: { no_results: "কোনো পণ্য মেলেনি" } } as never,
        },
        globals: {},
      },
    );
    expect(await nested.renderSource(`{{ 'collection.no_results' | t }}`, {})).toBe(
      "No products match these filters",
    );
    expect(await nested.renderSource(`{{ 'collection.products_count' | t: count: 3 }}`, {})).toBe("3 products");
    expect(await nested.renderSource(`{{ 'product.reviews' | t }}`, {})).toBe("Reviews");
  });

  it("date defaults to Asia/Dhaka", async () => {
    const e = engine();
    // 2026-12-06 00:30 UTC is 06:30 in Dhaka on the same date.
    const out = await e.renderSource(`{{ "2026-12-06T00:30:00Z" | date: "%Y-%m-%d %H:%M" }}`, {});
    expect(out).toBe("2026-12-06 06:30");
  });
});

describe("paginate + form + content_for tags", () => {
  it("paginates a collection and exposes the paginate object", async () => {
    const e = engine();
    const items = Array.from({ length: 5 }, (_, i) => ({ n: i + 1 }));
    const out = await e.renderSource(
      "{% paginate collection.products by 2 %}{% for p in collection.products %}{{ p.n }}{% endfor %} page {{ paginate.current_page }}/{{ paginate.pages }}{% endpaginate %}",
      { collection: { products: items }, request: { page: 2 } },
    );
    expect(out).toBe("34 page 2/3");
  });

  it("form renders a contact form", async () => {
    const e = engine();
    const out = await e.renderSource("{% form 'contact' %}<input name='x'>{% endform %}", {});
    expect(out).toContain('<form action="/contact" method="post">');
  });
});
