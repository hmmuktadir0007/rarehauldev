# Theme Guide — for store staff

How to change how the Rarehaul store looks, using the theme editor in the
admin area. You do not need to write code for everyday changes; the code
editor is covered separately in `THEME-DEVELOPER.md`.

> Where things live: **Admin → Online Store**. A theme is a set of files
> (templates, sections, settings, assets) stored in the database. The
> storefront always renders from the **live** theme; editing never touches
> the live store until you publish.

## Themes, versions and publishing

- **Themes library** (`/admin/online-store`) lists every theme with its
  status: **LIVE** (what customers see), **DRAFT** (being worked on) or
  **ARCHIVED**.
- There is exactly one live theme at a time. Publishing a theme makes it
  live and demotes the previous live theme to draft.
- **You can never edit the live theme directly.** Duplicate it (or open a
  draft) and edit that instead — this is what keeps a half-finished change
  off the store.
- Every save creates a **new version** with a short summary of what changed
  (e.g. "Changed settings: color_primary"). Nothing is ever overwritten:
  the full history is kept.
- **Versions** (`/admin/online-store/[id]/versions`) shows the history with
  a diff between any two versions. **Roll back** restores an earlier
  version's files as a new version — the history is preserved, so a
  rollback can itself be rolled back.
- **Publish is blocked** when the theme fails validation: a Liquid syntax
  error, a broken section schema, a missing required file, or a template
  that fails its test render. The publish dialog shows the error with the
  file and line number — fix that first. A theme that fails its test render
  can never go live.
- **Auto-rollback:** if the live theme starts erroring after a publish
  (more than 10 renders in 5 minutes with an error rate above the
  threshold — 2% by default, changeable in **Settings → Security**), the
  system automatically reverts the live theme to the version before the
  publish and writes an audit entry (`themes.auto_rollback`). You will find
  the revert in the version history with a summary starting
  "Auto-rollback: …". Check the version history after any incident before
  re-publishing.

## The visual theme editor

Open a draft theme → **Editor**. The editor shows the theme's sections in
page order, with the theme settings on the side.

### Sections

Each page is built from sections (header, hero carousel, collection grid,
product info, footer, …). For every section you can:

- **Edit its settings** — the fields the theme developer defined for that
  section (text, colours, images, links, numbers). Changing a setting
  updates the preview.
- **Reorder** — drag sections up/down, or use the move controls.
- **Hide / show** — a hidden section stays in the theme but is not rendered.
- **Duplicate** — copy a section to reuse it with different settings.
- **Remove** — deletes the section from that template.
- **Undo** — every editor action can be undone (Ctrl+Z / the Undo button);
  a mistake is one click away from being fixed, and nothing is saved until
  you press **Save**.

### Theme settings (global)

**Settings → Theme settings** (or the "Theme settings" panel in the
editor) edits the values in `config/settings_data.json`: colours, fonts,
the announcement bar, delivery text, payment text, hero slides, footer
copy, and the default size-chart unit. These are the store-wide defaults;
section settings override them for one section only.

**Colour schemes:** the theme defines three schemes — Light, Dark and
Sale. Each scheme has a background, text, border and button colour. The
editor checks contrast and warns you if a scheme fails WCAG AA
(4.5:1 for normal text). Keep the muted text colour dark enough to read
on the light-grey surface — it is `#6E6E6E` by default for that reason.

**Bengali / English:** text comes from the locale files
(`locales/en.default.json`, `locales/bn.json`). The store shows Bengali
when the visitor picks বাংলা and English otherwise. If a string is missing
in Bengali, the English text is shown instead — nothing ever renders blank.

## Import and export (ZIP)

- **Export** downloads the whole theme as a `.zip` (max 10 MB). It contains
  exactly the theme's files, so it can be stored as a backup or handed to
  a developer.
- **Import** uploads a `.zip` and creates a new draft theme from it. The
  ZIP is validated before anything is saved: file names must be lowercase
  (letters, digits, hyphens, underscores, dots, max 80 characters), no file
  may exceed 512 KB, total CSS may not exceed 1 MB, and forbidden files
  (`.env`, credentials, private keys, `.gitignore`) are rejected. An
  imported theme renders identically to the exported one — the file set is
  the same — but always check the preview before publishing, because the
  import creates a draft, never a live theme.

## Preview

- **Preview** renders any draft theme in a new tab without making it live,
  using a 7-day preview token. Share the preview link with a colleague to
  review a change; the token expires after 7 days.
- Preview shows the theme exactly as customers would see it, including
  real products, prices and size charts.

## What the editor cannot do

- It cannot send email or SMS (notifications are templates only; sending
  is not connected — see `DECISIONS.md`).
- It cannot change prices, stock, products, orders or discounts — those
  live in their own admin areas and are not part of the theme.
- It cannot run code from the internet: external scripts are only allowed
  from domains on the store's allow-list, and inline scripts are blocked
  by the Content Security Policy. If a section needs a third-party script,
  ask a developer — it is a deployment setting, not a theme setting.

## If something looks wrong after a publish

1. Open **Versions** for the live theme and check the latest version's
   summary — it says what changed.
2. If the change is the cause, **Roll back** to the previous version. The
   store returns to the earlier look immediately.
3. If the site is erroring on many pages, check whether auto-rollback
   already reverted it (look for an "Auto-rollback" version).
4. If the store still looks wrong, check **Settings → Security** for the
   auto-rollback threshold, and the audit log
   (**Admin → Audit log**) for who published what, and when.
