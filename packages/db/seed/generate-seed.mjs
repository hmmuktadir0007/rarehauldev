/**
 * Generates seed/seed-data.json (spec §18).
 * Seed data ONLY — production code paths never contain placeholder content.
 * Run: node seed/generate-seed.mjs
 * Requires argon2 (installed in the workspace) to hash the dev admin password.
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const argon2 = require("argon2");
const __dirname = dirname(fileURLToPath(import.meta.url));

const ADMIN_PASSWORD = process.env.ADMIN_SEED_PASSWORD || "Admin123456";
const ADMIN_EMAIL = process.env.ADMIN_SEED_EMAIL || "admin@store.local";

/** Tiny SVG placeholder image, coloured per variant colour (seed imagery only). */
function svgImage(hex, label) {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='1200' height='1200'><rect width='1200' height='1200' fill='${hex}'/><text x='600' y='620' font-family='Arial' font-size='72' fill='#ffffff' text-anchor='middle'>${label}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const COLOURS = {
  Black: "#111111", White: "#F5F5F5", Navy: "#1F2A44", Red: "#D30005",
  Olive: "#556B2F", Maroon: "#6B1F2A", Sky: "#7FB3D5", Pink: "#F2A7B8",
  Grey: "#757575", Yellow: "#FFB703", Teal: "#0E7C7B", Cream: "#FFF8EC",
};

/** Valid EAN-13 with a correct check digit, deterministic per index. */
function ean13(i) {
  const body = String(890000000000 + i * 7).padStart(12, "0").slice(0, 12);
  let sum = 0;
  for (let j = 0; j < 12; j++) sum += Number(body[11 - j]) * (j % 2 === 0 ? 3 : 1);
  return body + String((10 - (sum % 10)) % 10);
}

let barcodeSeq = 0;

function makeVariants(productCode, axes, basePricePaisa, opts = {}) {
  const [sizes, colours, materials] = axes;
  const variants = [];
  let n = 0;
  for (const size of sizes) {
    for (const colour of colours) {
      for (const material of materials || [null]) {
        const optionValues = { Size: size, Colour: colour };
        if (material) optionValues.Material = material;
        const key = [size, colour, material].filter(Boolean).join("|");
        const sku = [productCode, size, colour, material].filter(Boolean)
          .join("-").toUpperCase().replace(/[^A-Z0-9-]/g, "-");
        const price = basePricePaisa + (opts.priceJitter ? (n % 3) * 5000 : 0);
        const compareAt = opts.onSale && n % 2 === 0 ? price + 50000 : null;
        variants.push({
          id: `var-${productCode.toLowerCase()}-${n + 1}`,
          sku,
          optionValues,
          variantKey: key,
          pricePaisa: price,
          compareAtPaisa: compareAt,
          costPaisa: Math.round(price * 0.55),
          barcode: opts.withBarcodes ? ean13(++barcodeSeq) : null,
          weightGrams: opts.weightGrams || 180,
          stock: opts.lowStock && n === 0 ? 2 : 5 + ((n * 7) % 20),
          status: "active",
          imageColour: colour,
        });
        n++;
      }
    }
  }
  return variants;
}

function product(def) {
  const variants = makeVariants(def.code, def.axes, def.pricePaisa, def);
  const colours = [...new Set(variants.map((v) => v.optionValues.Colour))];
  return {
    id: `prod-${def.handle}`,
    handle: def.handle,
    title: def.title,
    description: def.description,
    status: def.status || "active",
    brand: def.brand || "Rarehaul",
    vendor: "Rarehaul",
    category: def.category,
    productType: def.productType,
    tags: def.tags,
    gender: def.gender,
    ageGroup: def.ageGroup || null,
    sizeChart: def.sizeChart || null,
    optionNames: Object.keys(variants[0].optionValues),
    optionValues: Object.fromEntries(
      Object.keys(variants[0].optionValues).map((axis) => [
        axis,
        [...new Set(variants.map((v) => v.optionValues[axis]))].map((value, i) => ({
          value,
          swatchHex: COLOURS[value] || null,
          order: i,
        })),
      ])
    ),
    images: colours.map((colour, i) => ({
      id: `img-${def.handle}-${i + 1}`,
      url: svgImage(COLOURS[colour] || "#111111", `${def.code} · ${colour}`),
      altText: `${def.title} in ${colour}`,
      width: 1200, height: 1200, fileSize: 2048, sortOrder: i,
      colours: [colour],
    })),
    variants,
    seoTitle: def.title,
    seoDescription: def.description.slice(0, 160),
    publishedAt: "2026-12-01T00:00:00.000Z",
  };
}

const products = [
  product({
    code: "TEE", handle: "classic-cotton-tee", title: "Classic Cotton Tee",
    description: "A wardrobe essential. Soft combed cotton, regular fit, ribbed crew neck. Pre-shrunk and garment-washed for everyday comfort in Dhaka weather.",
    category: "men", productType: "T-Shirt", gender: "men",
    tags: ["new", "bestseller", "cotton"],
    axes: [["XS", "S", "M", "L", "XL"], ["Black", "White", "Navy", "Red"], ["Cotton", "Linen"]],
    pricePaisa: 125000, onSale: true, withBarcodes: true, weightGrams: 180,
  }),
  product({
    code: "PANJABI", handle: "slim-fit-panjabi", title: "Slim Fit Panjabi",
    description: "A sharp slim-fit panjabi in breathable cotton, with a band collar and wooden buttons. Made for Eid mornings and wedding evenings.",
    category: "men", productType: "Panjabi", gender: "men",
    tags: ["eid", "festive"], sizeChart: "mens-tops-cm",
    axes: [["S", "M", "L", "XL"], ["White", "Navy"]],
    pricePaisa: 245000, withBarcodes: true, weightGrams: 320,
  }),
  product({
    code: "OXFORD", handle: "oxford-shirt", title: "Oxford Shirt",
    description: "Crisp Oxford weave shirt with a button-down collar. Tuck it in for the office or wear it open over a tee.",
    category: "men", productType: "Shirt", gender: "men",
    tags: ["office", "formal"],
    axes: [["S", "M", "L", "XL"], ["White", "Sky", "Grey"]],
    pricePaisa: 195000, onSale: true, weightGrams: 260,
  }),
  product({
    code: "KURTA", handle: "linen-kurta", title: "Linen Kurta",
    description: "Airy linen kurta with a relaxed drape and three-quarter sleeves. Cool, light and easy for warm afternoons.",
    category: "women", productType: "Kurta", gender: "women",
    tags: ["linen", "summer"], sizeChart: "mens-tops-cm",
    axes: [["S", "M", "L"], ["Cream", "Teal", "Maroon"]],
    pricePaisa: 275000, weightGrams: 300,
  }),
  product({
    code: "DRESS", handle: "floral-summer-dress", title: "Floral Summer Dress",
    description: "A breezy floral dress with a smocked waist and flutter sleeves. The one to reach for on a sunny day out.",
    category: "women", productType: "Dress", gender: "women",
    tags: ["new", "summer", "floral"],
    axes: [["XS", "S", "M", "L"], ["Pink", "Yellow"]],
    pricePaisa: 225000, onSale: true, weightGrams: 280,
  }),
  product({
    code: "DENIM", handle: "denim-jacket", title: "Denim Jacket",
    description: "A classic-fit denim jacket in mid-wash, with chest pockets and brass buttons. Ages well with every wear.",
    category: "women", productType: "Jacket", gender: "women",
    tags: ["denim", "bestseller"],
    axes: [["S", "M", "L"], ["Navy", "Black"]],
    pricePaisa: 345000, weightGrams: 620, lowStock: true,
  }),
  product({
    code: "FROCK", handle: "kids-party-frock", title: "Kids Party Frock",
    description: "A twirl-ready party frock with a layered skirt and soft cotton lining. Made for birthdays, Eid and every celebration in between.",
    category: "kids", productType: "Frock", gender: "kids", ageGroup: "2-8 years",
    tags: ["kids", "party", "new"],
    axes: [["2Y", "4Y", "6Y", "8Y"], ["Pink", "Red", "Sky"]],
    pricePaisa: 155000, onSale: true, weightGrams: 220,
  }),
  product({
    code: "POLO-K", handle: "kids-polo-shirt", title: "Kids Polo Shirt",
    description: "A soft pique polo with a ribbed collar, sized for active kids. Durable enough for the playground, smart enough for family photos.",
    category: "kids", productType: "Polo", gender: "kids", ageGroup: "2-8 years",
    tags: ["kids", "school"],
    axes: [["2Y", "4Y", "6Y", "8Y"], ["White", "Navy", "Yellow"]],
    pricePaisa: 95000, weightGrams: 160,
  }),
  product({
    code: "HOODIE", handle: "everyday-hoodie", title: "Everyday Hoodie",
    description: "A heavyweight fleece hoodie with a kangaroo pocket and drawstring hood. Your cold-morning companion.",
    category: "men", productType: "Hoodie", gender: "unisex",
    tags: ["winter", "bestseller"],
    axes: [["S", "M", "L", "XL"], ["Black", "Grey", "Olive"]],
    pricePaisa: 185000, weightGrams: 480,
  }),
  product({
    code: "JOGGER", handle: "everyday-joggers", title: "Everyday Joggers",
    description: "Tapered joggers in soft French terry with an elastic waist and cuffed ankles. Draft only — coming soon.",
    category: "men", productType: "Joggers", gender: "men",
    tags: ["coming-soon"], status: "draft",
    axes: [["S", "M", "L"], ["Black", "Grey"]],
    pricePaisa: 145000, weightGrams: 380,
  }),
];

const seed = {
  version: 1,
  generatedAt: new Date().toISOString(),
  note: "SEED DATA ONLY (spec §18). Production code paths must not contain placeholder content.",
  settings: {
    storeName: process.env.STORE_NAME || "Rarehaul",
    currency: "BDT",
    timezone: "Asia/Dhaka",
    deliveryChargeInsideDhakaPaisa: 7000,
    deliveryChargeOutsideDhakaPaisa: 12000,
    maxQuantityPerItem: 10,
    announcement: "Free delivery on orders over ৳2,000",
  },
  locations: [{ id: "loc-main", name: "Main Warehouse", address: "Dhaka, Bangladesh", isDefault: true }],
  categories: [
    { id: "cat-men", name: "Men", slug: "men", description: "Menswear — tees, shirts, panjabis and more.", parentId: null },
    { id: "cat-women", name: "Women", slug: "women", description: "Womenswear — kurtas, dresses, jackets and more.", parentId: null },
    { id: "cat-kids", name: "Kids", slug: "kids", description: "Kids 2–8 years — frocks, polos and everyday wear.", parentId: null },
  ],
  collections: [
    { id: "col-new", title: "New", handle: "new", kind: "automated", rules: { tag: "new" } },
    { id: "col-bestsellers", title: "Best sellers", handle: "best-sellers", kind: "automated", rules: { tag: "bestseller" } },
    { id: "col-sale", title: "Sale", handle: "sale", kind: "automated", rules: { compare_at_present: true } },
  ],
  sizeCharts: [
    {
      id: "mens-tops-cm",
      name: "Men's Tops",
      category: "Men",
      description: "Measure over a light shirt, tape level, in centimetres.",
      howToMeasure: "Chest: measure around the fullest part of the chest, keeping the tape level. Length: measure from the highest shoulder point to the hem.",
      status: "active",
      version: 1,
      measurements: [
        { name: "Chest", howToMeasure: "Around the fullest part of the chest", order: 0 },
        { name: "Shoulder", howToMeasure: "Seam to seam across the shoulders", order: 1 },
        { name: "Length", howToMeasure: "Highest shoulder point to hem", order: 2 },
        { name: "Sleeve", howToMeasure: "Shoulder seam to cuff", order: 3 },
      ],
      sizes: [
        { label: "S", order: 0 }, { label: "M", order: 1 }, { label: "L", order: 2 },
        { label: "XL", order: 3 }, { label: "XXL", order: 4 },
      ],
      cells: [
        { measurement: "Chest", size: "S", minCm: 96, maxCm: 100 }, { measurement: "Chest", size: "M", minCm: 101, maxCm: 105 },
        { measurement: "Chest", size: "L", minCm: 106, maxCm: 110 }, { measurement: "Chest", size: "XL", minCm: 111, maxCm: 116 },
        { measurement: "Chest", size: "XXL", minCm: 117, maxCm: 122 },
        { measurement: "Shoulder", size: "S", minCm: 42, maxCm: 43 }, { measurement: "Shoulder", size: "M", minCm: 44, maxCm: 45 },
        { measurement: "Shoulder", size: "L", minCm: 46, maxCm: 47 }, { measurement: "Shoulder", size: "XL", minCm: 48, maxCm: 49 },
        { measurement: "Shoulder", size: "XXL", minCm: 50, maxCm: 51 },
        { measurement: "Length", size: "S", minCm: 68, maxCm: 69 }, { measurement: "Length", size: "M", minCm: 70, maxCm: 71 },
        { measurement: "Length", size: "L", minCm: 72, maxCm: 73 }, { measurement: "Length", size: "XL", minCm: 74, maxCm: 75 },
        { measurement: "Length", size: "XXL", minCm: 76, maxCm: 77 },
        { measurement: "Sleeve", size: "S", minCm: 60, maxCm: 61 }, { measurement: "Sleeve", size: "M", minCm: 62, maxCm: 63 },
        { measurement: "Sleeve", size: "L", minCm: 64, maxCm: 65 }, { measurement: "Sleeve", size: "XL", minCm: 66, maxCm: 67 },
        { measurement: "Sleeve", size: "XXL", minCm: 68, maxCm: 69 },
      ],
    },
  ],
  users: [
    {
      id: "user-admin",
      email: ADMIN_EMAIL,
      name: "Store Owner",
      role: "Owner",
      // Argon2id hash of ADMIN_SEED_PASSWORD — generated at seed time, never a plaintext password.
      passwordHash: await argon2.hash(ADMIN_PASSWORD, { type: argon2.argon2id }),
    },
  ],
  products,
};

writeFileSync(join(__dirname, "seed-data.json"), JSON.stringify(seed, null, 2));

// Public seed file for the storefront read layer — same catalogue, NO users.
// The full seed-data.json contains the admin password hash and must never be
// imported by client code.
const { users: _users, ...publicSeed } = seed;
writeFileSync(join(__dirname, "seed-public.json"), JSON.stringify(publicSeed, null, 2));
console.log(`seed-data.json written: ${products.length} products, ${products.reduce((n, p) => n + p.variants.length, 0)} variants`);
console.log(`3-axis product: ${products[0].title} — ${products[0].variants.length} variants`);
console.log(`seed admin: ${ADMIN_EMAIL} (dev-only credentials, see README)`);
