/**
 * Pure import guards (Phase 5, spec §6.2) — no Next.js / Auth.js imports,
 * so the route handlers, server actions and the unit tests all share the
 * same rules. Session shape is the minimal `{ role }` the callers already
 * have after `auth()`.
 */
import { hasPermission, type Permission, type Role } from "@ecommerce/core/rbac";
import { BATCH_MAX_BYTES } from "@ecommerce/core/batch";

/** Mirrors IMAGE_BATCH_MAX_FILES in packages/db/src/batch.ts (the service
 *  is the source of truth; this guard only pre-checks the batch size). */
export const IMAGE_BATCH_MAX_FILES = 50;

export type GuardResult =
  | { ok: true; role: Role }
  | { ok: false; status: 401 | 403; error: string };

/** 401 when there is no signed-in staff user, 403 when the role lacks the permission. */
export function checkImportSession(
  session: { user?: { role?: string } | null } | null,
  permission: Permission,
): GuardResult {
  const role = session?.user?.role as Role | undefined;
  if (!session?.user || !role) {
    return { ok: false, status: 401, error: "Sign in required." };
  }
  if (!hasPermission(role, permission)) {
    return { ok: false, status: 403, error: "You do not have permission to do that." };
  }
  return { ok: true, role };
}

/** File-level upload validation (extension + 5 MB limit), plain language. */
export function validateImportFile(fileName: string, sizeBytes: number): string[] {
  const errors: string[] = [];
  if (!fileName) {
    errors.push("Choose a file to upload.");
    return errors;
  }
  const lower = fileName.toLowerCase();
  if (!lower.endsWith(".csv") && !lower.endsWith(".xlsx")) {
    errors.push("Only CSV (.csv) and Excel (.xlsx) files are accepted.");
  }
  if (sizeBytes === 0) errors.push("The file is empty.");
  if (sizeBytes > BATCH_MAX_BYTES) {
    errors.push(
      `The file is ${(sizeBytes / 1024 / 1024).toFixed(1)} MB — the limit is 5 MB. ` +
        "Split it into smaller files (at most 5,000 rows each) and upload them one at a time.",
    );
  }
  return errors;
}

/** Batch image upload validation: at least one file, at most 50. Per-file
 *  type/size checks happen in the service (rejected files are recorded
 *  and the rest continue) — this only guards the batch as a whole. */
export function validateImageBatchFiles(count: number): string[] {
  if (count === 0) return ["Choose at least one image to upload."];
  if (count > IMAGE_BATCH_MAX_FILES) {
    return [`At most ${IMAGE_BATCH_MAX_FILES} images per batch. Split the upload into smaller batches.`];
  }
  return [];
}
