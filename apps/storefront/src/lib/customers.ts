/**
 * Storefront customer accounts (Phase 3). Server-only service: imported by
 * server components, server actions and API routes — never from client
 * components.
 *
 * Passwords: Argon2id, minimum 8 characters for customer accounts (admin
 * accounts keep the 10-char rule in @ecommerce/core/password, whose
 * hashPassword() enforces it — so hashing here goes through argon2
 * directly). BD phone numbers are normalised with @ecommerce/core/phone.
 *
 * NOTE: this module deliberately does NOT `import "server-only"` — that
 * package throws when evaluated outside a React Server Component bundle,
 * and the packages/db integration tests import this service directly.
 */
import { prisma } from "@ecommerce/db/client";
import { verifyPassword } from "@ecommerce/core/password";
import { normalizeBDPhone } from "@ecommerce/core/phone";
import type { Customer, Order, OrderLine } from "@prisma/client";

export const MIN_CUSTOMER_PASSWORD_LENGTH = 8;

/** Typed error the UI maps to a locale string (code matches account.* keys where one exists). */
export class CustomerValidationError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "CustomerValidationError";
    this.code = code;
  }
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && email.trim().length <= 254;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Argon2id hash for customer passwords (min 8 chars — not the admin min 10). */
async function hashCustomerPassword(password: string): Promise<string> {
  const argon2 = (await import("argon2")).default;
  return argon2.hash(password, { type: argon2.argon2id });
}

export interface RegisterCustomerInput {
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
}

export async function registerCustomer(input: RegisterCustomerInput): Promise<Customer> {
  const email = normalizeEmail(input.email);
  if (!isValidEmail(email)) {
    throw new CustomerValidationError("invalid_email", "Please enter a valid email address.");
  }
  if (!input.password || input.password.length < MIN_CUSTOMER_PASSWORD_LENGTH) {
    throw new CustomerValidationError(
      "password_too_short",
      `Password must be at least ${MIN_CUSTOMER_PASSWORD_LENGTH} characters.`
    );
  }
  let phone: string | null = null;
  if (input.phone && input.phone.trim() !== "") {
    try {
      phone = normalizeBDPhone(input.phone);
    } catch {
      throw new CustomerValidationError("invalid_phone", "Please enter a valid Bangladesh phone number.");
    }
  }
  const existing = await prisma.customer.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true },
  });
  if (existing) {
    throw new CustomerValidationError("email_in_use", "An account with this email already exists.");
  }
  const passwordHash = await hashCustomerPassword(input.password);
  return prisma.customer.create({
    data: {
      email,
      passwordHash,
      firstName: input.firstName?.trim() || null,
      lastName: input.lastName?.trim() || null,
      phone,
    },
  });
}

export async function findCustomerByEmail(email: string): Promise<Customer | null> {
  const lower = normalizeEmail(email);
  if (!lower) return null;
  return prisma.customer.findFirst({
    where: { email: { equals: lower, mode: "insensitive" } },
  });
}

export async function getCustomerById(id: string): Promise<Customer | null> {
  return prisma.customer.findUnique({ where: { id } });
}

/** False when the customer has no password (guest checkout) or it does not match. */
export async function verifyCustomerPassword(customer: Customer, password: string): Promise<boolean> {
  if (!customer.passwordHash) return false;
  return verifyPassword(customer.passwordHash, password);
}

export async function updateCustomerDetails(
  id: string,
  input: { firstName?: string; lastName?: string; phone?: string | null }
): Promise<Customer> {
  let phone: string | null | undefined;
  if (input.phone !== undefined) {
    if (input.phone === null || input.phone.trim() === "") {
      phone = null;
    } else {
      try {
        phone = normalizeBDPhone(input.phone);
      } catch {
        throw new CustomerValidationError("invalid_phone", "Please enter a valid Bangladesh phone number.");
      }
    }
  }
  return prisma.customer.update({
    where: { id },
    data: {
      firstName: input.firstName !== undefined ? input.firstName.trim() || null : undefined,
      lastName: input.lastName !== undefined ? input.lastName.trim() || null : undefined,
      phone,
    },
  });
}

