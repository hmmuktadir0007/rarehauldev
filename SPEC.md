PROMPT: Multi-SKU, Multi-Variant E-Commerce Store with Admin Panel, Theme System, Size Charts and Product Import
0. How to work on this
Build in the phases listed in Section 16, in order. Finish and test each phase before starting the next.
Where this document says "default", use that choice unless the owner says otherwise. Do not ask about defaults.
Ask only when a requirement is genuinely contradictory or a business decision is missing. Otherwise make the choice, record it in DECISIONS.md, and continue.
Every feature needs: input validation, error states, empty states, loading states, and at least one automated test.
Do not leave placeholder text, "TODO", lorem ipsum or mock data in production code paths. Seed data goes only in a seed script.
Storefront pages are built from theme sections and templates as described in Section 3A. Do not hard-code storefront markup in the application outside the theme engine, except for the checkout and account security flows listed in 3A.12.
1. Product overview
Build a full e-commerce platform with two parts:
Storefront: the public website customers use to browse, choose sizes and colours, and buy.
Admin panel: a back office, modelled on Shopify's admin, where staff manage products, variants, inventory, orders, customers, size charts, imports, discounts, themes and all settings.
Target market: Bangladesh first (BDT currency, Asia/Dhaka timezone, local payment methods, Bengali and English language support). The architecture must allow other currencies and languages later without rewrites.
Primary goals:
Products can have many SKUs and many variants (for example, Size x Colour).
Products can be added one at a time or in bulk.
Each product can have a size chart.
Products can be imported from other shopping websites, with an admin review step before publishing.
The storefront looks and feels like Nike's website in layout, navigation, spacing and interaction.
Every section of the storefront is editable like a Shopify theme (sections, snippets, Liquid, CSS, JavaScript, JSON templates, theme editor).
Non-goals for version 1: multi-seller marketplace, native mobile apps, subscriptions, live chat, loyalty points, multi-warehouse routing beyond simple locations.
2. Technology stack (default)
Layer
 | 
Choice
 | 
Framework
 | 
Next.js (latest stable, App Router), TypeScript in strict mode
 | 
Styling
 | 
Tailwind CSS; shadcn/ui for admin components
 | 
Database
 | 
PostgreSQL 16, accessed through Prisma ORM
 | 
Auth
 | 
Auth.js (NextAuth) with email+password and Google sign-in; role-based access control
 | 
Background jobs
 | 
BullMQ on Redis (imports, bulk uploads, image processing, emails)
 | 
File storage
 | 
S3-compatible object storage (Cloudflare R2 or AWS S3); images served through a CDN
 | 
Image processing
 | 
sharp: generate WebP/AVIF and 4 sizes per image (400, 800, 1200, 2000 px wide)
 | 
Theme engine
 | 
LiquidJS (Shopify-compatible subset, Section 3A.4), server-side rendering, sandboxed execution
 | 
Search
 | 
PostgreSQL full-text search for version 1 (behind a search service interface so it can be replaced)
 | 
Payments
 | 
SSLCommerz (cards, mobile banking), bKash, Nagad, and Cash on Delivery (COD). Stripe as optional adapter. All behind one payment interface.
 | 
Email / SMS
 | 
SMTP or Resend for email; SMS provider behind an interface (no provider hard-coded)
 | 
Testing
 | 
Vitest (unit), Playwright (end-to-end), at least 80% coverage on business logic modules
 | 
Logging / errors
 | 
Structured JSON logs; Sentry-compatible error reporting
 | 
Deployment
 | 
Docker Compose for local development; production deployable to a VPS or Vercel with managed Postgres and Redis
 | 
