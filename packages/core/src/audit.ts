/**
 * Audit log — spec §4.3. Every create/update/delete/publish/import/price
 * change/stock adjustment/refund/theme publish/settings change is logged
 * with user, timestamp, action, entity, before and after values.
 * Logs are searchable and cannot be edited or deleted from the UI.
 * Times are stored in UTC; displayed in Asia/Dhaka (see time.ts).
 */

export interface AuditEntry {
  id: string;
  userId: string;
  userEmail: string;
  action: string;
  entity: string;
  entityId: string;
  before: unknown;
  after: unknown;
  createdAt: string; // ISO UTC
}

export type AuditAction =
  | "product.create" | "product.update" | "product.delete" | "product.publish"
  | "price.change" | "stock.adjust" | "order.refund" | "order.status"
  | "import.run" | "import.commit" | "theme.publish" | "settings.change"
  | "user.invite" | "user.role_change";

export function createAuditEntry(input: {
  userId: string;
  userEmail: string;
  action: AuditAction | string;
  entity: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  id?: string;
  createdAt?: Date;
}): AuditEntry {
  return {
    id: input.id ?? crypto.randomUUID(),
    userId: input.userId,
    userEmail: input.userEmail,
    action: input.action,
    entity: input.entity,
    entityId: input.entityId,
    before: input.before ?? null,
    after: input.after ?? null,
    createdAt: (input.createdAt ?? new Date()).toISOString(),
  };
}

/** In-memory audit store used by the Phase 1 preview (DB-backed in Phase 2). */
export class InMemoryAuditLog {
  private entries: AuditEntry[] = [];

  record(entry: AuditEntry): AuditEntry {
    this.entries.push(entry);
    return entry;
  }

  search(query: { userId?: string; action?: string; entity?: string; entityId?: string }): AuditEntry[] {
    return this.entries.filter(
      (e) =>
        (!query.userId || e.userId === query.userId) &&
        (!query.action || e.action === query.action) &&
        (!query.entity || e.entity === query.entity) &&
        (!query.entityId || e.entityId === query.entityId)
    );
  }

  all(): AuditEntry[] {
    return [...this.entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
