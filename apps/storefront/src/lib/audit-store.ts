/**
 * Audit log store for the Phase 1 preview (spec §4.3).
 * In-memory, seeded empty; Phase 2 persists to the AuditLog table.
 * The entries themselves are built with @ecommerce/core's createAuditEntry
 * so the shape is identical when the DB lands.
 */
import { InMemoryAuditLog } from "@ecommerce/core/audit";

export const auditLog = new InMemoryAuditLog();