export async function changeCustomerPassword(
  id: string,
  currentPassword: string,
  newPassword: string
): Promise<Customer> {
  const customer = await prisma.customer.findUnique({ where: { id } });
  if (!customer || !(await verifyCustomerPassword(customer, currentPassword))) {
    throw new CustomerValidationError("wrong_password", "Your current password is incorrect.");
  }
  if (newPassword.length < MIN_CUSTOMER_PASSWORD_LENGTH) {
    throw new CustomerValidationError(
      "password_too_short",
      `Password must be at least ${MIN_CUSTOMER_PASSWORD_LENGTH} characters.`
    );
  }
  if (newPassword === currentPassword) {
    throw new CustomerValidationError(
      "password_same_as_current",
      "The new password must be different from the current password."
    );
  }
  const passwordHash = await hashCustomerPassword(newPassword);
  return prisma.customer.update({ where: { id }, data: { passwordHash } });
}

// ---------------------------------------------------------------------------
// Addresses — stored as a JSON array on Customer.addresses.
// ---------------------------------------------------------------------------

export interface CustomerAddress {
  id: string;
  label: string;
  fullName: string;
  phone: string;
  addressLine: string;
  area: string;
  district: string;
  division: string;
  postcode?: string;
  isDefault: boolean;
}

export type AddressInput = Omit<CustomerAddress, "id" | "isDefault"> & {
  id?: string;
  isDefault?: boolean;
};

const ADDRESS_REQUIRED: Array<keyof Omit<CustomerAddress, "id" | "postcode" | "isDefault" | "area">> = [
  "label",
  "fullName",
  "phone",
  "addressLine",
  "district",
  "division",
];

/** Parse the raw Json column; tolerates rows written before Phase 3. */
export function parseAddresses(raw: unknown): CustomerAddress[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomerAddress[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const a = item as Partial<CustomerAddress>;
    if (typeof a.id !== "string" || typeof a.label !== "string") continue;
    out.push({
      id: a.id,
      label: a.label,
      fullName: typeof a.fullName === "string" ? a.fullName : "",
      phone: typeof a.phone === "string" ? a.phone : "",
      addressLine: typeof a.addressLine === "string" ? a.addressLine : "",
      area: typeof a.area === "string" ? a.area : "",
      district: typeof a.district === "string" ? a.district : "",
      division: typeof a.division === "string" ? a.division : "",
      postcode: typeof a.postcode === "string" && a.postcode !== "" ? a.postcode : undefined,
      isDefault: a.isDefault === true,
    });
  }
  return out;
}

export function listAddresses(customer: Customer): CustomerAddress[] {
  return parseAddresses(customer.addresses);
}

function validateAddressInput(input: AddressInput): CustomerAddress {
  const missing = ADDRESS_REQUIRED.filter((f) => !input[f] || String(input[f]).trim() === "");
  if (missing.length > 0) {
    throw new CustomerValidationError(
      "invalid_address",
      `Address is missing required fields: ${missing.join(", ")}.`
    );
  }
  let phone: string;
  try {
    phone = normalizeBDPhone(String(input.phone));
  } catch {
    throw new CustomerValidationError("invalid_phone", "Please enter a valid Bangladesh phone number.");
  }
  return {
    id: input.id ?? crypto.randomUUID(),
    label: String(input.label).trim(),
    fullName: String(input.fullName).trim(),
    phone,
    addressLine: String(input.addressLine).trim(),
    area: input.area ? String(input.area).trim() : "",
    district: String(input.district).trim(),
    division: String(input.division).trim(),
    postcode: input.postcode ? String(input.postcode).trim() : undefined,
    isDefault: input.isDefault === true,
  };
}

async function saveAddresses(customerId: string, addresses: CustomerAddress[]): Promise<CustomerAddress[]> {
  await prisma.customer.update({
    where: { id: customerId },
    data: { addresses: addresses as unknown as object },
  });
  return addresses;
}

export async function addAddress(customerId: string, input: AddressInput): Promise<CustomerAddress[]> {
  const address = validateAddressInput(input);
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) throw new CustomerValidationError("customer_not_found", "Customer not found.");
  const addresses = listAddresses(customer);
  // The first address becomes the default; a later one only when asked.
  if (addresses.length === 0 || !addresses.some((a) => a.isDefault)) address.isDefault = true;
  addresses.push(address);
  return saveAddresses(customerId, addresses);
}

export async function updateAddress(
  customerId: string,
  addressId: string,
  patch: Partial<AddressInput>
): Promise<CustomerAddress[]> {
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) throw new CustomerValidationError("customer_not_found", "Customer not found.");
  const addresses = listAddresses(customer);
  const idx = addresses.findIndex((a) => a.id === addressId);
  if (idx === -1) throw new CustomerValidationError("address_not_found", "Address not found.");
  const merged = validateAddressInput({ ...addresses[idx], ...patch, id: addressId });
  merged.isDefault = patch.isDefault === true ? true : addresses[idx].isDefault;
  addresses[idx] = merged;
  return saveAddresses(customerId, addresses);
}

