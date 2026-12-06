/**
 * Storefront account integration tests — Phase 3.
 * Run against a REAL Postgres 16 (the local `ecommerce_test` database):
 *   TEST_DATABASE_URL=postgresql://ecommerce:ecommerce_dev@localhost:5432/ecommerce_test \
 *   npm test --workspace=@ecommerce/db
 * The suite is skipped with a clear message when TEST_DATABASE_URL is unset.
 * Covers the customers service (apps/storefront/src/lib/customers.ts) plus
 * direct Prisma checks for the new newsletter / stock-notify tables.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import {
  CustomerValidationError,
  addAddress,
  changeCustomerPassword,
  deleteAddress,
  findCustomerByEmail,
  getCustomerOrder,
  getCustomerOrders,
  listAddresses,
  registerCustomer,
  setDefaultAddress,
  updateAddress,
  updateCustomerDetails,
  verifyCustomerPassword,
} from "../../../apps/storefront/src/lib/customers";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(TEST_DIR, "..", "..", ".."); // packages/db/tests -> repo root
const SCHEMA_PATH = join(REPO_ROOT, "packages/db/prisma/schema.prisma");
const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const hasDb = Boolean(TEST_URL);
const describeDb = hasDb ? describe : describe.skip;

let prisma: PrismaClient;

let counter = 0;
function testEmail(): string {
  counter++;
  return `customer-${counter}-${Date.now()}@example.com`;
}

async function cleanDb() {
  const tables = [
    "audit_logs",
    "order_lines",
    "orders",
    "inventory_levels",
    "variants",
    "images",
    "products",
    "collections",
    "size_charts",
    "categories",
    "customers",
    "price_lists",
    "locations",
    "users",
    "newsletter_subscribers",
    "stock_notify_requests",
  ];
  for (const t of tables) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${t}" CASCADE`);
  }
}

describeDb("storefront accounts (live Postgres 16)", () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL !== TEST_URL) {
      throw new Error(
        "DATABASE_URL must equal TEST_DATABASE_URL when running these tests (run via `npm test` in packages/db)."
      );
    }
    execSync(`npx prisma migrate deploy --schema ${SCHEMA_PATH}`, {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: TEST_URL },
      stdio: "pipe",
    });
    prisma = new PrismaClient({ datasources: { db: { url: TEST_URL } } });
    await cleanDb();
  }, 120_000);

  afterAll(async () => {
    await cleanDb().catch(() => undefined);
    await prisma?.$disconnect();
  });

  it("rejects bad email, short password and duplicate email on register", async () => {
    await expect(registerCustomer({ email: "not-an-email", password: "password123" })).rejects.toMatchObject({
      code: "invalid_email",
    });
    await expect(registerCustomer({ email: testEmail(), password: "short" })).rejects.toMatchObject({
      code: "password_too_short",
    });
    const email = testEmail();
    await registerCustomer({ email, password: "password123", firstName: "Test" });
    await expect(registerCustomer({ email: email.toUpperCase(), password: "password123" })).rejects.toMatchObject({
      code: "email_in_use",
    });
  });

  it("registers with an 8-char password and verifies it (ok / wrong / guest)", async () => {
    const email = testEmail();
    const customer = await registerCustomer({
      email,
      password: "12345678", // exactly the 8-char customer minimum (admin min is 10)
      firstName: "Asha",
      lastName: "Rahman",
      phone: "01712345678",
    });
    expect(customer.email).toBe(email);
    expect(customer.phone).toBe("+8801712345678"); // normalised
    expect(customer.passwordHash).not.toBe("12345678");
    expect(await verifyCustomerPassword(customer, "12345678")).toBe(true);
    expect(await verifyCustomerPassword(customer, "wrong-pass")).toBe(false);
    // Case-insensitive lookup.
    const found = await findCustomerByEmail(email.toUpperCase());
    expect(found?.id).toBe(customer.id);
    // A guest-checkout customer (no password) can never verify.
    const guest = await prisma.customer.create({ data: { email: testEmail() } });
    expect(guest.passwordHash).toBeNull();
    expect(await verifyCustomerPassword(guest, "anything")).toBe(false);
  });

  it("updates details with phone normalisation; rejects a bad phone", async () => {
    const customer = await registerCustomer({ email: testEmail(), password: "password123" });
    const updated = await updateCustomerDetails(customer.id, {
      firstName: "Rafi",
      phone: "+880 1912-345678",
    });
    expect(updated.firstName).toBe("Rafi");
    expect(updated.phone).toBe("+8801912345678");
    await expect(
      updateCustomerDetails(customer.id, { phone: "12345" })
    ).rejects.toMatchObject({ code: "invalid_phone" });
  });

  it("changes password only with the right current password and a new one", async () => {
    const customer = await registerCustomer({ email: testEmail(), password: "oldpassword1" });
    await expect(
      changeCustomerPassword(customer.id, "not-the-password", "newpassword1")
    ).rejects.toMatchObject({ code: "wrong_password" });
    await expect(
      changeCustomerPassword(customer.id, "oldpassword1", "short")
    ).rejects.toMatchObject({ code: "password_too_short" });
    await expect(
      changeCustomerPassword(customer.id, "oldpassword1", "oldpassword1")
    ).rejects.toMatchObject({ code: "password_same_as_current" });
    const changed = await changeCustomerPassword(customer.id, "oldpassword1", "newpassword1");
    expect(await verifyCustomerPassword(changed, "newpassword1")).toBe(true);
    expect(await verifyCustomerPassword(changed, "oldpassword1")).toBe(false);
  });

  it("manages addresses: first is default, set-default, update, delete promotes", async () => {
    const customer = await registerCustomer({ email: testEmail(), password: "password123" });
    const home = {
      label: "Home",
      fullName: "Asha Rahman",
      phone: "01712345678",
      addressLine: "12 Road 5",
      area: "Dhanmondi",
      district: "Dhaka",
      division: "Dhaka",
    };
    let addresses = await addAddress(customer.id, home);
    expect(addresses).toHaveLength(1);
    expect(addresses[0].isDefault).toBe(true);
    expect(addresses[0].phone).toBe("+8801712345678");
    const office = { ...home, label: "Office", addressLine: "99 Gulshan Ave", area: "Gulshan" };
    addresses = await addAddress(customer.id, office);
    expect(addresses).toHaveLength(2);
    expect(addresses.find((a) => a.label === "Office")!.isDefault).toBe(false);
    // Missing required field is rejected.
    await expect(
      addAddress(customer.id, { ...home, label: "Bad", district: "" })
    ).rejects.toMatchObject({ code: "invalid_address" });

    const officeId = addresses.find((a) => a.label === "Office")!.id;
    addresses = await setDefaultAddress(customer.id, officeId);
    expect(addresses.find((a) => a.id === officeId)!.isDefault).toBe(true);
    expect(addresses.find((a) => a.label === "Home")!.isDefault).toBe(false);

    const homeId = addresses.find((a) => a.label === "Home")!.id;
    addresses = await updateAddress(customer.id, homeId, { area: "Banani" });
    expect(addresses.find((a) => a.id === homeId)!.area).toBe("Banani");
    expect(addresses.find((a) => a.id === homeId)!.isDefault).toBe(false);

    // Deleting the default promotes the first remaining address.
    addresses = await deleteAddress(customer.id, officeId);
    expect(addresses).toHaveLength(1);
    expect(addresses[0].label).toBe("Home");
    expect(addresses[0].isDefault).toBe(true);
    expect(listAddresses({ ...customer, addresses: addresses as unknown as never })).toHaveLength(1);

    addresses = await deleteAddress(customer.id, homeId);
    expect(addresses).toHaveLength(0);
  });

  it("upserts newsletter subscribers (dedupe by email, locale updated)", async () => {
    const email = testEmail();
    await prisma.newsletterSubscriber.upsert({
      where: { email },
      update: { locale: "en" },
      create: { email, locale: "en" },
    });
    await prisma.newsletterSubscriber.upsert({
      where: { email },
      update: { locale: "bn" },
      create: { email, locale: "bn" },
    });
    const rows = await prisma.newsletterSubscriber.findMany({ where: { email } });
    expect(rows).toHaveLength(1);
    expect(rows[0].locale).toBe("bn");
  });

  it("records stock-notify requests", async () => {
    const email = testEmail();
    const row = await prisma.stockNotifyRequest.create({
      data: { email, variantId: "variant-123", productHandle: "test-tee" },
    });
    expect(row.email).toBe(email);
    expect(row.variantId).toBe("variant-123");
    expect(row.productHandle).toBe("test-tee");
    expect(row.notifiedAt).toBeNull();
    expect(await prisma.stockNotifyRequest.count({ where: { variantId: "variant-123" } })).toBe(1);
  });

  it("lists a customer's orders newest-first and hides other customers' orders", async () => {
    const mine = await registerCustomer({ email: testEmail(), password: "password123" });
    const other = await registerCustomer({ email: testEmail(), password: "password123" });
    const product = await prisma.product.create({
      data: { handle: `acct-order-tee-${counter}`, title: "Order Tee", status: "active" },
    });
    const variant = await prisma.variant.create({
      data: {
        productId: product.id,
        sku: `ACCT-TEE-${counter}`,
        variantKey: "M",
        optionValues: { Size: "M" },
        pricePaisa: 125000,
        weightGrams: 180,
      },
    });
    const mkOrder = (n: string, when: Date) =>
      prisma.order.create({
        data: {
          orderNumber: n,
          customerId: mine.id,
          subtotalPaisa: 125000,
          totalPaisa: 125000,
          createdAt: when,
          lines: {
            create: {
              variantId: variant.id,
              productTitle: "Order Tee",
              sku: variant.sku,
              size: "M",
              quantity: 1,
              unitPricePaisa: 125000,
            },
          },
        },
      });
    const older = await mkOrder(`ORD-ACCT-OLD-${counter}`, new Date("2026-11-01T00:00:00Z"));
    const newer = await mkOrder(`ORD-ACCT-NEW-${counter}`, new Date("2026-12-01T00:00:00Z"));
    await prisma.order.create({
      data: { orderNumber: `ORD-ACCT-OTHER-${counter}`, customerId: other.id, subtotalPaisa: 50000, totalPaisa: 50000 },
    });

    const orders = await getCustomerOrders(mine.id);
    expect(orders.map((o) => o.id)).toEqual([newer.id, older.id]);
    expect(orders[0].lines).toHaveLength(1);
    expect(orders[0].lines[0].productTitle).toBe("Order Tee");

    expect(await getCustomerOrder(mine.id, newer.id)).not.toBeNull();
    expect(await getCustomerOrder(other.id, newer.id)).toBeNull(); // not theirs
    expect(await getCustomerOrder(mine.id, "00000000-0000-0000-0000-000000000000")).toBeNull();
  });
});
