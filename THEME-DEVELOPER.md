# Theme Developer Guide

Reference for the Rarehaul Liquid theme engine (`@ecommerce/theme-engine`,
`packages/theme-engine/src/`). Everything here is implemented; nothing is
aspirational. The default theme in `themes/default/` is the working example
of every feature below.

## Engine overview

- **LiquidJS** (`liquidjs`), server-side only, sandboxed: a fresh engine is
  created per render (or per theme version) via
  `createThemeEngine(files, opts)`, so globals never leak between requests
  or themes.
- API (`packages/theme-engine/src/engine.ts`):
  - `renderPage(template, scope, { layoutPath, preview })` — renders a
    parsed template inside a layout; returns `{ html, warnings }`.
  - `renderSection(type, sectionScope, scope)` — renders one section.
  - `renderSource(source, scope, fileLabel)` — renders an arbitrary Liquid
    string (used by notification templates and the code editor preview).
  - `parse(source)` — parses Liquid into a template (syntax errors become
    `ThemeRenderError` with file + line).
- **Render limits** (`RENDER_LIMITS`, `limits.ts`): template 512 KB,
  section 200 ms, page 2000 ms, loop 1000 iterations, render depth 10.
  Exceeding a limit fails the render with an error naming the limit.
- **Escaping:** output is HTML-escaped by default. Use the `raw` filter
  only for values the engine itself generated (image tags, JSON, SVG) —
  the linter flags `raw` on untrusted input (`raw_filter`, error
  `raw_filter_role` when the role is not `raw`).
- **CSP:** the storefront sends a strict Content-Security-Policy
  (see `apps/storefront/src/middleware.ts`). Inline `<script>` is blocked;
  theme JavaScript must live in `assets/*.js` and be loaded with
  `script_tag`. External scripts are only allowed from domains on the
  allow-list (`RAREHAUL_CSP_ALLOWED_DOMAINS`); `script_tag` drops anything
  else and records a warning.

## File layout

```
themes/<name>/
  layout/theme.liquid          # every page wraps in this layout
  layout/password.liquid       # password page layout
  templates/*.json             # page templates: sections + order + settings
  templates/customers/*.json   # account templates
  sections/*.liquid            # one file per section type
  snippets/*.liquid            # reusable fragments (rendered with {% render %})
  config/settings_schema.json  # global setting definitions (the editor form)
  config/settings_data.json    # global setting values
  locales/en.default.json      # English strings (required)
  locales/bn.json              # Bengali strings
  assets/theme.css             # theme stylesheet (max 300 KB per file)
  assets/theme.js              # theme script (max 300 KB per file)
```

**Required files** (`REQUIRED_THEME_FILES`, `index.ts`): both config
files, both layouts, `templates/index.json`, `collection.json`,
`product.json`, `cart.json`, `search.json`, `page.json`, `404.json`, and
`locales/en.default.json`. A theme missing any of these cannot publish
(lint error `missing_file`).

**Templates** are JSON: `{ "sections": { "<id>": { "type": "<section>",
"settings": { … } } }, "order": ["<id>", …] }`. The editor manipulates
this JSON (add / reorder / hide / duplicate / remove / undo).

**Sections** are Liquid files with a `{% schema %}` block at the end
containing the section's settings definition (see Schema below). The
section file may also use `{% stylesheet %}` and `{% javascript %}` blocks.
A section without a `{% schema %}` block is a lint error
(`missing_schema`).

## Liquid objects (scope)

Built by `packages/theme-engine/src/scope.ts` (`build*Scope`). All money
is **integer paisa**; format it with the `money` filters, never with
floating-point arithmetic.

| Object | Key fields |
|---|---|
| `shop` | `name` ("Rarehaul"), `currency` ("BDT"), `domain`, `url`, `settings` (merged global settings) |
| `routes` | `root_url`, `cart_url` (`/bag`), `cart_add_url`, `cart_update_url`, `checkout_url`, `search_url`, `account_url`, `account_login_url`, `account_register_url`, `account_logout_url`, `collections_url` |
| `product` | `id`, `title`, `handle`, `description`, `vendor`, `tags`, `images[]` (`url`, `alt`, `width`, `height`), `variants[]`, `options[]`, `price` (min variant paisa), `compare_at_price`, `available`, `selected_variant`, `size_chart` |
| `product.variants[]` | `id`, `title` ("Colour / Size"), `price`, `compare_at_price`, `available`, `inventory_quantity` (on-hand minus reserved, floored at 0), `sku`, `option1/2/3`, `image` (`url`, `alt`) |
| `collection` | `id`, `title`, `handle`, `description`, `products[]`, `products_count`, `image` |
| `cart` | `item_count`, `total_price` (paisa), `items[]` (`title`, `variant_title`, `quantity`, `price`, `image`, `url`) |
| `customer` | `first_name`, `last_name`, `email`, `orders[]` (each with `url`); `null` when signed out |
| `gift_card` | `code`, `balance` (paisa), `expired` |
| `section` | the section's own `id`, `settings` (its schema values), `blocks` |
| `template` | the current template name, e.g. `product`, `collection`, `index` |
| `request` | `locale` (`en` / `bn`), `path`, `query` |

