/**
 * Phase 5 import-guard tests (spec §6.2): the same pure rules the API
 * routes and server actions enforce — 401 without a session, 403 for a
 * role without the permission, file type/size limits, image-batch limits.
 */
import { describe, expect, it } from "vitest";
import {
  checkImportSession,
  validateImageBatchFiles,
  validateImportFile,
} from "../import-guards";

describe("checkImportSession", () => {
  it("returns 401 with no session", () => {
    expect(checkImportSession(null, "imports.run")).toEqual({
      ok: false,
      status: 401,
      error: "Sign in required.",
    });
  });

  it("returns 401 when the user has no role", () => {
    expect(checkImportSession({ user: {} }, "imports.review")).toEqual({
      ok: false,
      status: 401,
      error: "Sign in required.",
    });
  });

  it("returns 403 when the role lacks the permission", () => {
    // Support can view orders/customers but cannot run imports.
    expect(checkImportSession({ user: { role: "Support" } }, "imports.run")).toEqual({
      ok: false,
      status: 403,
      error: "You do not have permission to do that.",
    });
    // Read-only staff cannot even review imports.
    expect(checkImportSession({ user: { role: "Read-only" } }, "imports.review")).toEqual({
      ok: false,
      status: 403,
      error: "You do not have permission to do that.",
    });
  });

  it("allows Owner, Admin and Catalogue Manager to run and review imports", () => {
    for (const role of ["Owner", "Admin", "Catalogue Manager"]) {
      expect(checkImportSession({ user: { role } }, "imports.run")).toEqual({ ok: true, role });
      expect(checkImportSession({ user: { role } }, "imports.review")).toEqual({ ok: true, role });
    }
  });
});

describe("validateImportFile", () => {
  it("rejects non-CSV/XLSX files", () => {
    const errors = validateImportFile("products.pdf", 1024);
    expect(errors).toContain("Only CSV (.csv) and Excel (.xlsx) files are accepted.");
  });

  it("rejects empty files", () => {
    expect(validateImportFile("products.csv", 0)).toContain("The file is empty.");
  });

  it("rejects files over 5 MB with a split message", () => {
    const errors = validateImportFile("products.csv", 6 * 1024 * 1024);
    expect(errors.join(" ")).toMatch(/limit is 5 MB/);
    expect(errors.join(" ")).toMatch(/Split it into smaller files/);
  });

  it("accepts a CSV or XLSX file within the limit", () => {
    expect(validateImportFile("products.csv", 1024)).toEqual([]);
    expect(validateImportFile("PRODUCTS.XLSX", 5 * 1024 * 1024)).toEqual([]);
  });
});

describe("validateImageBatchFiles", () => {
  it("requires at least one file and at most 50", () => {
    expect(validateImageBatchFiles(0)).toEqual(["Choose at least one image to upload."]);
    expect(validateImageBatchFiles(51).join(" ")).toMatch(/At most 50 images per batch/);
    expect(validateImageBatchFiles(50)).toEqual([]);
  });
});
