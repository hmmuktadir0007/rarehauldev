/**
 * Custom Liquid tags — spec §3A.2 / §3A.4.
 *
 * - CappedForTag: the built-in `for` with the 1,000-iteration cap (§3A.2).
 * - DepthRenderTag: `render` with Shopify-style short names
 *   (`{% render 'product-card' %}` -> `snippets/product-card.liquid`) and
 *   the nesting-depth cap of 10 (§3A.2 / §3A.14 "snippet calls itself").
 * - SectionTag: `{% section 'header' %}` renders a section file with the
 *   section object in scope; pre-rendered sections (from renderPage) are
 *   served from the shared map so per-section timeouts apply.
 * - SchemaTag / StyleTag / StylesheetTag / JavascriptTag / FormTag /
 *   PaginateTag / ContentForTag / LayoutTag: the remaining §3A.4 tags.
 *
 * Depth is tracked on a Symbol-keyed counter on the shared `globals`
 * object (LiquidJS passes the same globals reference into spawned child
 * contexts), so it survives `render` isolation and is invisible to
 * templates (symbols are not string keys).
 */
import { evalToken, Hash, RenderTag, Tag, toValue } from "liquidjs";
import type { Liquid, Context, Emitter } from "liquidjs";
import { RENDER_LIMITS } from "./limits";

export const DEPTH_KEY = Symbol.for("rarehaul.renderDepth");
export const SECTIONS_KEY = Symbol.for("rarehaul.sections");
export const CONTENT_FOR_KEY = Symbol.for("rarehaul.contentFor");

export type SectionMap = Record<string, string>;

/** Minimal shape of liquidjs's parse-stream (what block tags use). */
interface ParseStreamLike {
  on: (event: string, fn: (...args: never[]) => void) => ParseStreamLike;
  start: () => void;
  stop: () => void;
}

type TagCtorArgs = [token: unknown, remainTokens: unknown[], liquid: Liquid, parser: { parseStream: (tokens: unknown[]) => ParseStreamLike }];

interface TokenizerLike {
  readIdentifier: () => { content: string; size: () => number };
  readValue: () => { getText?: () => string } | undefined;
  skipBlank: () => void;
}

function bumpDepth(ctx: { globals?: Record<symbol, unknown> }, delta: number): number {
  const g = (ctx.globals ?? {}) as Record<symbol, unknown>;
  const next = ((g[DEPTH_KEY] as number | undefined) ?? 0) + delta;
  g[DEPTH_KEY] = next;
  return next;
}

function checkDepth(ctx: { globals?: Record<symbol, unknown> }): void {
  const g = (ctx.globals ?? {}) as Record<symbol, unknown>;
  const depth = (g[DEPTH_KEY] as number | undefined) ?? 0;
  if (depth > RENDER_LIMITS.maxRenderDepth) {
    throw new Error(
      `Render nesting exceeded the ${RENDER_LIMITS.maxRenderDepth}-level limit — a snippet is probably calling itself`,
    );
  }
}