Section scope is built by `buildSectionScope` (`engine.ts`): the section's
settings are merged over the schema defaults, and `settings` is also
available as `section.settings`.

## Filters

Custom filters registered by `registerThemeFilters`
(`filters.ts`). Everything else is LiquidJS built-ins (`escape`,
`strip_html`, `truncate`, `date` is overridden, math, list ops, …).

**Money** (integer paisa in, formatted BDT out — `৳1,250` style):

| Filter | Output |
|---|---|
| `money` | `৳1,250` |
| `money_with_currency` | `৳1,250 BDT` |
| `money_without_currency` | `1,250` |
| `money_without_trailing_zeros` | `৳1,250` / `৳1,250.50` |

**Assets / media:**

| Filter | Behaviour |
|---|---|
| `asset_url` | `/assets/<file>` under the theme asset base |
| `asset_img_url: width` | asset URL with `?width=` |
| `image_url: width, crop:` | product/image URL with optional width + crop |
| `img_tag: alt, width:, class:` | full `<img>` with `srcset` 400/800/1200/2000, `loading="lazy"` by default |
| `script_tag` | `<script src defer>`; external URLs only from the allow-list, otherwise dropped + warning |
| `stylesheet_tag` | `<link rel="stylesheet">`; external URLs are always dropped |
| `inline_asset_content` | inlines an asset file's content (use for small SVG/CSS only) |
| `svg` | renders an SVG string, or loads `assets/icons/<name>.svg` / `assets/<name>` |

**Text / i18n / date:**

| Filter | Behaviour |
|---|---|
| `t: key, var: value` | translated string from the locale files; `{{ var }}` interpolation; falls back to the key itself when missing |
| `date: "%Y-%m-%d"` | formats in **Asia/Dhaka** (overridden from LiquidJS default) |
| `handleize` | Shopify-style handle (`"Classic Cotton Tee"` → `"classic-cotton-tee"`) |
| `url_for` | builds a store URL for a product / collection / page object |
| `link_to: text` / `link_to_type` / `link_to_vendor` | anchor tags for the object / its type / vendor |
| `json` / `jsonify` | JSON-encodes a value (emitted raw — only for data you built) |
| `size_chart_table: chart, selected_size:` | renders a size chart as an HTML table with `data-cm` / `data-in` cells so the client can toggle units; accepts the DB shape (`measurements`/`sizes`/`cells`, canonical cm) or a `{ headers, rows }` table |
| `variant_option_values: product, "Size"` | distinct values of one option across the product's variants |
| `in_stock_label` | "In stock" / "Sold out" for a variant or product |

## Tags

Standard LiquidJS tags work (`if`, `for`, `assign`, `capture`, `case`,
`include` is **not** available — use `{% render %}` for snippets).
Theme-specific tags (`tags.ts`):

- `{% schema %} … {% endschema %}` — the section's settings JSON (sections
  only; a schema block anywhere else is a lint warning
  `schema_unexpected`).
- `{% stylesheet %} … {% endstylesheet %}` — section CSS, collected into
  the page.
- `{% javascript %} … {% endjavascript %}` — section JS, collected into
  the page (still subject to the CSP: no inline execution, it is moved to
  an asset).
- `{% section 'type' %}` — renders a section by type inside a template.
- `{% sections 'group' %}` — renders a section group.
- `{% form 'type' %} … {% endform %}` — storefront forms (cart, contact,
  customer login/register, search).
- `{% paginate collection.products by 24 %} … {% endpaginate %}` — paging;
  `paginate` object exposes `current_page`, `pages`, `next`, `previous`.
- `{% content_for 'header' %} … {% endcontent_for %}` — named content
  blocks filled into the layout.
- `{% render 'snippet', var: value %}` — snippets, with an isolated scope
  (only the passed variables are visible).

Unknown tags are a lint error (`unknown_tag`); unknown filters are a lint
error (`unknown_filter`).

## Schema reference (`config/settings_schema.json` and section schemas)

Validated by `packages/theme-engine/src/schema.ts`
(`validateSectionSchema`, `validateSettingsSchema`).

**Global schema** (`config/settings_schema.json`): an array of groups,
each `{ "name": "…", "settings": [ … ] }`.

**Section schema** (`{% schema %}` block): a JSON object:

```json
{
  "name": "Hero carousel",
  "settings": [
    { "type": "checkbox", "id": "autoplay", "label": "Auto-play", "default": true },
    { "type": "range", "id": "speed", "label": "Speed (seconds)", "min": 2, "max": 10, "step": 1, "default": 5 },
    { "type": "select", "id": "layout", "label": "Layout", "options": [
      { "value": "full", "label": "Full width" },
      { "value": "boxed", "label": "Boxed" } ], "default": "full" },
    { "type": "header", "content": "Slides" },
    { "type": "paragraph", "content": "Each slide links to a collection." }
  ],
  "blocks": [
    { "type": "slide", "name": "Slide", "settings": [
      { "type": "text", "id": "headline", "label": "Headline" } ] }
  ],
  "presets": [ { "name": "Hero carousel", "settings": { "autoplay": true } } ]
}
```

