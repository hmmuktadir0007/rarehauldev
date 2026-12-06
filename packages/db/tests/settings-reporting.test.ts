/**
 * Phase 8 settings + reporting + carried-fixes service tests (spec §13,
 * §10, §4.2). Run against a REAL Postgres 16 (the local `ecommerce_test`
 * database):
 *   npm test --workspace=@ecommerce/db
 * Covers: new settings sections (defaults, validation, audit), locations,
 * sales report + CSV + dashboard stats from real orders, customer groups,
 * store-credit ledger (issue/use/refund, over-use blocked), legal pages
 * (version history + restore), redirects, staff invite/custom roles/
 * effective permissions, customer data export/delete, generate-missing-SKUs.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { createProduct, type ProductSaveInput, type Actor } from "../src/catalogue";
import { createOrder, requestReturn, receiveReturn, type CheckoutInput } from "../src/orders";
import {
  getCurrencySettings,
  updateCurrencySettings,
  getCatalogueSettings,
  updateCatalogueSettings,
  getSizeChartSettings,
  updateSizeChartSettings,
  getSeoSettings,
  updateSeoSettings,
  getPrivacySettings,
  updatePrivacySettings,
  getStaffSettings,
  updateStaffSettings,
  getBackupsSettings,
  updateBackupsSettings,
  getDomainsSettings,
  updateDomainsSettings,
  getSecuritySettings,
  updateSecuritySettings,
  getStoreDetails,
  updateStoreDetails,
  listLocations,
  createLocation,
  updateLocation,
  setLocationActive,
  setSetting,
} from "../src/settings";
import { getSalesReport, salesReportCsv, getDashboardStats } from "../src/reporting";
import {
  listCustomerGroups,
  createCustomerGroup,
  updateCustomerGroup,
  setCustomerGroupActive,
  assignCustomerToGroup,
  listAdminCustomers,
  getAdminCustomerDetail,
} from "../src/customer-groups";
import {
  getStoreCreditBalance,
  listStoreCreditLedger,
  issueStoreCredit,
  useStoreCredit,
  refundStoreCredit,
} from "../src/store-credit";
import {
  getLegalPage,
  saveLegalPage,
  listLegalPageVersions,
  restoreLegalPageVersion,
  listRedirects,
  createRedirect,
  deleteRedirect,
  lookupRedirect,
} from "../src/legal";
import {
  listStaff,
  inviteStaff,
  setStaffActive,
  updateStaffRole,
  listCustomRoles,
  createCustomRole,
  updateCustomRole,
  deleteCustomRole,
  getEffectivePermissions,
} from "../src/staff";
import { exportCustomerData, deleteCustomerData } from "../src/customer-data";
import { countMissingSkus, generateMissingSkus } from "../src/skucodes";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(TEST_DIR, "..", "..", "..");
const SCHEMA_PATH = join(REPO_ROOT, "packages/db/prisma/schema.prisma");
const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const hasDb = Boolean(TEST_URL);
const describeDb = hasDb ? describe : describe.skip;

let prisma: PrismaClient;
const ACTOR: Actor = { id: "user-test-admin", email: "test-admin@store.local", role: "Owner" };
let n = 0;
const uniq = () => ++n;
const FAKE_IMAGE = { url: "https://example.com/test.jpg", altText: "Test product", width: 800, height: 800, fileSize: 1000, sortOrder: 0 };

async function cleanDb() {
  const tables = [
    "audit_logs", "notification_logs", "order_lines", "order_status_history",
    "payment_transactions", "shipments", "return_requests", "invoices",
    "orders", "order_number_counters", "inventory_levels", "variants", "images",
    "products", "size_chart_versions", "size_charts", "categories", "collections",
    "customers", "price_lists", "locations", "users", "store_settings",
    "shipping_rates", "shipping_zones", "import_jobs", "sku_counters",
    "themes", "theme_versions", "theme_preview_tokens", "theme_render_logs",
    "notification_templates", "newsletter_subscribers", "stock_notify_requests",
    "discount_usages", "discounts", "source_import_items", "attribute_mappings",
    "source_credentials", "customer_groups", "store_credit_ledger",
    "legal_pages", "legal_page_versions", "redirects", "custom_roles",
  ];
  for (const t of tables) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${t}" CASCADE`);
  }
}

async function makeProduct(opts: { stock?: number; pricePaisa?: number } = {}) {
  const k = uniq();
  const input: ProductSaveInput = {
    title: `Settings Test Tee ${k}`,
    handle: `settings-test-tee-${k}`,
    status: "active",
    optionNames: ["Size", "Colour"],
    optionValues: {
      Size: [{ value: "S", swatchHex: null, order: 0 }],
      Colour: [{ value: "Black", swatchHex: null, order: 0 }],
    },
    variants: [
      { variantKey: "S|Black", optionValues: { Size: "S", Colour: "Black" }, sku: `SET-T${k}-S`, pricePaisa: opts.pricePaisa ?? 125000, weightGrams: 200, stock: opts.stock ?? 100 },
    ],
    images: [FAKE_IMAGE],
  };
  const product = await createProduct(input, ACTOR);
  const variant = await prisma.variant.findFirst({ where: { productId: product.id } });
  return { productId: product.id, variantId: variant!.id, sku: variant!.sku };
}

function checkoutFor(variantId: string, quantity: number, overrides: Partial<CheckoutInput> = {}): CheckoutInput {
  const k = uniq();
  return {
    lines: [{ variantId, quantity }],
    customer: { email: `buyer-${k}@example.com`, firstName: "Test", lastName: "Buyer", phone: "01712345678" },
    shippingAddress: {
      fullName: "Test Buyer",
      phone: "01712 345678",
      addressLine1: "House 1, Road 2, Dhanmondi",
      district: "Dhaka",
      division: "Dhaka",
      postalCode: "1205",
    },
    shippingMethod: "standard",
    paymentMethod: "cod",
    idempotencyKey: `idem-${k}-${randomUUID()}`,
    ...overrides,
  };
}

describeDb("Phase 8 settings + reporting services (live Postgres 16)", () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL !== TEST_URL) {
      throw new Error("DATABASE_URL must equal TEST_DATABASE_URL when running these tests (run via `npm test` in packages/db).");
    }
    execSync(`npx prisma migrate deploy --schema ${SCHEMA_PATH}`, {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: TEST_URL },
      stdio: "pipe",
    });
    prisma = new PrismaClient({ datasources: { db: { url: TEST_URL } } });
    await cleanDb();
    await prisma.user.create({ data: { id: ACTOR.id, email: ACTOR.email, role: "Owner", passwordHash: "x" } });
  });

  afterAll(async () => {
    await cleanDb().catch(() => undefined);
    await prisma?.$disconnect();
  });

  it("new settings sections return defaults, validate, merge and audit", async () => {
    const currency = await getCurrencySettings();
    expect(currency.baseCurrency).toBe("BDT");
    expect(currency.decimalPlaces).toBe(2);
    const updated = await updateCurrencySettings({ decimalPlaces: 0 }, ACTOR);
    expect(updated.decimalPlaces).toBe(0);
    expect(updated.baseCurrency).toBe("BDT"); // merge keeps the rest
    await expect(updateCurrencySettings({ baseCurrency: "USDX" } as never, ACTOR)).rejects.toThrow();
    const audit = await prisma.auditLog.findFirst({ where: { action: "settings.update", entityId: "currency" } });
    expect(audit).not.toBeNull();

    const catalogue = await getCatalogueSettings();
    expect(catalogue.defaultVariantLimit).toBe(250);
    expect(catalogue.importOnExisting).toBe("update");
    await expect(updateCatalogueSettings({ defaultVariantLimit: 1001 }, ACTOR)).rejects.toThrow();
    const cat2 = await updateCatalogueSettings({ defaultVariantLimit: 500 }, ACTOR);
    expect(cat2.defaultVariantLimit).toBe(500);

    const size = await getSizeChartSettings();
    expect(size.defaultUnit).toBe("cm");
    await updateSizeChartSettings({ defaultUnit: "in" }, ACTOR);
    expect((await getSizeChartSettings()).defaultUnit).toBe("in");

    const seo = await getSeoSettings();
    expect(seo.defaultMetaTitle).toBe("Rarehaul");
    await updateSeoSettings({ analyticsId: "G-TEST123" }, ACTOR);
    expect((await getSeoSettings()).analyticsId).toBe("G-TEST123");

    const privacy = await getPrivacySettings();
    expect(privacy.cookieCategories).toContain("necessary");
    await updatePrivacySettings({ dataRetentionDays: 90 }, ACTOR);
    expect((await getPrivacySettings()).dataRetentionDays).toBe(90);

    const staff = await getStaffSettings();
    expect(staff.enforce2faOwnerAdmin).toBe(false);
    await updateStaffSettings({ enforce2faOwnerAdmin: true }, ACTOR);
    expect((await getStaffSettings()).enforce2faOwnerAdmin).toBe(true);
    await updateStaffSettings({ enforce2faOwnerAdmin: false }, ACTOR);

    const backups = await getBackupsSettings();
    expect(backups.schedule).toContain("03:00");
    const domains = await getDomainsSettings();
    expect(domains.primaryDomain).toBe("rarehaul.store");
    await updateDomainsSettings({ primaryDomain: "shop.example.com" }, ACTOR);
    expect((await getDomainsSettings()).primaryDomain).toBe("shop.example.com");

    // Security (§14): CAPTCHA has no provider — the only accepted value is
    // "none", and the rate-limit defaults match the spec (5 / 15 min).
    const security = await getSecuritySettings();
    expect(security.captchaProvider).toBe("none");
    expect(security.loginMaxFailures).toBe(5);
    expect(security.loginLockoutMinutes).toBe(15);
    expect(security.autoRollbackEnabled).toBe(true);
    expect(security.autoRollbackThresholdPct).toBe(2);
    await expect(setSetting("security", { captchaProvider: "recaptcha" }, ACTOR)).rejects.toThrow(/Invalid value/);
    await expect(updateSecuritySettings({ loginMaxFailures: 0 }, ACTOR)).rejects.toThrow();
    await updateSecuritySettings({ autoRollbackThresholdPct: 5 }, ACTOR);
    expect((await getSecuritySettings()).autoRollbackThresholdPct).toBe(5);
    await updateSecuritySettings({ autoRollbackThresholdPct: 2 }, ACTOR);

    const details = await getStoreDetails();
    expect(details.businessName).toBe("Rarehaul");
    const d2 = await updateStoreDetails({ businessName: "Rarehaul Test", timezone: "Asia/Dhaka", defaultLanguage: "bn" }, ACTOR);
    expect(d2.businessName).toBe("Rarehaul Test");
    expect(d2.defaultLanguage).toBe("bn");
    await expect(setSetting("no_such_key", {}, ACTOR)).rejects.toThrow(/Unknown setting key/);
  });

  it("locations: create, duplicate guard, rename, default cannot be deactivated", async () => {
    const before = await listLocations();
    expect(before.some((l) => l.name === "Main Warehouse" && l.isDefault)).toBe(true);
    const loc = await createLocation({ name: "Chattogram Hub", address: "Chattogram" }, ACTOR);
    expect(loc.isActive).toBe(true);
    await expect(createLocation({ name: "chattogram hub" }, ACTOR)).rejects.toThrow(/already exists/);
    const renamed = await updateLocation(loc.id, { name: "CTG Hub", address: "Chattogram" }, ACTOR);
    expect(renamed.name).toBe("CTG Hub");
    const deactivated = await setLocationActive(loc.id, false, ACTOR);
    expect(deactivated.isActive).toBe(false);
    const main = before.find((l) => l.isDefault)!;
    await expect(setLocationActive(main.id, false, ACTOR)).rejects.toThrow(/default location/);
  });

  it("sales report matches the DB and the CSV export carries the same numbers", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 100000, stock: 50 });
    await createOrder(checkoutFor(variantId, 2)); // ৳2,000 goods + ৳70 standard shipping (free above ৳2,000 → ৳0)
    await createOrder(checkoutFor(variantId, 1)); // ৳1,000 + ৳70 shipping
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
    const report = await getSalesReport({ from: today, to: today });
    expect(report.orders).toBe(2);
    // Order 1: 200000 + 0 shipping (free above 200000 subtotal). Order 2: 100000 + 7000.
    expect(report.revenuePaisa).toBe(200000 + 100000 + 7000);
    expect(report.averageOrderValuePaisa).toBe(Math.round(report.revenuePaisa / 2));
    expect(report.topProducts[0].quantity).toBe(3);
    expect(report.byChannel[0].channel).toBe("web");
    expect(report.byPaymentMethod[0].paymentMethod).toBe("cod");
    expect(report.daily.length).toBe(1);
    const csv = salesReportCsv(report);
    expect(csv).toContain(`revenue_paisa,${report.revenuePaisa}`);
    expect(csv).toContain("orders,2");
    await expect(getSalesReport({ from: "2026-13-01", to: "2026-12-01" })).rejects.toThrow();
    await expect(getSalesReport({ from: today, to: "2020-01-01" })).rejects.toThrow(/before the end/);
  });

  it("dashboard stats come from the DB", async () => {
    const stats = await getDashboardStats();
    expect(stats.orders).toBeGreaterThanOrEqual(2);
    expect(stats.revenuePaisa).toBeGreaterThan(0);
    expect(stats.activeProducts).toBeGreaterThanOrEqual(1);
    expect(stats.recentOrders.length).toBeGreaterThan(0);
    expect(stats.recentOrders[0].orderNumber).toMatch(/^ORD-/);
  });

  it("customer groups: create/rename/deactivate/assign, and the admin customer list shows them", async () => {
    const group = await createCustomerGroup({ name: "VIP", description: "High spenders" }, ACTOR);
    await expect(createCustomerGroup({ name: "vip" }, ACTOR)).rejects.toThrow(/already exists/);
    const renamed = await updateCustomerGroup(group.id, { name: "VIP Plus", description: "High spenders" }, ACTOR);
    expect(renamed.name).toBe("VIP Plus");
    const { variantId } = await makeProduct({ pricePaisa: 50000, stock: 10 });
    const order = await createOrder(checkoutFor(variantId, 1));
    const customerId = order.customerId!;
    await assignCustomerToGroup(customerId, group.id, ACTOR);
    const detail = await getAdminCustomerDetail(customerId);
    expect(detail?.groupName).toBe("VIP Plus");
    const list = await listAdminCustomers({ groupId: group.id });
    expect(list.items.some((c) => c.id === customerId)).toBe(true);
    expect(list.items.find((c) => c.id === customerId)?.totalSpentPaisa).toBeGreaterThan(0);
    const deactivated = await setCustomerGroupActive(group.id, false, ACTOR);
    expect(deactivated.isActive).toBe(false);
    await expect(assignCustomerToGroup(customerId, group.id, ACTOR)).rejects.toThrow(/deactivated/);
    await assignCustomerToGroup(customerId, null, ACTOR);
    expect((await getAdminCustomerDetail(customerId))?.groupId).toBeNull();
    expect((await listCustomerGroups()).some((g) => g.name === "VIP Plus")).toBe(true);
  });

  it("store-credit ledger: issue/use/refund move the balance, over-use is blocked", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 50000, stock: 10 });
    const order = await createOrder(checkoutFor(variantId, 1));
    const customerId = order.customerId!;
    expect(await getStoreCreditBalance(customerId)).toBe(0);
    await issueStoreCredit(customerId, 50000, { note: "Test issue", actor: ACTOR });
    expect(await getStoreCreditBalance(customerId)).toBe(50000);
    await useStoreCredit(customerId, 20000, { orderId: order.id, note: "Test use", actor: ACTOR });
    expect(await getStoreCreditBalance(customerId)).toBe(30000);
    await expect(useStoreCredit(customerId, 30001, { orderId: order.id })).rejects.toThrow(/only ৳300/);
    expect(await getStoreCreditBalance(customerId)).toBe(30000); // failed use changes nothing
    await refundStoreCredit(customerId, 10000, { orderId: order.id, note: "Test refund", actor: ACTOR });
    expect(await getStoreCreditBalance(customerId)).toBe(40000);
    const ledger = await listStoreCreditLedger(customerId);
    expect(ledger.map((l) => l.kind)).toEqual(["refund", "use", "issue"]);
    expect(ledger[0].balanceAfterPaisa).toBe(40000);
    expect(ledger[0].orderNumber).toBe(order.orderNumber);
    await expect(issueStoreCredit(customerId, 0)).rejects.toThrow();
  });

  it("a return with store credit writes to the ledger (not just a note)", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 80000, stock: 10 });
    const order = await createOrder(checkoutFor(variantId, 1));
    const customerId = order.customerId!;
    const orderView = await prisma.order.findUnique({ where: { id: order.id }, include: { lines: true } });
    // Returns need a delivered order (spec §10); mark it delivered for the test.
    await prisma.order.update({ where: { id: order.id }, data: { status: "delivered" } });
    const ret = await requestReturn(order.id, {
      lines: [{ orderLineId: orderView!.lines[0].id, quantity: 1 }],
      reason: "Wrong size",
    }, ACTOR);
    await receiveReturn(ret.id, ACTOR, { restock: true, storeCreditPaisa: 80000 });
    expect(await getStoreCreditBalance(customerId)).toBe(80000);
    const ledger = await listStoreCreditLedger(customerId);
    expect(ledger[0].kind).toBe("issue");
    expect(ledger[0].returnId).toBe(ret.id);
  });

  it("legal pages version, restore, and redirects resolve", async () => {
    const page = await getLegalPage("privacy");
    expect(page.version).toBe(0);
    const v1 = await saveLegalPage("privacy", { title: "Privacy Policy", bodyHtml: "<p>Version one</p>" }, ACTOR);
    expect(v1.version).toBe(1);
    const v2 = await saveLegalPage("privacy", { title: "Privacy Policy", bodyHtml: "<p>Version two</p><script>alert(1)</script>" }, ACTOR);
    expect(v2.version).toBe(2);
    expect(v2.bodyHtml).not.toContain("<script>");
    const versions = await listLegalPageVersions("privacy");
    expect(versions.map((v) => v.version)).toEqual([1]);
    expect(versions[0].bodyHtml).toContain("Version one");
    const restored = await restoreLegalPageVersion("privacy", 1, ACTOR);
    expect(restored.version).toBe(3);
    expect(restored.bodyHtml).toContain("Version one");
    await expect(saveLegalPage("nope", { title: "x", bodyHtml: "" }, ACTOR)).rejects.toThrow(/Unknown legal page/);

    const redirect = await createRedirect({ fromPath: "/old-tee", toPath: "/products/classic-cotton-tee" }, ACTOR);
    await expect(createRedirect({ fromPath: "/old-tee", toPath: "/x" }, ACTOR)).rejects.toThrow(/already exists/);
    await expect(createRedirect({ fromPath: "no-slash", toPath: "/x" }, ACTOR)).rejects.toThrow();
    expect(await lookupRedirect("/old-tee")).toBe("/products/classic-cotton-tee");
    expect(await lookupRedirect("/nothing-here")).toBeNull();
    expect((await listRedirects()).some((r) => r.id === redirect.id)).toBe(true);
    await deleteRedirect(redirect.id, ACTOR);
    expect(await lookupRedirect("/old-tee")).toBeNull();
  });

  it("staff invite, custom roles and effective permissions", async () => {
    const role = await createCustomRole({ name: "Returns Clerk", permissions: ["orders.view", "orders.refund"] }, ACTOR);
    await expect(createCustomRole({ name: "Returns Clerk", permissions: [] }, ACTOR)).rejects.toThrow(/already exists/);
    await expect(createCustomRole({ name: "Bad", permissions: ["nope.permission"] }, ACTOR)).rejects.toThrow();
    const staff = await inviteStaff(
      { email: "clerk@example.com", name: "Clerk", role: "Support", customRoleId: role.id, tempPassword: "TempPass1234" },
      ACTOR,
    );
    expect(staff.role).toBe("Support");
    await expect(
      inviteStaff({ email: "clerk@example.com", role: "Support", tempPassword: "TempPass1234" }, ACTOR),
    ).rejects.toThrow(/already exists/);
    await expect(
      inviteStaff({ email: "short@example.com", role: "Support", tempPassword: "short" }, ACTOR),
    ).rejects.toThrow();
    const perms = await getEffectivePermissions(staff.id);
    expect(perms).toContain("orders.view");
    expect(perms).toContain("orders.refund"); // from the custom role, not from Support
    expect(perms).not.toContain("products.delete");
    // Deactivating the last active Owner is blocked; deactivating the clerk is fine.
    await expect(setStaffActive(ACTOR.id, false, ACTOR)).rejects.toThrow(/own account/);
    const off = await setStaffActive(staff.id, false, ACTOR);
    expect(off.isActive).toBe(false);
    await setStaffActive(staff.id, true, ACTOR);
    const renamed = await updateCustomRole(role.id, { name: "Returns Clerk", permissions: ["orders.view"] }, ACTOR);
    expect(renamed.permissions).toEqual(["orders.view"]);
    await expect(deleteCustomRole(role.id, ACTOR)).rejects.toThrow(/assigned to/);
    await updateStaffRole(staff.id, { customRoleId: null }, ACTOR);
    await deleteCustomRole(role.id, ACTOR);
    expect((await listCustomRoles()).some((r) => r.id === role.id)).toBe(false);
    expect((await listStaff()).some((s) => s.email === "clerk@example.com")).toBe(true);
  });

  it("customer data export contains the order, and deletion anonymises", async () => {
    const { variantId } = await makeProduct({ pricePaisa: 60000, stock: 10 });
    const order = await createOrder(checkoutFor(variantId, 1));
    const customerId = order.customerId!;
    const exported = await exportCustomerData(customerId);
    const customer = exported.customer as { email: string };
    expect(customer.email).toContain("@example.com");
    expect((exported.orders as unknown[]).length).toBe(1);
    const { anonymisedEmail } = await deleteCustomerData(customerId, ACTOR);
    expect(anonymisedEmail).toContain("@deleted.invalid");
    const detail = await getAdminCustomerDetail(customerId);
    expect(detail?.email).toBe(anonymisedEmail);
    expect(detail?.storeCreditBalancePaisa).toBe(0);
    // The order is kept (financial record) but unlinked.
    const kept = await prisma.order.findUnique({ where: { id: order.id } });
    expect(kept).not.toBeNull();
    expect(kept?.customerId).toBeNull();
    await expect(deleteCustomerData(customerId, ACTOR)).rejects.toThrow(/already deleted/);
  });

  it("generate-missing-SKUs fills blank SKUs and reports the count", async () => {
    const { productId } = await makeProduct({ pricePaisa: 40000, stock: 5 });
    // Blank SKUs only arise from legacy/imported rows; simulate one directly.
    const variant = await prisma.variant.findFirst({ where: { productId } });
    await prisma.variant.update({ where: { id: variant!.id }, data: { sku: "" } });
    expect(await countMissingSkus([productId])).toBe(1);
    const result = await generateMissingSkus(ACTOR, [productId]);
    expect(result.generated).toBe(1);
    expect(result.items[0].sku).toMatch(/^RH-/);
    expect(await countMissingSkus([productId])).toBe(0);
    const again = await generateMissingSkus(ACTOR, [productId]);
    expect(again.generated).toBe(0);
    const audit = await prisma.auditLog.findFirst({ where: { action: "product.generate_skus", entityId: productId } });
    expect(audit).not.toBeNull();
  });
});
