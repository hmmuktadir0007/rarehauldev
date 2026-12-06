/**
 * GET /theme-assets/[...path] — serves theme assets (assets/theme.css,
 * assets/theme.js, SVG icons) from the live theme's file map, falling
 * back to the repo default theme. Text assets only; binary assets are
 * not stored in the theme file map.
 */
import { NextResponse } from "next/server";
import { themeFilesForRequest } from "@/lib/theme-render";

export const runtime = "nodejs";

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

export async function GET(_req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const rel = `assets/${path.join("/")}`;
  if (rel.includes("..")) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { files } = await themeFilesForRequest();
  const content = files[rel];
  if (content === undefined) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const ext = rel.slice(rel.lastIndexOf("."));
  return new NextResponse(content, {
    headers: {
      "Content-Type": CONTENT_TYPES[ext] ?? "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}
