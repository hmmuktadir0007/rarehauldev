import { describe, expect, it } from "vitest";
import { createAuditEntry, InMemoryAuditLog } from "../src/audit.js";
import { dhakaLocalToUtc, dhakaTimestamp, formatDhaka } from "../src/time.js";

describe("audit log (spec §4.3)", () => {
  it("records user, timestamp, action, entity, before/after", () => {
    const e = createAuditEntry({
      userId: "u1", userEmail: "admin@store.local", action: "price.change",
      entity: "Variant", entityId: "v1", before: { pricePaisa: 100000 }, after: { pricePaisa: 125000 },
    });
    expect(e.userId).toBe("u1");
    expect(e.action).toBe("price.change");
    expect(e.before).toEqual({ pricePaisa: 100000 });
    expect(e.after).toEqual({ pricePaisa: 125000 });
    expect(e.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/); // UTC ISO
    expect(e.id).toBeTruthy();
  });
  it("search filters by action/entity/user", () => {
    const log = new InMemoryAuditLog();
    log.record(createAuditEntry({ userId: "u1", userEmail: "a@x", action: "price.change", entity: "Variant", entityId: "v1" }));
    log.record(createAuditEntry({ userId: "u2", userEmail: "b@x", action: "stock.adjust", entity: "Inventory", entityId: "i1" }));
    expect(log.search({ action: "price.change" })).toHaveLength(1);
    expect(log.search({ userId: "u2" })).toHaveLength(1);
    expect(log.search({ entity: "Variant" })).toHaveLength(1);
    expect(log.all()).toHaveLength(2);
  });
});

describe("time (spec §15 — UTC stored, Dhaka displayed)", () => {
  it("formats a UTC instant in Asia/Dhaka (+06:00)", () => {
    // 2026-12-06T05:44:00Z == 11:44 Dhaka
    expect(formatDhaka("2026-12-06T05:44:00Z")).toContain("11:44");
    expect(formatDhaka("2026-12-06T05:44:00Z")).toContain("06 Dec 2026");
  });
  it("dhakaTimestamp labels the zone", () => {
    expect(dhakaTimestamp("2026-12-06T05:44:00Z")).toBe("2026-12-06 11:44:00 Dhaka");
  });
  it("dhakaLocalToUtc converts a Dhaka local time back to UTC", () => {
    expect(dhakaLocalToUtc("2026-12-06T11:44").toISOString()).toBe("2026-12-06T05:44:00.000Z");
  });
});