Repository layout (required):
/apps/storefront        public site/apps/admin             admin panel (may share the Next.js app under an /admin route group; choose one and document it)/packages/db            Prisma schema, migrations, seed/packages/core          business logic: pricing, inventory, variants, orders, validation (no UI code)/packages/importers     source adapters for product import/packages/ui            shared design tokens and components/packages/payments      payment adapters/packages/jobs          background job definitions/packages/theme-engine  Liquid renderer, schema validator, theme linter, theme ZIP import/export/themes/default         default theme (must follow the Section 3A.3 structure)
Business logic lives in packages/core, never in UI components or route handlers directly.
Environment variables must be listed in .env.example with a comment on each one. The app must refuse to start if a required variable is missing, and print the name of the missing variable.
3. Storefront: look and UX (Nike-inspired)
Match Nike's layout, spacing, navigation patterns and interaction design. Do not use Nike's name, logo, trademarks, fonts, product photos or copy. Use the placeholder brand name [STORE_NAME] from settings.
Every storefront area in Sections 3.2 to 3.10 is implemented as theme sections, snippets and templates, and must be editable as described in Section 3A. The Nike-inspired look is delivered by the default theme, so the store owner can change it later without code changes.
3.1 Design tokens
Base colours: white #FFFFFF, near-black #111111, light grey backgrounds #F5F5F5, mid grey text #757575, border #E5E5E5, sale red #D30005, success green #007D48, focus ring blue #1151FF. All colours live in one theme file; no hard-coded colour values elsewhere.
Typography: a clean grotesque sans-serif (default: Inter, or a licensed equivalent). Bold, uppercase, tight headings for product names and section titles. Body text 16px minimum on mobile.
Border radius: 999px for pill buttons, 0 for product cards and images.
Spacing scale: 4px base. Page max width 1600px with 16px mobile / 24px tablet / 48px desktop side padding.
Motion: subtle 150 to 250ms fades and slides. Respect prefers-reduced-motion.
3.2 Global layout
Top bar (thin): promotional message (from settings, dismissible, shows once per session), country/currency selector, help link, store locator, sign-in icon.
Main header: logo (left), primary navigation (centre), search, wishlist icon, bag icon with item count (right).
Mega menu on hover (desktop) and full-screen drawer (mobile): categories, subcategories, featured tiles. Menu data comes from the collections system (Section 5).
Footer: categories, help, orders, returns, size guide link, store policies, social links, newsletter sign-up, payment method logos, copyright. All text from settings.
Sticky header that shrinks on scroll.
3.3 Home page
Full-width hero carousel (up to 5 slides, each with image, headline, subheadline, CTA button, optional text colour). Set in admin.
Horizontal product rails ("New", "Best sellers", "Sale"), each driven by a collection.
Featured category tiles in a responsive grid.
Editorial banner blocks (image, text and CTA).
Newsletter sign-up.
3.4 Product listing page (PLP)
Breadcrumb. Title with product count.
Left filter panel on desktop (collapsible groups); full-screen filter sheet on mobile.
Filters: size, colour, price range, gender/category, brand, availability ("In stock only"), discount, tags. Filters show counts and only show values that exist in the collection.
Sort: Featured, Newest, Price low-high, Price high-low, Best selling, Name A-Z.
Product grid: 2 columns on mobile, 3 on tablet, 4 on desktop.
Product card: primary image, hover shows second image, colour count ("3 Colours"), name, category line, price (with strikethrough compare-at price and red sale price where applicable), badge ("New", "Sale", "Low stock", "Sold out" from rules).
Pagination or "Load more" button (default "Load more", 24 per page). The URL reflects filters and sort so pages can be shared and reloaded.
Empty state: "No products match these filters" with a Clear filters button.
3.5 Product detail page (PDP)
This is the most important page.
Image gallery: main image with zoom on hover (desktop) and swipe carousel (mobile). Thumbnails on the left (desktop) and below (mobile). Images switch when a colour variant is chosen.
Product information column (right, sticky on desktop):
Category line, product title (uppercase), short description.
Price block: current price, compare-at price, discount badge. Prices update instantly when the variant changes.
Colour selector: swatches with image thumbnails. Crossed-out for colours with no available sizes.
Size selector: pill buttons. Sizes out of stock are shown crossed out but still clickable, with a "Notify me" option. Sizes appear in the order defined in the size chart or option settings.
"Size guide" link that opens the size chart modal (Section 7) for the currently selected product.
Quantity selector (1 to a maximum set in settings, default 10, and never more than stock).
Add to Bag button (disabled until a size and colour are chosen, with a clear message stating what is missing).
Favourite (wishlist) button.
Delivery and returns info block (from settings).
Accordions: Description, Details/Specs, Materials and care, Shipping and returns.
Reviews section (optional, can be hidden in settings).
Stock messages: "Only 2 left", "Ships in 2-3 days", "Pre-order: ships from [date]", "Sold out".
Recently viewed and "You may also like" (rule-based: same category, same tags) rails at the bottom.
Structured data: JSON-LD Product schema with variant offers, price, availability and images.
URL pattern: /products/[handle]?variant=[variantId] so a specific variant can be shared.
3.6 Cart and checkout
Bag drawer slides in from the right on "Add to Bag", showing the item, chosen variant, quantity, price, remove button, subtotal, and "View Bag" and "Checkout" buttons.
Bag page: line items with edit (change size, colour, quantity) and remove. Coupon field. Order summary. Stock is re-checked on load and on every change.
Checkout (single page, step by step on mobile):
Contact (email or phone; phone required for Bangladesh delivery)
Delivery address (Bangladesh fields: division, district, upazila/thana, area, postcode optional; full address line; landmark optional)
Delivery method (from shipping rules, showing cost and estimated days)
Payment (SSLCommerz, bKash, Nagad, card, or COD; only methods enabled in settings and allowed for the order total)
Review and place order
Guest checkout allowed. Account creation offered after purchase.
Order confirmation page and email/SMS with order number.
Stock is reserved when the order is placed and released if payment fails or the reservation expires (default expiry 15 minutes for online payment).
Checkout must never oversell. See Section 9 for locking rules.
3.7 Account pages
Sign in, register, forgot password, reset password.
Account overview, order history, order detail (with status timeline and tracking link), addresses, wishlist, account details.
3.8 Search
Search icon opens a full-width overlay.
Live suggestions after 2 characters (debounced 250 ms): matching products, categories and popular searches.
Results page with the same filter and sort system as the PLP.
Search matches product title, tags, SKU and variant option values.
3.9 Responsive and accessibility rules
Mobile first. Test at 360px, 768px, 1024px and 1440px widths.
WCAG 2.1 AA: keyboard operation for every control (including size and colour swatches), visible focus, alt text for every image (required field in admin), contrast 4.5:1 for text, form errors linked to inputs with aria-describedby, and screen-reader announcements when the bag count changes.
Core Web Vitals targets: LCP under 2.5 s, CLS under 0.1, INP under 200 ms on a mid-range Android phone over 4G.
Images: lazy loaded below the fold, srcset with the generated sizes, explicit width and height to prevent layout shift.
3.10 SEO and multilingual
Each product, collection and page has: title tag, meta description, canonical URL, Open Graph tags, and sitemap entry. All editable in admin.
Generated sitemap.xml, robots.txt, and clean URLs using handles (slugs).
Language support: English (default) and Bengali. All customer-facing text goes through a translation file. Product content is translatable per language. The language switcher is in the top bar.
3A. Editable storefront theme system (Shopify Online Store 2.0 model)
Principle: every visible part of the storefront is a theme file that the admin can edit, rearrange, hide or replace without a code deployment. The core platform (checkout, payments, order logic, inventory, security) is not editable. Everything the customer sees on the storefront is.
3A.1 Goals
Every page template, section, block, snippet, stylesheet, script and text string in the storefront is editable from the admin, either in the visual theme editor or in the code editor.
Store staff can change layout, content, colours, fonts and section order from the theme editor. Developers can change Liquid, CSS and JavaScript from the code editor or from a local development workflow.
Developers can build a new theme from scratch, or duplicate and edit the default theme.
Multiple themes can exist. Only one is published (live) at a time. Others are drafts used for preview and testing.
3A.2 Engine
Template language: Liquid, using the open-source LiquidJS library, with a Shopify-compatible subset of tags, objects and filters (listed in 3A.4). Liquid must run server-side (SSR) so pages are fast and crawlable.
Output is escaped by default. Raw HTML output requires the raw filter, and only the theme developer role can use it.
Rendering is sandboxed: no filesystem access, no network calls, no access to environment variables, database connections or secrets. Liquid can only read the data objects listed in 3A.4.
Limits: a single template file max 512 KB; render timeout 200 ms per section and 2 s per page; loop iteration cap 1,000 per for tag; render (snippet include) nesting depth max 10. A template that breaks a limit shows a clear error in the editor, and the storefront falls back to the last working version (see 3A.11).
3A.3 Theme file structure (required)
theme-root/  config/    settings_schema.json       global settings definitions (colours, fonts, layout, buttons, social links)    settings_data.json         current values for those settings  layout/    theme.liquid               base HTML shell: head, header/footer sections, content_for_layout    password.liquid            layout for the pre-launch password page  templates/                   JSON templates (page structure as ordered section lists)    index.json                 home page    collection.json            product listing page    product.json               product detail page    cart.json                  bag page    search.json                search results    page.json                  generic content page    blog.json, article.json    blog listing and article    404.json                   not found page    list-collections.json      all collections page    customers/account.json, customers/login.json, customers/register.json, customers/order.json    gift_card.json             optional  sections/                    reusable page sections, each with a schema block    header.liquid, footer.liquid, announcement-bar.liquid    hero-carousel.liquid, product-rail.liquid, category-tiles.liquid    product-gallery.liquid, product-info.liquid, size-guide-modal.liquid    collection-grid.liquid, collection-filters.liquid, newsletter.liquid, ...  snippets/                    reusable partials called with render    product-card.liquid, price.liquid, icon-*.liquid, swatch.liquid, button.liquid, ...  blocks/                      theme-level blocks reused across sections (optional)  assets/                      CSS, JavaScript, SVG icons, fonts, static images    theme.css, components/*.css    theme.js, components/*.js    icons/*.svg  locales/    en.default.json            English strings (required)    bn.json                    Bengali strings (required before publishing in Bengali)
Every theme must contain every required file above. A theme missing any required file cannot be published, and the error lists the missing paths.
File names: lowercase, hyphens, letters and digits only, max 80 characters, unique within a folder.
The default theme ships with this structure and is built from scratch for this store. It must not contain any third-party brand assets.
3A.4 Liquid objects, tags and filters (required subset)
Global objects: shop, request, routes, localization (currency, language, country), settings (from settings_data.json), linklists, template, content_for_header, content_for_layout, section, block, cart, customer (only when signed in), page_title, page_description, canonical_url.
Page-specific objects: product (with variants, options, selected_or_first_available_variant, images, media, metafields), variant (price, compare_at_price, available, inventory_quantity, sku, option1 to option3, image, weight), collection (products, filters, sort_options, products_count, image), search (results, terms, filters), article, blog, page, order (customer order pages only).
Tags: render (snippet with parameters), section, form (contact and customer forms, validated server-side), paginate, for (with limit, offset, reversed, forloop object), if / elsif / else / unless, case / when, capture, assign, cycle, tablerow, layout, content_for, style, schema, comment, raw, liquid, javascript, stylesheet.
Filters (required):
Assets and media: asset_url, asset_img_url, image_url (with width and crop), img_tag (generates srcset, loading="lazy", width, height, alt), script_tag, stylesheet_tag, inline_asset_content, svg.
Money: money, money_without_currency, money_with_currency, money_without_trailing_zeros. Output follows the store's currency format (for example, 1,250.00 with the taka sign).
Text and data: escape, strip_html, truncate, truncatewords, upcase, downcase, capitalize, handleize, replace, append, prepend, split, join, first, last, size, default, json, date (Asia/Dhaka by default), url_encode, url_escape, newline_to_br, strip_newlines.
Math: plus, minus, times, divided_by, round, floor, ceil, abs, at_least, at_most.
Lists: map, where, sort, uniq, reverse, concat.
Links and i18n: url_for, link_to, link_to_type, link_to_vendor, t (translation lookup from locales, with variables; falls back to en.default.json and then to the key).
Platform helpers: size_chart_table (returns the size chart for a product in the user's unit), variant_option_values, in_stock_label.
Explicitly not allowed: eval, custom JavaScript evaluated during render, reading files outside the theme, calling external APIs from Liquid, and writing to any data source.
3A.5 Section schema (required)
Every file in sections/ contains its Liquid markup followed by one schema block with JSON. Example:
<section class="hero" id="hero-{{ section.id }}">  {% for block in section.blocks %}    <div class="hero__slide" {{ block.shopify_attributes }}>      {{ block.settings.image | image_url: width: 2000 | img_tag: block.settings.image.alt, loading: 'lazy' }}      <h2>{{ block.settings.heading | escape }}</h2>      {% if block.settings.button_label != blank %}        <a class="btn" href="{{ block.settings.button_link }}">{{ block.settings.button_label | escape }}</a>      {% endif %}    </div>  {% endfor %}</section>{% schema %}{  "name": "Hero carousel",  "tag": "section",  "class": "section-hero",  "settings": [    { "type": "checkbox", "id": "autoplay", "label": "Autoplay", "default": false },    { "type": "range", "id": "interval", "min": 3, "max": 10, "step": 1, "unit": "s", "label": "Slide interval", "default": 5 }  ],  "blocks": [    {      "type": "slide",      "name": "Slide",      "settings": [        { "type": "image_picker", "id": "image", "label": "Image" },        { "type": "text", "id": "heading", "label": "Heading", "default": "New arrivals" },        { "type": "text", "id": "button_label", "label": "Button label", "default": "Shop now" },        { "type": "url", "id": "button_link", "label": "Button link" },        { "type": "color", "id": "text_color", "label": "Text colour", "default": "#FFFFFF" }      ]    }  ],  "max_blocks": 5,  "presets": [ { "name": "Hero carousel", "blocks": [ { "type": "slide" } ] } ]}{% endschema %}
Supported setting types: text, textarea, richtext (allow-list HTML), html (developer role only), number, range, checkbox, select, radio, color, color_scheme, font_picker, image_picker (requires alt text), video, video_url, url, link_list (menu picker), product, collection, page, blog, article, product_list, collection_list, header (label only), paragraph (help text only).
Schema rules (validated on save):
id values unique within the section; lowercase with underscores.
label required on every setting; default must match the type.
max_blocks required when blocks exist; maximum 50.
presets required for sections that can be added from the editor.
disabled_on and enabled_on restrict where a section can appear (for example, "templates": ["product"]).
A section's class and id attributes must be unique on the page; the platform adds section.id automatically if the developer does not.
3A.6 Page templates (JSON)
Each file in templates/ describes one page as data, not HTML:
{  "sections": {    "main": { "type": "product-info", "settings": { "show_vendor": true }, "blocks": {}, "block_order": [] },    "gallery": { "type": "product-gallery", "settings": { "layout": "stacked" }, "blocks": {}, "block_order": [] },    "accordions": { "type": "product-accordions", "settings": {}, "blocks": {        "b1": { "type": "accordion", "settings": { "title": "Details" } }      }, "block_order": ["b1"] }  },  "order": ["gallery", "main", "accordions"]}
order defines the sequence on the page. sections holds each section instance with its own settings and blocks.
Section instances can be added, removed, reordered, hidden ("disabled": true) and duplicated in the theme editor. Removed or disabled sections are kept in the JSON so they can be restored.
A template JSON that references a missing section type shows an error in the editor; the section is skipped on the storefront and an admin alert is sent. The page still renders.
3A.7 Global settings and CSS variables
config/settings_schema.json defines global settings grouped under headings: Colours (with colour schemes), Typography (heading and body font, base size, line height), Layout (max page width, page padding, grid gutter), Buttons (radius, border width, uppercase on or off), Product cards (aspect ratio, show badges, hover image on or off), Cart and checkout text, Social links, Announcement bar, Footer.
The platform generates CSS custom properties from settings at render time, for example: :root { --color-primary: #111111; --font-heading-family: "Inter"; --page-max-width: 1600px; --button-radius: 999px; }
Theme CSS refers to these variables only. Hard-coded colours in component CSS are flagged by the theme linter as warnings.
Colour schemes: the admin defines up to 5 schemes (for example "Light", "Dark", "Sale"). Each section chooses a scheme. Each scheme defines background, text, button and border colours, and the platform checks contrast (WCAG AA 4.5:1) and warns if a scheme fails.
3A.8 CSS and JavaScript rules
CSS: files in assets/ only, loaded with stylesheet_tag. Supports nesting and custom properties. Maximum 300 KB per file and 1 MB total for CSS. Section-specific styles go in stylesheet tags inside the section file, output once per page.
JavaScript: files in assets/ only, loaded with script_tag, with defer by default. Inline script tags are allowed only for the developer role and are subject to the Content Security Policy (nonce-based). Maximum 300 KB per file.
Allowed third-party scripts: only from an allow-list in settings (analytics, pixels, chat widget). Any other external domain is blocked by the CSP and reported in the editor.
Sections that need JavaScript register through a small platform API (window.Storefront.registerSection(type, initFn)) so the platform runs the code on page load, on section re-render in the theme editor, and on section removal (cleanup). Errors in one section's script do not stop other sections.
Accessibility lint: the theme linter (3A.10) warns on missing alt text, buttons without labels, links with only icons, and focus removal (outline: none without a replacement).
3A.9 Theme editor (visual, for store staff)
Opens in a split view: left panel for settings and the section list; right panel is a live preview of the storefront in an iframe. The preview uses the draft theme, not the live theme, and updates within 1 second after a change.
Section list: drag to reorder, add section (from a picker grouped by category, with thumbnails), duplicate, hide or show, remove (with undo for 30 seconds), and open settings.
Block management: add, remove, reorder and hide blocks inside a section, within max_blocks.
Settings: each setting renders the correct control (colour picker with hex input, image picker with upload and alt text field, link picker that lists pages, products and collections, rich text editor, range slider with unit). Invalid values show inline errors and cannot be saved.
Global settings panel: colours, fonts, layout, buttons, social, footer, announcement bar.
Page switcher: the top bar switches between templates (home, collection, product, cart, search, 404, and so on). Product and collection templates show a sample product or collection; the admin can pick any real item for the preview.
Device preview: desktop, tablet and mobile widths (360, 768, 1440 px).
Language preview: switch between English and Bengali in the preview.
Undo and redo (at least 50 steps), autosave to the draft theme every 10 seconds, and a Saved / Saving / Unsaved changes indicator.
Save and publish: Save updates the draft. Publish makes the draft the live theme after a validation pass (3A.12) and a confirmation dialog that lists what will change.
Preview link: a shareable preview URL for a draft theme, usable by staff without publishing, expiring after 7 days.
Empty states: a section with no blocks shows "Add your first slide" with a button; a page with no sections shows "Start with a section" with suggestions.
3A.10 Code editor and developer tools
Code editor inside the admin under Online Store, then Themes, then Edit code. Shows a file tree (grouped as in 3A.3), tabs for open files, syntax highlighting for Liquid, HTML, CSS, JavaScript and JSON, find and replace, multi-cursor, and format on save.
Live linting while typing: Liquid syntax errors, unknown filters or tags, JSON errors, missing schema fields, unused snippets, and accessibility warnings. Errors show file, line and column.
Theme check (a button that runs the full linter across the theme): reports errors (block publishing) and warnings (do not block). Results can be exported.
Preview before save: the code editor shows a rendered preview of the page the file affects.
Create, rename, duplicate and delete files. Deleting a file that a template references is blocked until the references are removed.
Local development workflow (optional, for the theme developer role): CLI commands theme pull, theme push, theme dev (local preview server with hot reload) and theme check. Authentication uses a short-lived token created in the admin. Pushes go to the draft theme, never the live theme.
Git integration (optional): connect a Git repository; pushes to a branch create a draft; publishing stays a manual admin action.
3A.11 Themes library, versioning and safe publishing
Themes page lists the live theme, draft themes and archived themes, with last updated time (Asia/Dhaka) and who changed it.
Actions: preview, duplicate, rename, edit code, edit in theme editor, download as ZIP, upload ZIP (validated: structure, size, file types, schema, no forbidden files), publish, delete (not allowed for the live theme).
Version history for the live and draft themes: every save creates a version with timestamp, user and a summary of changed files. Diff view between any two versions. Roll back to a previous version with confirmation; rollback creates a new version and never deletes history.
Safe publishing: the live storefront keeps serving the previous version until the new one has passed validation and rendered every template successfully in a test render. A failed render blocks publishing and lists the failing template and error.
Auto-rollback: if the error rate on the live storefront rises above 2% of page renders within 5 minutes after publishing, the platform reverts to the previous version and alerts the admin. This is configurable in settings.
3A.12 Theme validation before publishing
All required files in 3A.3 exist.
No Liquid syntax errors, no unknown tags or filters, and every schema is valid JSON.
Every template references only existing section types.
No inline scripts or disallowed external domains.
Every image setting used in a live section has alt text.
Every template renders in a test render within the limits in 3A.2.
3A.13 What is editable and what is not
Storefront area
 | 
Editable
 | 
How
 | 
Layout shell (theme.liquid), header, footer, announcement bar
 | 
Yes
 | 
Sections and layout files
 | 
Home page and all its sections
 | 
Yes
 | 
index.json, sections
 | 
Product listing page, filters, sorting UI, product cards
 | 
Yes
 | 
collection.json, sections, snippets
 | 
Product detail page: gallery, info, colour and size selectors, size guide modal, accordions, reviews, recommendations
 | 
Yes
 | 
product.json, sections, snippets
 | 
Size guide modal layout and text
 | 
Yes
 | 
size-guide-modal.liquid and locales (table data comes from the size chart)
 | 
Bag drawer and bag page layout, labels, upsells
 | 
Yes
 | 
cart.json, cart drawer section
 | 
Search page and search overlay
 | 
Yes
 | 
search.json, sections
 | 
Account pages, login, register, order detail layout
 | 
Yes
 | 
customers/*.json, sections
 | 
Blog and content pages
 | 
Yes
 | 
page.json, blog.json, article.json
 | 
404 page, password page
 | 
Yes
 | 
404.json, password.liquid
 | 
Colours, fonts, spacing, buttons, card style
 | 
Yes
 | 
Global settings and colour schemes
 | 
All customer-visible text
 | 
Yes
 | 
Schemas and locales (English and Bengali)
 | 
Navigation menus
 | 
Yes
 | 
Menus picked in header section settings; menus managed in admin
 | 
Email and SMS notification templates
 | 
Yes
 | 
Liquid templates in admin, same engine and objects
 | 
Checkout pages (address, delivery, payment steps)
 | 
Branding only
 | 
Logo, colours, fonts and text labels. Step order, validation rules, payment flow and security logic are fixed by the platform.
 | 
Payment gateway redirect and webhook handling
 | 
No
 | 
Core platform only
 | 
Order, inventory and pricing logic
 | 
No
 | 
Core platform only; themes display values but cannot calculate prices
 | 
3A.14 Edge cases for the theme system (each must have a test)
Situation
 | 
Required behaviour
 | 
Liquid syntax error in a section
 | 
Editor shows file, line and column; publishing blocked; storefront keeps the last working version.
 | 
Section schema missing or invalid JSON
 | 
Section cannot be added; error shown in the code editor.
 | 
Template references a deleted section
 | 
Section skipped on the storefront; editor shows a warning; admin alert sent.
 | 
Snippet calls itself
 | 
Blocked at depth 10 with an error message; no infinite loop.
 | 
Template exceeds time limit
 | 
Section replaced with a safe placeholder on the live storefront (hidden there, visible error in preview only); admin alert.
 | 
ZIP upload missing layout/theme.liquid
 | 
Upload rejected with a list of missing files.
 | 
ZIP contains executable or disallowed file types
 | 
Upload rejected; the file type is named in the error.
 | 
Two staff edit the same draft theme at once
 | 
Optimistic locking per file; second save warns and offers a merge view.
 | 
Staff deletes an image used by a live section
 | 
Blocked; admin shows where it is used. Images can be replaced, not removed, while in use.
 | 
Colour scheme fails contrast check
 | 
Warning shown; saving allowed only with explicit confirmation.
 | 
Missing Bengali translation for a key
 | 
Falls back to English; editor lists the missing keys.
 | 
Missing alt text on an image setting
 | 
Save blocked for sections in the live theme; warning in draft.
 | 
Inline script added by a non-developer role
 | 
Blocked with "Developer role required".
 | 
Publishing while an import or checkout is running
 | 
Publishing allowed; running requests keep the version they started with.
 | 
Theme editor preview fails to load
 | 
Shows the last successful preview and a retry button; no changes lost (autosave).
 | 
Rollback to a version with a file deleted later
 | 
Rollback restores the file from history; if impossible, rollback is blocked and the reason is explained.
 | 
4. Admin panel: structure (Shopify-style)
4.1 Layout
Left sidebar navigation: Home, Orders, Products, Collections, Customers, Inventory, Discounts, Size Charts, Imports, Online Store (Themes, Pages, Navigation, Blog posts, Redirects, Preferences), Content (pages, menus, banners), Analytics (basic), Settings.
Top bar: global search (products, orders, customers), notifications bell, user menu.
Each list page has: title, primary action button (for example "Add product"), search, filters, bulk actions, column chooser, saved views (default views plus custom ones), and pagination.
Each form page has: a save bar that appears when there are unsaved changes, a discard button, and a guard that warns before leaving with unsaved changes.
Destructive actions (delete, archive all, cancel order, refund) require a confirmation dialog that repeats the item name.
4.2 Roles and permissions
Built-in roles: Owner, Admin, Catalogue Manager, Order Manager, Support, Read-only. Permissions are granular (for example products.create, products.publish, inventory.adjust, orders.refund, settings.payments, imports.run, size_charts.manage, themes.edit_content, themes.edit_code, themes.publish). Custom roles can be created in settings. Every permission check happens on the server, not only in the UI.
4.3 Audit log
Every create, update, delete, publish, import, price change, stock adjustment, refund, theme publish and settings change is logged with: user, timestamp (Asia/Dhaka), action, entity, before and after values. Logs are searchable and cannot be edited or deleted from the UI.
5. Catalogue data model
5.1 Core entities
Product (the parent item, for example "Classic Cotton Tee")
id (UUID); handle (unique URL slug, auto-generated from title, editable, lowercase, hyphens only, max 120 characters)
title (required, 3 to 150 characters); description (rich text, max 10,000 characters, sanitised HTML)
status: draft, active, archived (only active is visible in the storefront)
brand, vendor, category_id, product_type, tags (array, max 50 tags, each max 40 characters, normalised to lowercase)
gender and age_group (optional, used for filters)
size_chart_id (optional, see Section 7)
option_names: up to 3 option axes (for example Size, Colour, Material). Option names are unique per product.
published_at, created_at, updated_at, version (integer, for optimistic locking)
seo_title, seo_description, seo_handle
is_deleted (soft delete only; deleted products can be restored within 30 days)
Variant (each sellable SKU)
id, product_id, sku (required, globally unique, case-insensitive, trimmed, max 64 characters, allowed characters A-Z, 0-9, hyphen, underscore)
option_values (one value per option axis, for example {Size: "M", Colour: "Black"})
variant_key: normalised string built from option values in axis order; unique per product, so the same combination cannot exist twice
price (required), compare_at_price (optional, must be greater than or equal to price when set), cost_price (optional, internal only)
barcode (optional, unique if provided, EAN-13, UPC-A or Code 128 validated)
weight_grams (required for shipping calculation, integer, 1 to 50,000); dimensions_cm (optional: length, width, height)
requires_shipping (default true); taxable (default true)
image_ids (ordered list; the first image is the default for this variant)
position (display order within the product); status: active or archived
Option value: name, value, swatch hex or image (for colours), display order. Stored once per product axis for consistent sorting.
Inventory item / level: one row per variant per location, with on_hand, reserved, available = on_hand - reserved (computed, never negative), low_stock_threshold, track_inventory (boolean), allow_backorder (boolean).
Location: a stock location with name and address. Default: one location ("Main Warehouse"). The data model supports multiple locations; the storefront uses total available across locations unless a location rule is set.
Image: original file, generated sizes, WebP and AVIF versions, alt text (required, max 200 characters), width, height, file size, sort order, and the variant or product it belongs to.
Category: hierarchical (up to 4 levels), with slug, name, description and image.
Collection: manual (hand-picked products) or automated (rules, for example "tag equals sale" AND "price less than 2000"). Used for menus, home rails and filters.
Price list: optional, for regional or customer-group pricing. Version 1 needs only the default price list. The schema must allow additional price lists later.
5.2 Variant generation (required behaviour)
When the admin enters option axes and values (for example Size: S, M, L; Colour: Black, White):
The system generates the full combination grid automatically (S/Black, S/White, M/Black, and so on).
Each generated row can be edited (SKU, price, stock, barcode, weight, image) before saving.
Rows can be deleted. A deleted row is removed only if it has no orders attached; otherwise it is archived.
Adding a new value to an existing axis generates only the new combinations, and does not overwrite existing rows.
Limits: maximum 3 option axes, maximum 100 values per axis, maximum 250 variants per product (configurable in settings, up to 1,000). Show a clear error when a limit would be exceeded, and show the count before generation ("This will create 24 variants. Continue?").
Auto-generated SKU suggestion: {PRODUCT_CODE}-{SIZE}-{COLOUR} in uppercase with hyphens, editable, and checked for uniqueness before saving.
Bulk edit grid: edit price, compare-at price, stock, SKU and weight for many variants at once, with inline validation per cell.
6. Product creation: single and batch
6.1 Single product form (Add product)
A multi-section page (not a long unstructured form):
Title and description (title required; description uses a rich-text editor with bold, italic, lists and links; links open in a new tab only if the admin sets it).
Media: drag-and-drop upload (multiple files at once), reorder by drag, set primary image, alt text per image.
Accepted: JPG, PNG, WebP, AVIF. Maximum 10 MB per file. Maximum 20 images per product.
Minimum resolution 800 x 800 px. Show a warning below 1200 px on the longest side.
Files are checked by content type (not just file extension). Corrupt files are rejected with a clear message.
Upload progress bar. A failed upload can be retried without re-uploading the whole batch.
Pricing and inventory (shown when the product has no options; otherwise defaults are set in the variant grid).
Options and variants (Section 5.2), with the variant grid.
Organisation: category, brand, tags, product type, gender, collections.
Shipping: weight (required), dimensions (optional), requires shipping, HS code (optional).
Size chart: select existing or create new (Section 7).
Search engine listing: SEO title (max 70 characters, live counter), description (max 160 characters, live counter), URL handle (with a preview of the full URL).
Status and scheduling: Draft, Active now, or Schedule publish (date and time in Asia/Dhaka).
Validation rules (all enforced on the server and shown in the UI):
Title required, 3 to 150 characters.
At least one image before the product can be set to Active. Drafts can be saved without images.
Every variant must have a SKU, price and weight.
Price must be greater than 0 and at most 10,000,000 BDT (configurable), with a maximum of 2 decimal places.
Compare-at price must be greater than or equal to the price.
Stock must be a whole number from 0 to 1,000,000.
At least one variant must be Active to publish.
A duplicate SKU, handle or barcode gives an inline error that names the existing product.
Option values inside the same axis cannot repeat (case-insensitive, after trimming spaces).
Unsaved work is autosaved as a draft every 30 seconds and restored after a crash or accidental close.
6.2 Batch product upload (bulk import)
Input formats: CSV (UTF-8, with or without BOM) and XLSX. Maximum 5 MB or 5,000 rows per file; larger files must be split or uploaded in parts, and the system says so.
Template: a downloadable template file, with example rows and a column guide sheet explaining each column.
Columns (exact names, case-sensitive):
Column
 | 
Required
 | 
Rules
 | 
product_handle
 | 
Yes
 | 
Groups rows into one product. Lowercase, hyphens.
 | 
title
 | 
Yes (first row of product)
 | 
3 to 150 characters
 | 
description
 | 
No
 | 
Plain text or basic HTML (sanitised)
 | 
status
 | 
No
 | 
draft (default) or active
 | 
brand
 | 
No
 | 

 | 
category_path
 | 
No
 | 
For example Men > Tops > T-Shirts; created if missing when the setting allows
 | 
tags
 | 
No
 | 
Comma-separated, max 50
 | 
option1_name, option2_name, option3_name
 | 
Option axes
 | 
Names must match across all rows of the product
 | 
option1_value, option2_value, option3_value
 | 
Per variant
 | 
Must match the axis count
 | 
sku
 | 
Yes per variant row
 | 
Globally unique
 | 
price
 | 
Yes per variant row
 | 
Decimal, 2 places
 | 
compare_at_price
 | 
No
 | 

 | 
stock
 | 
No
 | 
Integer, default 0
 | 
location
 | 
No
 | 
Must match an existing location name; default location if blank
 | 
barcode
 | 
No
 | 
Validated
 | 
weight_grams
 | 
Yes per variant row
 | 
Integer
 | 
image_urls
 | 
No
 | 
Pipe-separated URLs; each downloaded, validated and stored (max 20 per product)
 | 
image_alt
 | 
No
 | 
Pipe-separated, matching image_urls order
 | 
size_chart_name
 | 
No
 | 
Must match an existing size chart
 | 
seo_title, seo_description
 | 
No
 | 
Length limits as in 6.1
 | 
Processing steps (required):
Upload the file to storage. Record a job ID.
Parse the file in a background job. Detect encoding, delimiter and missing columns before parsing rows. Missing required columns stop the whole job with a clear list.
Validate every row and collect all errors (do not stop at the first error). Each error has: row number, column name, value found, rule broken, and suggested fix.
Preview screen shows counts: products to create, products to update, variants to create, variants to update, rows with errors. The admin can download an error report (CSV with an extra error column).
Commit only when the admin confirms. Rows with errors block the commit unless the admin chooses "Import valid rows only" (default is to block).
Commit in transactions per product, so a product is either fully imported or not at all. Progress shown as a percentage with the current row.
Idempotency: re-uploading the same file must not create duplicates. Products are matched by product_handle, and variants by sku. Matches update existing items, controlled by the setting "When a product exists: update / skip / fail".
Image download runs as a separate job per product. A failed image URL does not fail the product; it is recorded in the job report and the product is flagged "image missing".
Job report: totals, duration, list of created, updated, skipped and failed items with links, and a downloadable error file. Jobs and reports are kept for 90 days.
Undo: a batch can be rolled back within 24 hours if no orders have been placed for its variants.
6.3 Other data entry
Inline editing in list views for price, stock and status (with undo).
Duplicate product copies everything except SKUs (SKUs get a suffix such as -COPY, and the admin must set final SKUs before activation).
Bulk actions on product lists: set status, add or remove tags, assign collection, assign size chart, change price by percent or fixed amount (with a preview of the new prices before applying), archive, delete.
7. Size charts
7.1 Purpose
Size charts help customers choose the right size. Each product can have one size chart. Charts can be shared across many products (for example "Men's Tops", "Kids 2-8 years").
7.2 Size chart data model
id, name (unique, required, max 100 characters), category (optional), description (optional, shown above the table), how_to_measure (rich text with optional image and per-measurement instructions), status.
Units: the chart stores all values in centimetres (canonical). The storefront can show cm or inches; conversion uses 1 inch = 2.54 cm and rounds to one decimal place. The admin enters the unit they measured in, and the system converts and stores the canonical value.
Measurements (rows): name (for example Chest, Waist, Hip, Length, Shoulder, Inseam, Foot length), how to measure (optional text), display order.
Sizes (columns): label must exactly match a size value used by products (for example S, M, L, XL, 42). Display order is defined here.
Cell values: numeric range (min and max), or a single value. An empty cell means "not applicable", shown as a dash.
Fit notes: optional per size (for example "Relaxed fit", "Slim fit").
7.3 Admin features
Create a chart with a visual table editor: add or remove rows and columns, reorder by drag, paste from a spreadsheet (Ctrl+V into the grid, with tab and newline parsing).
Import from CSV or XLSX, with the same error preview as Section 6.2.
Preview exactly as the customer will see it, in both cm and inches, on desktop and mobile.
Assign to products individually, or to all products in a category or collection by rule.
Validation before saving:
The chart must have at least one measurement and one size.
Every numeric cell must be a number between 0 and 300 cm (after conversion).
Min must be less than or equal to max.
Size labels must be unique (case-insensitive).
Warning (not error) when a product's option value has no matching size column.
Error when a chart is assigned to a product that has no size axis, unless the admin confirms.
Versioning: editing a chart that is in use keeps the old version for past orders. Orders store the chart version and the size selected.
Duplicate chart and delete (delete is blocked if products use it; the admin must reassign them first).
7.4 Storefront display
The "Size guide" link on the PDP opens a modal (full screen on mobile) with tabs: Size chart, How to measure, and Fit guide (optional).
Unit toggle: cm or in (remembered per visitor).
The row and column matching the selected size is highlighted.
Keyboard accessible: opens with Enter, closes with Escape, focus trapped inside the modal, focus returns to the trigger button on close.
A "Not sure?" line can link to the store's contact channel (WhatsApp, email or phone from settings).
Size chart data is included in the product's JSON-LD only as text, not as structured tables.
8. Importing products from other websites
8.1 Legal and ethical rules (mandatory)
Only import from sources that allow it. For each source, use the official method below. If none exists, the admin pastes or uploads the data manually.
Amazon: use the official Selling Partner API (SP-API) or Product Advertising API, with the store's own credentials. Do not scrape Amazon pages.
1688: use the Alibaba.com / 1688 open platform (or a partner-authorised data provider) with the store's own credentials, if the store has access. Otherwise, manual import only.
Shein and other stores without a public API: manual entry, CSV, or a browser extension that the admin runs in their own browser to copy data the admin is viewing. The server must not scrape these sites.
Generic product pages (own website or permitted sources): fetch only if robots.txt allows it and the site's terms allow it.
Never bypass login walls, CAPTCHAs, rate limits, IP blocks, bot protection or paywalls. If a fetch is blocked, stop, record "blocked by source", and tell the admin.
Rate limit every source: maximum 1 request every 3 seconds per domain, with exponential backoff on 429 and 503 responses, and a cache of at least 24 hours per URL.
Identify the crawler with a clear user agent that includes a contact address from settings.
Image and copy rights: imported images and descriptions are stored with a rights_confirmed flag. Publishing requires the admin to tick "I have the rights to publish these images and text". Imported descriptions must be reviewed or rewritten before publishing. The system never auto-publishes imported content.
Store credentials for source APIs encrypted at rest (AES-256-GCM, key from environment, never stored in the database in plain text, never shown in the UI after saving).
8.2 Architecture
Each source is an adapter implementing one interface:interface SourceAdapter {  id: string;                                   // e.g. "amazon-spapi", "manual-csv"  canHandle(url: string): boolean;  fetchProduct(ref: string): Promise<RawProduct>;   // throws typed errors  capabilities: { variants: boolean; images: boolean; stock: boolean; price: boolean };}
Adapters are registered in packages/importers. Adding a new source must not require changes to the core import pipeline.
Typed errors: NotFound, Blocked, RateLimited, AuthFailed, ParseFailed, NetworkError, Unsupported. Each has a clear admin-facing message.
8.3 Import flow
Admin pastes one or many product URLs or IDs (up to 100 per batch), or uploads a file of links, and selects the source adapter (auto-detected from the URL when possible).
A background job fetches each item and maps it to the internal product model.
Mapping: source title to title; source description to description (cleaned and sanitised); source images downloaded and re-hosted (max 20, validated like manual uploads); source variants to options and variants; source SKU or ID to source_sku; price converted (see 8.4); stock only if the source provides it and the adapter has the stock capability; source URL to source_url.
Duplicate check: if a product with the same source_url or source_sku already exists, show it and offer "update prices and stock only", "update everything", or "skip".
Items are created as Draft in an Import review queue. The admin reviews each item (title, description, images, variant grid, prices, size chart mapping) and then publishes, individually or in bulk.
A field-level diff is shown on re-import so the admin sees exactly what changed.
Source price changes can trigger an alert but never change a live product's price without admin approval (unless the admin enables "auto-sync prices" for that product).
8.4 Currency, markup and pricing
Store the original price and currency on every imported variant (source_price, source_currency).
Convert to BDT using an exchange rate the admin sets manually (default) or from a rate provider. Show the rate and its date on the review screen.
Pricing rule: final price = converted price x (1 + markup%) + fixed fee, rounded by a rule (default: round up to the nearest 10 BDT, ending in 9 or 0 as set). Show the calculation on the review screen.
Shipping and customs costs are not included unless entered manually; the review screen warns about this.
8.5 Mapping and translation (optional, but designed)
Admin can map source attributes (colour names, size names) to store option values, using a dictionary the admin can edit. Unmapped values are flagged, not guessed.
Optional translation of title and description to English or Bengali through a translation provider behind an interface. Translated text is marked "machine translated - review" until a human confirms it.
8.6 Failure handling
A failed item never stops the batch. Each item ends as imported, skipped, blocked, failed or needs_review, with the reason.
Retry only failed items, with a retry limit of 3 and a delay between tries.
A job that runs longer than 30 minutes stops, saves its progress, and can be resumed.
Reports list every item with its status and reason.
9. Inventory and checkout integrity (no overselling)
Available stock = on_hand minus reserved. It must never go below zero (database constraint: on_hand >= 0 and reserved >= 0).
Reserve on checkout: when the customer places an order, reserve the quantity in one database transaction using a conditional update, for example: UPDATE inventory SET reserved = reserved + $qty WHERE variant_id = $id AND location_id = $loc AND on_hand - reserved >= $qty. If zero rows are updated, the order fails with "Only N left" and the cart updates.
Payment confirmed: convert the reservation into a sale (reduce on_hand and reserved).
Payment failed, abandoned or expired after 15 minutes: release the reservation. A background job runs every minute to release expired reservations.
Cancel or refund: restock according to a setting (automatic restock or manual).
Stock adjustments by staff need a reason (received, damaged, correction, transfer, other) and are logged.
Pre-orders and backorders: only if the variant allows it, and the storefront shows the expected ship date.
Low-stock alerts by email when available quantity falls below the threshold.
Concurrency test required: a test that places 50 simultaneous orders for a variant with 10 units and checks that exactly 10 succeed.
10. Orders
Order number: sequential, human-readable, with a configurable prefix (for example ORD-10001), unique.
Order contents: customer, shipping and billing address, line items (product, variant, SKU, size, colour, quantity, unit price at time of order, discount, tax), subtotal, discounts, shipping, tax, total, payment status, fulfilment status, notes, tags, and the size chart version and size selected for each line.
Money is stored as integer minor units (paisa) in the database. Never use floating-point numbers for money. Display formatting happens only in the UI.
Order statuses: Pending payment, Paid, Preparing, Shipped, Delivered; plus Cancelled, Refunded, Returned, On hold. Every status change is logged with time and user.
Payment statuses: Unpaid, Partially paid, Paid, Refunded, Partially refunded, Payment failed.
Fulfilment: create shipment, add tracking number and carrier, print packing slip and shipping label (PDF), mark delivered.
Returns and exchanges: request from customer account or admin; restock on receipt; refund to original method or store credit.
Admin order list filters: status, payment, date range (Asia/Dhaka), channel, tags, location. Export to CSV.
Customer emails and SMS on: order placed, payment confirmed, shipped (with tracking), delivered, cancelled, refunded. Templates are editable in settings, with preview and test-send.
11. Discounts and pricing rules
Discount types: percentage off, fixed amount off, free shipping, buy X get Y.
Scope: whole order, specific products, collections, or variants.
Conditions: minimum subtotal, minimum quantity, customer group, date range (start and end, Asia/Dhaka), usage limit (total and per customer), first order only.
Codes: unique (case-insensitive), 4 to 30 characters, letters and digits only.
Automatic discounts (no code needed) allowed.
Sale display: products with a compare-at price above price show the sale badge; a "Sale" collection can be automated by rule.
A discount cannot make the total negative. Stacking rules are a setting (default: one code per order, plus automatic discounts).
12. Shipping and tax
Shipping zones by district and division (Bangladesh), and by country for future use.
Shipping rates: flat rate, weight-based (from variant weights), price-based (order subtotal), or free above a threshold.
Delivery options: standard, express, and store pickup (optional), with estimated days.
Tax: VAT rate settings (default 0% and editable), price includes or excludes tax (setting), tax shown on checkout and invoice.
Invoices: PDF invoice generated per order, numbered sequentially, with business details from settings.
13. Settings panel (Shopify-style)
Each settings section is a separate page with a left sub-menu:
Store details: store name, legal name, logo, favicon, contact email, phone, WhatsApp number, business address, social links, timezone (default Asia/Dhaka), default language.
Currency and formats: base currency (default BDT), display format (for example 1,250.00 with the taka sign, or Tk 1,250), decimal places, number and date formats.
Locations: add, edit, deactivate stock locations.
Shipping and delivery: zones, rates, options (Section 12).
Taxes: Section 12.
Payments: enable and configure each gateway (SSLCommerz, bKash, Nagad, COD, Stripe). Credentials entered once, encrypted, never shown again in full. Test-mode toggle per gateway. Minimum and maximum order amounts per method. COD fee option.
Checkout: required fields, guest checkout on or off, phone required on or off, order note on or off, minimum order value, maximum quantity per item.
Notifications: templates for each email and SMS, sender name and address, admin alert recipients (new order, low stock, import finished, import failed).
Staff and permissions: invite staff by email, assign roles, custom roles, deactivate accounts, enforce two-factor authentication for Owner and Admin roles.
Products and catalogue: default variant limits, image settings (max size, formats), default product status, SKU format, import defaults (update, skip or fail).
Size charts: default unit (cm or in), default "how to measure" text, display options.
Import sources: API credentials per source (encrypted), rate limits, markup and rounding rules, exchange rate source and manual rate, default import status (draft).
Online Store: link to the theme editor (Section 3A.9) and code editor (Section 3A.10) for theme settings, colour schemes, navigation and code changes. Theme changes are never made from this settings page.
Legal pages: privacy policy, terms, refund policy, shipping policy. Rich text with version history.
SEO and analytics: default meta tags, Google Search Console verification, analytics ID (GA4 or equivalent), tracking pixels (optional).
Domains: primary domain, redirects (301 table), HTTPS enforcement.
Data and privacy: customer data export, delete customer data on request, cookie consent banner text and categories.
Backups and audit: backup schedule display (backups themselves run outside the app), audit log viewer (Section 4.3).
Every settings change is validated, saved with a confirmation message, and logged.
14. Security
Passwords hashed with Argon2id. Minimum 10 characters for admin accounts.
Sessions: HTTP-only, secure, same-site cookies; idle timeout 60 minutes for admin, 30 days for customers.
Login rate limiting (5 failures per 15 minutes per account and per IP) and CAPTCHA on repeated failures.
CSRF protection on all state-changing requests. Strict Content Security Policy.
Every server action and API route checks authorisation and validates input with a schema (Zod or equivalent). Never trust client-side checks.
Rich text sanitised with an allow-list of HTML. Escape all output.
File uploads: content-type sniffing, size limits, randomised file names, stored outside the web root, served through the CDN. Strip EXIF location data.
SQL injection prevented by the ORM; raw SQL only with parameters.
Secrets only from environment or secret manager. Nothing committed to git. A pre-commit secret scanner is configured.
Personal data: customers can request export and deletion. Phone numbers and addresses are masked in logs.
Dependency audit (npm audit or equivalent) runs in CI and blocks on high-severity issues.
15. Error handling and edge cases (error-proof rules)
Every case below must have a test.
Situation
 | 
Required behaviour
 | 
Duplicate SKU on create or import
 | 
Reject the row; show the existing product name and a link.
 | 
Two admins edit the same product
 | 
Optimistic locking with version. The second save shows "This product changed. Reload to see changes" and keeps their edits in a copy.
 | 
Customer buys the last unit at the same moment as another
 | 
Second order fails with "Only 0 left"; cart updates; no oversell.
 | 
Payment succeeds but order update fails
 | 
Retry with idempotency key; never create a second order; alert admin if still failing after retries.
 | 
Payment webhook arrives twice
 | 
Idempotent handler; the second call does nothing.
 | 
Payment webhook arrives before the customer returns
 | 
Order still confirmed correctly.
 | 
Customer closes browser during payment
 | 
Order stays Pending until the webhook or a status check confirms it; reservation expires safely.
 | 
Image upload fails midway
 | 
Retry only the failed file; no partial product.
 | 
Corrupt or fake image file
 | 
Rejected with the message "This file is not a valid image."
 | 
Import source blocked, rate-limited or returns 404
 | 
Item marked blocked or not found, with reason; batch continues.
 | 
Import source changes its page layout
 | 
Adapter returns ParseFailed; item marked failed; admin sees which field was missing.
 | 
Exchange rate missing for a currency
 | 
Import item stops with "Exchange rate not set for CNY" and cannot be published until the rate is set.
 | 
Price becomes lower than compare-at on import
 | 
Compare-at is cleared automatically and the admin is told.
 | 
Size chart label does not match option value
 | 
Warning on the product in admin; storefront still works and shows "Size guide not available for this size" rather than an error.
 | 
Variant deleted while in a customer's cart
 | 
Cart line removed with the message "This item is no longer available."
 | 
Product archived while in carts
 | 
Same as above; checkout blocks it.
 | 
Invalid coupon
 | 
Message: "This code is not valid for your order." (no hints that would help guessing).
 | 
Gateway down
 | 
Show available alternative methods; never lose the cart or form data.
 | 
Network drops during checkout
 | 
Form state saved locally; retry button; order not duplicated.
 | 
Customer enters phone number in wrong format
 | 
Accept common Bangladesh formats (01XXXXXXXXX, +8801XXXXXXXXX, with spaces or hyphens); normalise before saving.
 | 
Address field empty for COD
 | 
Blocked with a clear message.
 | 
Time zones
 | 
Store all times in UTC; display in Asia/Dhaka. Scheduled publish uses Asia/Dhaka.
 | 
Background job crashes
 | 
Job retries with backoff; after the maximum retries it is marked failed and an admin alert is sent.
 | 
Admin uploads 5,001 rows
 | 
Rejected before processing with the message "Maximum 5,000 rows per file. Split the file and upload again."
 | 
Spreadsheet with merged cells or formulas
 | 
Read values only; flag formula cells and merged cells as warnings.
 | 
Leading zeros in SKU or barcode (for example 0123)
 | 
Read as text, never converted to numbers.
 | 
Price typed with a comma (1,250)
 | 
Accept and normalise, or show a clear error for ambiguous input.
 | 
Deleting a category with products
 | 
Blocked; admin must move the products first.
 | 
Deleting a size chart in use
 | 
Blocked; list the products using it.
 | 
Theme-system edge cases are listed in Section 3A.14.
16. Build phases and acceptance
Phase 1: Foundation
Repository, Docker Compose, database schema with migrations, seed script, environment validation, auth with roles, audit log, admin shell layout.
Done when: a seeded admin can log in, and every role gets the right access (tested).
Phase 2: Catalogue
Categories, collections, products, variants, option generation, images, single product form with all validation.
Done when: a product with 3 option axes and 60 variants can be created, edited, published, and shown in the storefront.
Phase 3: Storefront
Home, PLP with filters and sorting, PDP with colour and size selectors, variant-specific images and prices, bag drawer, bag page, search, account pages. All built as theme sections and templates (Section 3A).
Done when: Lighthouse mobile performance score 85 or higher on the PDP, all Section 3 requirements pass the test checklist, and the default theme's sections are editable in the theme editor.
Phase 3A: Theme engine
Liquid renderer with the required subset, sandbox and limits, schema validator, JSON template loader, settings and CSS variable generation, theme linter, theme editor (visual), code editor, versions and rollback, ZIP import and export, default theme rebuilt as sections and snippets.
Done when: a staff member can change the home page section order, a hero slide's image and text, the primary colour, and a product card's badge style in the theme editor, preview the change, and publish it; a broken Liquid file blocks publishing and the live site keeps working; the default theme passes the linter with zero errors.
Phase 4: Size charts
Chart editor, paste from spreadsheet, cm and inch conversion, PDP modal, keyboard accessibility.
Done when: a chart created in cm displays correctly in inches and matches the product's sizes.
Phase 5: Batch upload
Template, parsing, row validation, error report, preview, commit, idempotency, job progress, undo.
Done when: the same 1,000-row file uploaded twice produces no duplicates, and a file with 30 deliberate errors reports all 30 with row numbers.
Phase 6: Checkout, orders, payments, inventory
Checkout with Bangladesh address and phone rules, reservations, SSLCommerz, bKash, Nagad and COD adapters (sandbox tested), order lifecycle, emails and SMS, invoices, shipping rules.
Done when: the 50-orders-for-10-units concurrency test passes, and each payment method completes in sandbox.
Phase 7: Import from other websites
Adapter framework, manual CSV and paste adapter first, then official-API adapters (Amazon SP-API, 1688 open platform) if credentials are provided, review queue, price markup, rights confirmation, re-import diff.
Done when: a manually imported product (variants, images, prices converted with markup) passes review and publishes; a blocked source is reported without stopping the batch.
Phase 8: Settings, discounts, polish, hardening
Full settings panel, discounts, reporting, accessibility audit, security review, load test (500 concurrent storefront users, p95 response under 800 ms for product pages), backup and restore procedure documented.
Done when: the final acceptance checklist in Section 17 is fully ticked.
Phase 9: MCP server (AI-agent connector) — added 2026-12-06 at the user's decision
An MCP server built into the store (Streamable HTTP transport at /mcp) so AI assistants (Muse, Claude, Cursor, etc.) can connect to the store the way they connect to other MCP servers. Tools are gated by the store's existing RBAC roles and every call is written to the audit log. Read-only tools first (search products, check stock, list orders, store stats); write tools (draft a product, adjust stock) only after the audit trail proves itself. Authentication is scoped tokens per staff member (created in admin, revocable, per-role scopes) — never one master key. Built after Phase 6, because the useful tools need orders and payments to exist first.
Done when: an MCP client can connect with a scoped token, list products and orders, check stock, and every call appears in the audit log; a token with read-only scope cannot perform a write; a revoked token is refused.
17. Final acceptance checklist
[ ] A product with 3 option axes and up to 250 variants can be created, with auto-generated variants and SKUs, and published.
[ ] Single product creation and batch upload both enforce every rule in Sections 5 and 6.
[ ] Batch upload shows all row errors, supports an error report download, and is idempotent.
[ ] Size charts can be created by hand, by paste, or by import, and display in cm and inches on the PDP.
[ ] The PDP shows the correct price, image and stock for each colour and size combination.
[ ] Sold-out and low-stock messages are correct.
[ ] No overselling under concurrent load (test passes).
[ ] Checkout works for SSLCommerz, bKash, Nagad and COD in sandbox.
[ ] Import works from a manual source end to end, and from official API sources when credentials are supplied.
[ ] No import adapter bypasses login, CAPTCHA, rate limits or bot protection.
[ ] Every settings page saves, validates, and is recorded in the audit log.
[ ] Permissions are enforced on the server, verified by tests for each role.
[ ] Storefront passes WCAG 2.1 AA automated checks and manual keyboard testing.
[ ] Mobile layouts tested at 360 px, 768 px, 1024 px and 1440 px.
[ ] Bengali and English text both display correctly, with no broken characters.
[ ] Money values are stored as integers; no floating-point arithmetic on money in code.
[ ] Times are stored in UTC and displayed in Asia/Dhaka.
[ ] Every storefront area in 3A.13 can be edited in the theme editor or code editor, as the table states.
[ ] Sections can be added, reordered, hidden, duplicated and removed in the theme editor, with undo.
[ ] Liquid syntax errors and schema errors block publishing and show file and line.
[ ] A theme can be exported as ZIP, uploaded again, and renders identically.
[ ] Version history and rollback work; auto-rollback triggers on a simulated error spike.
[ ] Inline scripts and disallowed external domains are blocked by the Content Security Policy.
[ ] Every edge case in 3A.14 and Section 15 has a passing test.
[ ] README explains setup, environment variables, seeding, running tests, deploying, and backing up.
[ ] DECISIONS.md lists every default chosen and every assumption made.
18. Deliverables
Full source code in the repository layout from Section 2.
README.md with setup steps that work on a fresh machine.
.env.example with every variable documented.
Database migrations and seed script with sample products (3 categories, 10 products, including one product with 3 option axes and 40 variants, and one size chart in cm).
The default theme in /themes/default, with every required file in 3A.3.
Test suite (unit, integration, end-to-end) with instructions to run it.
DECISIONS.md and CHANGELOG.md.
THEME-GUIDE.md for store staff (how to use the theme editor) and THEME-DEVELOPER.md (supported Liquid objects, filters and tags, schema reference, CLI and code editor use).
A short summary at the end of each phase: what was built, what passed, what is not done yet, and any risks.
End of specification.