/** Resolve a `render` argument to a loader path (no extension — the Liquid loader appends `.liquid`). */
export function resolveSnippetPath(name: string): string {
  const p = name.trim().replace(/^['"]|['"]$/g, "");
  if (p.includes("/")) return p;
  return `snippets/${p}`;
}

/** Resolve a `section` argument to a loader path (no extension — the Liquid loader appends `.liquid`). */
export function resolveSectionPath(type: string): string {
  const p = type.trim().replace(/^['"]|['"]$/g, "");
  if (p.includes("/")) return p;
  return `sections/${p}`;
}

function toEnumerable(val: unknown): unknown[] {
  const v = toValue(val);
  if (Array.isArray(v)) return v;
  if (typeof v === "string" && v.length > 0) return [v];
  if (v !== null && typeof v === "object" && Symbol.iterator in Object(v)) {
    return Array.from(v as Iterable<unknown>);
  }
  if (v !== null && typeof v === "object") {
    return Object.keys(v as Record<string, unknown>).map((k) => [
      k,
      (v as Record<string, unknown>)[k],
    ]);
  }
  return [];
}

function applyModifiers(collection: unknown[], hash: Record<string, unknown>): unknown[] {
  let out = collection;
  const offset = Number(hash.offset ?? 0);
  if (offset > 0) out = out.slice(offset);
  else if (offset < 0) out = out.slice(Math.max(out.length + offset, 0));
  if (hash.limit !== undefined) {
    const n = Number(hash.limit);
    out = out.slice(0, Math.max(n + Math.min(offset, 0), 0));
  }
  if (hash.reversed) out = [...out].reverse();
  return out;
}

function tagText(token: unknown): string {
  return (token as { getText: () => string }).getText();
}

function tagTokenizer(tag: Tag): TokenizerLike {
  return (tag as unknown as { tokenizer: TokenizerLike }).tokenizer;
}

function tagLiquid(tag: Tag): Liquid {
  return (tag as unknown as { liquid: Liquid }).liquid;
}

/**
 * `for` with the §3A.2 iteration cap. Follows the built-in ForTag's
 * parsing (variable, collection, limit/offset/reversed hash, else/endfor)
 * and forloop semantics, but throws when the loop would run more than
 * 1,000 iterations.
 */
export class CappedForTag extends Tag {
  private variable = "";
  private collection: unknown = null;
  private hash: Hash | null = null;
  private templates: unknown[] = [];
  private elseTemplates: unknown[] = [];

  constructor(...args: TagCtorArgs) {
    const [token, remainTokens, liquid, parser] = args;
    super(token as never, remainTokens as never, liquid as never);
    const tokenizer = tagTokenizer(this);
    const variable = tokenizer.readIdentifier();
    const inStr = tokenizer.readIdentifier();
    const collection = tokenizer.readValue();
    if (!variable.size() || inStr.content !== "in" || !collection) {
      throw new Error(`illegal tag: ${tagText(token)}`);
    }
    this.variable = variable.content;
    this.collection = collection;
    this.hash = new Hash(tokenizer as never, liquid.options.keyValueSeparator);
    let p: unknown[] = this.templates;
    const stream = parser.parseStream(remainTokens);
    stream
      .on("start", () => { p = this.templates; })
      .on("tag:else", () => { p = this.elseTemplates; })
      .on("tag:endfor", () => stream.stop())
      .on("template", (tpl: unknown) => { p.push(tpl); })
      .on("end", () => { throw new Error(`tag ${tagText(token)} not closed`); });
    stream.start();
  }

  *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    const liquid = tagLiquid(this);
    const hash = (yield* (this.hash as unknown as {
      render: (ctx: Context) => Generator<unknown, Record<string, unknown>, unknown>;
    }).render(ctx)) as Record<string, unknown>;
    const collection = applyModifiers(
      toEnumerable(yield evalToken(this.collection as never, ctx)),
      hash,
    );
    if (collection.length > RENDER_LIMITS.maxLoopIterations) {
      throw new Error(
        `for loop exceeds the ${RENDER_LIMITS.maxLoopIterations.toLocaleString()}-iteration limit`,
      );
    }
    if (collection.length === 0) {
      yield liquid.renderer.renderTemplates(this.elseTemplates as never, ctx, emitter);
      return;
    }
    const forloop = {
      length: collection.length,
      index: 1,
      index0: 0,
      first: true,
      last: collection.length === 1,
      rindex: collection.length,
      rindex0: collection.length - 1,
      next() {
        this.index += 1;
        this.index0 += 1;
        this.first = false;
        this.last = this.index === this.length;
        this.rindex -= 1;
        this.rindex0 -= 1;
      },
    };
    const scope: Record<string, unknown> = { forloop };
    ctx.push(scope as never);
    try {
      for (const item of collection) {
        scope[this.variable] = item;
        (ctx as unknown as { continueCalled: boolean; breakCalled: boolean }).continueCalled = false;
        (ctx as unknown as { continueCalled: boolean; breakCalled: boolean }).breakCalled = false;
        yield liquid.renderer.renderTemplates(this.templates as never, ctx, emitter);
        if ((ctx as unknown as { breakCalled: boolean }).breakCalled) break;
        forloop.next();
      }
    } finally {
      (ctx as unknown as { continueCalled: boolean; breakCalled: boolean }).continueCalled = false;
      (ctx as unknown as { breakCalled: boolean }).breakCalled = false;
      ctx.pop();
    }
  }
}

/** `render` with short-name resolution and the depth cap. */
export class DepthRenderTag extends RenderTag {
  constructor(...args: TagCtorArgs) {
    const [token, remainTokens, liquid, parser] = args;
    super(token as never, remainTokens as never, liquid as never, parser as never);
    const file = (this as unknown as { file?: unknown }).file;
    if (typeof file === "string") {
      (this as unknown as { file: string }).file = resolveSnippetPath(file);
    }
  }

  *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    bumpDepth(ctx as never, 1);
    try {
      checkDepth(ctx as never);
      yield* super.render(ctx, emitter);
    } finally {
      bumpDepth(ctx as never, -1);
    }
  }
}

/**
 * `{% section 'header' %}` — serves the pre-rendered section from the
 * shared map when renderPage built one; otherwise renders the section
 * file inline with the current scope.
 */
export class SectionTag extends Tag {
  private sectionType = "";

  constructor(...args: TagCtorArgs) {
    const [token, remainTokens, liquid] = args;
    super(token as never, remainTokens as never, liquid as never);
    const value = tagTokenizer(this).readValue();
    this.sectionType = (value?.getText?.() ?? "").replace(/^['"]|['"]$/g, "");
  }

  *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    const liquid = tagLiquid(this);
    const g = (ctx.globals ?? {}) as Record<symbol, unknown>;
    const preRendered = (g[SECTIONS_KEY] as SectionMap | undefined)?.[this.sectionType];
    if (preRendered !== undefined) {
      emitter.write(preRendered);
      return;
    }
    bumpDepth(ctx as never, 1);
    try {
      checkDepth(ctx as never);
      const path = resolveSectionPath(this.sectionType);
      const templates = (yield liquid.parseFile(path, "partials" as never)) as unknown;
      yield liquid.renderer.renderTemplates(templates as never, ctx, emitter);
    } finally {
      bumpDepth(ctx as never, -1);
    }
  }
}

/** `{% schema %}…{% endschema %}` — consumed at lint/save time; renders nothing. */
export class SchemaTag extends Tag {
  constructor(...args: TagCtorArgs) {
    const [token, remainTokens, liquid, parser] = args;
    super(token as never, remainTokens as never, liquid as never);
    const stream = parser.parseStream(remainTokens);
    stream
      .on("tag:endschema", () => stream.stop())
      .on("end", () => { throw new Error("schema tag not closed"); });
    stream.start();
  }

  *render(): Generator<unknown, void, unknown> {
    // Nothing to render.
  }
}

/** `{% style %}…{% endstyle %}` — section CSS, output once per page. */
export class StyleTag extends Tag {
  private templates: unknown[] = [];

  constructor(...args: TagCtorArgs) {
    const [token, remainTokens, liquid, parser] = args;
    super(token as never, remainTokens as never, liquid as never);
    const stream = parser.parseStream(remainTokens);
    stream
      .on("tag:endstyle", () => stream.stop())
      .on("template", (tpl: unknown) => { this.templates.push(tpl); })
      .on("end", () => { throw new Error("style tag not closed"); });
    stream.start();
  }

  *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    const liquid = tagLiquid(this);
    emitter.write("<style>");
    yield liquid.renderer.renderTemplates(this.templates as never, ctx, emitter);
    emitter.write("</style>");
  }
}

/** `{% stylesheet %}` — like style, for a named asset (no-op alias). */
export class StylesheetBlockTag extends StyleTag {}

/**
 * `{% javascript %}…{% endjavascript %}` — inline scripts are developer
 * role only (spec §3A.8) and are rendered under the CSP nonce. Other
 * roles get nothing (and a warning recorded by the engine).
 */
export class JavascriptTag extends Tag {
  private templates: unknown[] = [];
  private developerRole: boolean;
  private nonce: string;
  private onBlocked: (msg: string) => void;

  constructor(
    token: unknown,
    remainTokens: unknown[],
    liquid: Liquid,
    parser: { parseStream: (tokens: unknown[]) => ParseStreamLike },
    opts: { developerRole: boolean; nonce: string; onBlocked: (msg: string) => void },
  ) {
    super(token as never, remainTokens as never, liquid as never);
    this.developerRole = opts.developerRole;
    this.nonce = opts.nonce;
    this.onBlocked = opts.onBlocked;
    const stream = parser.parseStream(remainTokens);
    stream
      .on("tag:endjavascript", () => stream.stop())
      .on("template", (tpl: unknown) => { this.templates.push(tpl); })
      .on("end", () => { throw new Error("javascript tag not closed"); });
    stream.start();
  }

  *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    if (!this.developerRole) {
      this.onBlocked("Inline javascript requires the theme developer role — block omitted");
      return;
    }
    const liquid = tagLiquid(this);
    emitter.write(`<script nonce="${this.nonce}">`);
    yield liquid.renderer.renderTemplates(this.templates as never, ctx, emitter);
    emitter.write("</script>");
  }
}

/**
 * `{% form 'contact' %}…{% endform %}` — renders a plain HTML form.
 * Server-side validation happens in the platform routes (spec §3A.4).
 */
export class FormTag extends Tag {
  private kind = "contact";
  private templates: unknown[] = [];

  constructor(...args: TagCtorArgs) {
    const [token, remainTokens, liquid, parser] = args;
    super(token as never, remainTokens as never, liquid as never);
    const value = tagTokenizer(this).readValue();
    this.kind = (value?.getText?.() ?? "'contact'").replace(/^['"]|['"]$/g, "");
    const stream = parser.parseStream(remainTokens);
    stream
      .on("tag:endform", () => stream.stop())
      .on("template", (tpl: unknown) => { this.templates.push(tpl); })
      .on("end", () => { throw new Error("form tag not closed"); });
    stream.start();
  }

  *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    const liquid = tagLiquid(this);
    const action =
      this.kind === "customer_login" ? "/account/login"
      : this.kind === "create_customer" ? "/account/register"
      : this.kind === "recover_customer_password" ? "/account/forgot-password"
      : "/contact";
    emitter.write(`<form action="${action}" method="post">`);
    yield liquid.renderer.renderTemplates(this.templates as never, ctx, emitter);
    emitter.write("</form>");
  }
}

/**
 * `{% paginate collection.products by 24 %}…{% endpaginate %}` — slices
 * the collection for the current page (from request.page) and exposes
 * the `paginate` object; the sliced collection replaces the named
 * collection in the inner scope.
 */
export class PaginateTag extends Tag {
  private collectionValue: unknown = null;
  private byValue: unknown = null;
  private expression = "";
  private perPage = 24;
  private templates: unknown[] = [];

  constructor(...args: TagCtorArgs) {
    const [token, remainTokens, liquid, parser] = args;
    super(token as never, remainTokens as never, liquid as never);
    const tokenizer = tagTokenizer(this);
    const value = tokenizer.readValue();
    this.collectionValue = value;
    this.expression = value?.getText?.() ?? "";
    const by = tokenizer.readIdentifier();
    if (by.content === "by") {
      tokenizer.skipBlank();
      this.byValue = tokenizer.readValue();
      const literal = Number((this.byValue as { getText?: () => string })?.getText?.() ?? "");
      if (Number.isFinite(literal) && literal > 0) this.perPage = Math.floor(literal);
    }
    const stream = parser.parseStream(remainTokens);
    stream
      .on("tag:endpaginate", () => stream.stop())
      .on("template", (tpl: unknown) => { this.templates.push(tpl); })
      .on("end", () => { throw new Error("paginate tag not closed"); });
    stream.start();
  }

  *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    const liquid = tagLiquid(this);
    // `by` may be a literal or a variable (e.g. section.settings.per_page).
    if (this.byValue) {
      const n = Number(toValue(yield evalToken(this.byValue as never, ctx)));
      if (Number.isFinite(n) && n > 0) this.perPage = Math.floor(n);
    }
    const collection = toEnumerable(
      yield evalToken(this.collectionValue as never, ctx),
    );
    const request = (ctx as unknown as { get: (k: string[]) => unknown }).get?.(["request"]) as
      | { page?: number }
      | undefined;
    const page = Math.max(1, Number(request?.page ?? 1) || 1);
    const pages = Math.max(1, Math.ceil(collection.length / this.perPage));
    const current = Math.min(page, pages);
    const sliced = collection.slice((current - 1) * this.perPage, current * this.perPage);
    const paginate = {
      current_page: current,
      page_size: this.perPage,
      pages,
      items: collection.length,
      previous: current > 1 ? { url: `?page=${current - 1}` } : null,
      next: current < pages ? { url: `?page=${current + 1}` } : null,
    };
    const root = this.expression.split(".")[0].trim();
    const scope: Record<string, unknown> = { paginate };
    if (root) {
      const parent = (ctx as unknown as { get: (k: string[]) => unknown }).get?.([root]);
      if (parent && typeof parent === "object") {
        const tail = this.expression.split(".").slice(1);
        if (tail.length === 1) {
          scope[root] = { ...(parent as Record<string, unknown>), [tail[0]]: sliced };
        } else {
          scope[root] = parent;
        }
      }
    }
    ctx.push(scope as never);
    try {
      yield liquid.renderer.renderTemplates(this.templates as never, ctx, emitter);
    } finally {
      ctx.pop();
    }
  }
}

/**
 * `{% content_for 'header' %}…{% endcontent_for %}` — captures the block
 * into the shared globals map; the layout reads it as content_for_header.
 */
export class ContentForTag extends Tag {
  private contentName = "";
  private templates: unknown[] = [];

  constructor(...args: TagCtorArgs) {
    const [token, remainTokens, liquid, parser] = args;
    super(token as never, remainTokens as never, liquid as never);
    const value = tagTokenizer(this).readValue();
    this.contentName = (value?.getText?.() ?? "").replace(/^['"]|['"]$/g, "");
    const stream = parser.parseStream(remainTokens);
    stream
      .on("tag:endcontent_for", () => stream.stop())
      .on("template", (tpl: unknown) => { this.templates.push(tpl); })
      .on("end", () => { throw new Error("content_for tag not closed"); });
    stream.start();
  }

  *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    const liquid = tagLiquid(this);
    const captured: string[] = [];
    const captureEmitter = { write: (s: string) => { captured.push(s); } } as Emitter;
    yield liquid.renderer.renderTemplates(this.templates as never, ctx, captureEmitter);
    const g = (ctx.globals ?? {}) as Record<symbol, unknown>;
    const map = ((g[CONTENT_FOR_KEY] as Record<string, string> | undefined) ?? {}) as Record<string, string>;
    map[this.contentName] = captured.join("");
    g[CONTENT_FOR_KEY] = map;
  }
}

/** `{% layout 'theme' %}` / `{% layout none %}` — layout is chosen by the renderer; no-op. */
export class LayoutTag extends Tag {
  *render(): Generator<unknown, void, unknown> {
    // Layout selection happens in renderPage, not in templates.
  }
}
