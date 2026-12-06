/**
 * GET /api/admin/themes — library list. Seeds the Default theme from
 * themes/default on first use (draft status, never live by default).
 * POST /api/admin/themes — create from JSON {name, files?} or upload a
 * theme ZIP (multipart: name + zip file), validated per §3A.11.
 */
import { NextResponse } from "next/server";
import {
  listThemes,
  createTheme,
  seedNotificationTemplates,
  type ThemeFiles,
} from "@ecommerce/db/themes";
import { validateThemeZip } from "@ecommerce/theme-engine";
import { prisma } from "@ecommerce/db";
import { requireAdmin, readJson } from "@/lib/admin-api";
import { readThemeDir, defaultThemeDir } from "@/lib/theme-files";

export const runtime = "nodejs";

async function ensureSeeded(actor: { id: string; name?: string }) {
  const count = await prisma.theme.count();
  if (count === 0) {
    try {
      const files = await readThemeDir(defaultThemeDir());
      await createTheme("Default", files, actor);
    } catch {
      // No theme on disk (e.g. packaged deploy without the repo theme):
      // the library simply starts empty and staff upload a ZIP.
    }
  }
  await seedNotificationTemplates(actor);
}

export async function GET() {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  await ensureSeeded(gate.actor);
  return NextResponse.json({ themes: await listThemes() });
}

export async function POST(req: Request) {
  const gate = await requireAdmin("themes.edit_code");
  if ("error" in gate) return gate.error;
  const contentType = req.headers.get("content-type") ?? "";

  if (contentType.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return NextResponse.json({ error: "Expected a multipart form upload" }, { status: 400 });
    }
    const name = String(form.get("name") ?? "").trim() || "Uploaded theme";
    const zipFile = form.get("zip");
    if (!(zipFile instanceof File)) return NextResponse.json({ error: "No ZIP file uploaded" }, { status: 400 });
    const buffer = Buffer.from(await zipFile.arrayBuffer());
    const result = await validateThemeZip(buffer);
    if (!result.ok || !result.files) {
      return NextResponse.json({ error: "Theme ZIP failed validation", errors: result.errors }, { status: 400 });
    }
    const id = await createTheme(name, result.files as ThemeFiles, gate.actor);
    return NextResponse.json({ id, name }, { status: 201 });
  }

  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const name = String(body.name ?? "").trim();
  if (!name) return NextResponse.json({ error: "Theme name is required" }, { status: 400 });
  const files = (body.files ?? {}) as ThemeFiles;
  if (typeof files !== "object" || Array.isArray(files)) {
    return NextResponse.json({ error: "files must be an object of path → contents" }, { status: 400 });
  }
  const id = await createTheme(name, files, gate.actor);
  return NextResponse.json({ id, name }, { status: 201 });
}