export async function deleteAddress(customerId: string, addressId: string): Promise<CustomerAddress[]> {
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) throw new CustomerValidationError("customer_not_found", "Customer not found.");
  const addresses = listAddresses(customer);
  const deleted = addresses.find((a) => a.id === addressId);
  const remaining = addresses.filter((a) => a.id !== addressId);
  // Deleting the default promotes the first remaining address.
  if (deleted?.isDefault && remaining.length > 0 && !remaining.some((a) => a.isDefault)) {
    remaining[0].isDefault = true;
  }
  return saveAddresses(customerId, remaining);
}

export async function setDefaultAddress(customerId: string, addressId: string): Promise<CustomerAddress[]> {
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) throw new CustomerValidationError("customer_not_found", "Customer not found.");
  const addresses = listAddresses(customer);
  if (!addresses.some((a) => a.id === addressId)) {
    throw new CustomerValidationError("address_not_found", "Address not found.");
  }
  for (const a of addresses) a.isDefault = a.id === addressId;
  return saveAddresses(customerId, addresses);
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

export type CustomerOrder = Order & {
  lines: OrderLine[];
  shipments: Array<{ id: string; carrier: string; trackingNumber: string; status: string; shippedAt: Date | null; deliveredAt: Date | null }>;
  returns: Array<{ id: string; lines: unknown; reason: string; status: string; restocked: boolean; refundPaisa: number | null; storeCreditPaisa: number; createdAt: Date }>;
  transactions: Array<{ id: string; gateway: string; gatewayReference: string | null; status: string; amountPaisa: number; createdAt: Date }>;
};

const orderDetailInclude = {
  lines: true,
  shipments: { orderBy: { createdAt: "asc" as const } },
  returns: { orderBy: { createdAt: "desc" as const } },
  transactions: { orderBy: { createdAt: "asc" as const } },
} as const;

export async function getCustomerOrders(customerId: string): Promise<CustomerOrder[]> {
  return prisma.order.findMany({
    where: { customerId },
    include: orderDetailInclude,
    orderBy: { createdAt: "desc" },
  }) as Promise<CustomerOrder[]>;
}

/** Returns null unless the order exists AND belongs to this customer. */
export async function getCustomerOrder(customerId: string, orderId: string): Promise<CustomerOrder | null> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: orderDetailInclude,
  });
  if (!order || order.customerId !== customerId) return null;
  return order as CustomerOrder;
}

/**
 * Customer return request (spec §10). Same validation as the admin
 * path — delivered orders only, quantities within the ordered lines —
 * but written without a staff audit entry: the audit log records
 * staff actions (its userId is a staff User FK), so a customer
 * request is recorded on the ReturnRequest itself (createdById is
 * the customer id).
 */
export async function requestCustomerReturn(
  customerId: string,
  orderId: string,
  input: { lines: Array<{ orderLineId: string; quantity: number }>; reason: string }
): Promise<{ id: string }> {
  const reason = input.reason.trim();
  if (!reason) throw new CustomerValidationError("invalid_return", "A return reason is required.");
  if (!input.lines.length) throw new CustomerValidationError("invalid_return", "Select at least one item to return.");
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { lines: true } });
  if (!order || order.customerId !== customerId) {
    throw new CustomerValidationError("order_not_found", "Order not found.");
  }
  if (order.status !== "delivered") {
    throw new CustomerValidationError(
      "invalid_return",
      `Returns can only be requested for delivered orders (this order is ${order.status}).`
    );
  }
  for (const rl of input.lines) {
    const line = order.lines.find((l) => l.id === rl.orderLineId);
    if (!line) throw new CustomerValidationError("invalid_return", `Order line not found: ${rl.orderLineId}`);
    if (!Number.isInteger(rl.quantity) || rl.quantity < 1 || rl.quantity > line.quantity) {
      throw new CustomerValidationError(
        "invalid_return",
        `Return quantity for ${line.sku} must be between 1 and ${line.quantity}.`
      );
    }
  }
  const created = await prisma.returnRequest.create({
    data: {
      orderId,
      lines: input.lines as unknown as object,
      reason,
      status: "requested",
      createdById: customerId,
    },
  });
  return { id: created.id };
}