**Setting types** (`SETTING_TYPES`): `checkbox`, `number`, `range`,
`text`, `textarea`, `select`, `radio`, `color`, `image_picker`,
`url`, `product`, `collection`, `page`, `blog`, `article`,
`product_list`, `collection_list`, `header`, `paragraph`.

**Rules enforced by the validator:**

- `header` / `paragraph` are display-only: they carry `content`, no `id`
  or `label`, and no default.
- `select` / `radio` require a non-empty `options` array.
- `range` requires `min` / `max` (and `step` is honoured by the editor).
- Every setting id must match `^[a-z][a-z0-9_]*$` and have a label.
- Defaults are type-checked (`checkbox` → boolean, `range`/`number` →
  number, `select`/`radio` → one of the options, etc.).
- A value outside a `range`'s min/max is a validation error, not a clamp.

**Colour schemes:** `settingsToCssVars` (`cssvars.ts`) turns the global
settings into CSS variables (`--color-primary`, `--color-text-muted`,
…). `checkSchemeContrast` computes WCAG contrast for each scheme and
reports failures — the editor surfaces these as warnings. The default
muted text is `#6E6E6E` (4.68:1 on the `#F5F5F5` surface, 5.10:1 on
white); do not darken it back to `#757575` — that fails AA on surfaces.

## CLI, code editor and lint

There is no standalone theme CLI binary. Theme work happens through:

- **The code editor** (`/admin/online-store/[id]/code`): edit any theme
  file, with the linter running on every save. Saving creates a new
  version; nothing is published until you publish.
- **The theme linter** (`lintTheme`, `lint.ts`): runs on save, on import
  and before publish. Errors block publishing; warnings do not. Rules:

  | Code | Severity | Meaning |
  |---|---|---|
  | `liquid_syntax` | error | Liquid parse error, with file + line |
  | `unknown_tag` / `unknown_filter` | error | tag/filter the engine does not know |
  | `missing_schema` | error | section file without `{% schema %}` |
  | `schema_json` / `schema_invalid` | error | schema block is not valid JSON / fails validation |
  | `raw_filter` / `raw_filter_role` | warning / error | `raw` used on untrusted input |
  | `img_no_alt` | warning | `<img>` without alt text |
  | `button_no_label` / `link_icon_only` | warning | control with no accessible label |
  | `hardcoded_color` | warning | literal hex colour instead of a CSS variable |
  | `outline_none` | warning | `outline: none` without a replacement focus style |
  | `missing_file` | error | a required file is absent |
  | `bad_filename` | error | file name not lowercase / too long (max 80 chars) |
  | `file_too_large` | error | file over 512 KB |
  | `css_too_large` / `js_too_large` | error | a CSS/JS file over 300 KB |
  | `css_total_too_large` | error | total CSS over 1 MB |

- **Test render before publish** (`validateThemeForPublish`,
  `testRenderTheme`): every template is rendered against real shop data
  within the §3A.2 limits. A failing template blocks publishing with the
  template name and the error.
- **ZIP import/export** (`zip.ts`): max 10 MB ZIP, 512 KB per file,
  allowed extensions `.liquid .json .css .js .svg .png .jpg .jpeg .webp
  .avif .gif .woff .woff2 .ttf .otf .md`; forbidden names include `.env`,
  `credentials.json`, private keys, `.gitignore`, `.gitmodules`.
  `validateThemeZip` returns per-file errors before anything is written.
- **Versioning / rollback** (`packages/db/src/themes.ts`): `createTheme`,
  `saveThemeFiles`, `publishTheme`, `rollbackTheme`, `duplicateTheme`,
  `deleteTheme` (never the live theme), `diffThemeVersions`,
  `createPreviewToken` (7 days) / `resolvePreviewToken`, `logRender` /
  `checkAutoRollback` (10 renders in 5 min, error rate above the
  threshold from Settings → Security, default 2%, env override
  `RAREHAUL_AUTO_ROLLBACK_THRESHOLD_PCT` / disable with
  `RAREHAUL_AUTO_ROLLBACK_ENABLED=0`).
- **Section JavaScript** (`themes/default/assets/theme.js`): sections
  register with `window.Storefront.registerSection(type, initFn)`. The
  size-guide modal is a native `<dialog>` opened with `showModal()` —
  focus trap, Escape-to-close and focus return are native browser
  behaviour; do not re-implement them.

## Debugging a broken theme

1. Run the linter (code editor save, or the publish dialog) — it gives
   file + line for every error.
2. `ThemeRenderError` messages carry the file and line of the failing
   Liquid (`parseLiquidError`).
3. Check the render log: `logRender` records every render with success,
   template, duration and error. A spike in failures is what triggers
   auto-rollback.
4. If a section renders blank, check its `{% schema %}` — a schema error
   blocks the whole publish, and a missing setting falls back to the
   schema default, not to an empty string.
5. Money is always integer paisa in scope (`price`, `total_price`,
   `compare_at_price`). If a price shows as `1250.5`, something divided
   by 100 somewhere — find it and remove it; the `money` filters do the
   formatting.
