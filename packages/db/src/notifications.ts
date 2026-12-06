/**
 * Notifications — spec §10, §3A.13 (Phase 6).
 * Templates are Liquid (same engine as the theme system) and editable via
 * the existing template UI. Sending is NOT connected anywhere: every
 * trigger renders the template and records the attempt in
 * NotificationLog as NOT SENT with the reason "Email/SMS sending is not
 * connected". Nothing here ever pretends an email or SMS went out.
 */
import { prisma } from "../prisma/client";
import { renderNotificationTemplate } from "./themes";
import { getNotificationSettings } from "./settings";
import { formatBDT } from "@ecommerce/core/money";
import { formatDhaka } from "@ecommerce/core/time";

export const NOT_SENT_REASON = "Email/SMS sending is not connected";

export const NOTIFICATION_KEYS = [
  "order_placed_email",
  "order_placed_sms",
  "payment_confirmed_email",
  "payment_confirmed_sms",
  "shipped_email",
  "shipped_sms",
  "delivered_email",
  "delivered_sms",
  "cancelled_email",
  "cancelled_sms",
  "refunded_email",
  "refunded_sms",
  "low_stock_email",
] as const;
export type NotificationKey = (typeof NOTIFICATION_KEYS)[number];

/** Plain data a notification is rendered from — no DB types leak out. */
export interface NotificationOrderContext {
  orderNumber: string;
  orderId?: string;
  customerFirstName?: string;
  customerEmail?: string;
  customerPhone?: string;
  totalPaisa: number;
  trackingNumber?: string;
  carrier?: string;
  createdAt?: Date;
}

const TEMPLATE_DEFS: Array<{ key: NotificationKey; channel: "email" | "sms"; subject: string | null; bodyLiquid: string }> = [
  {
    key: "order_placed_email",
    channel: "email",
    subject: "Your Rarehaul order {{ order.name }} is placed",
    bodyLiquid:
      "Hi {{ customer.first_name }},\n\nThank you for your order {{ order.name }} ({{ order.total_price | money }}). We will let you know when it ships.\n\n— Rarehaul",
  },
  {
    key: "order_placed_sms",
    channel: "sms",
    subject: null,
    bodyLiquid: "Rarehaul: your order {{ order.name }} ({{ order.total_price | money }}) is placed. Thank you!",
  },
  {
    key: "payment_confirmed_email",
    channel: "email",
    subject: "Payment received for your Rarehaul order {{ order.name }}",
    bodyLiquid:
      "Hi {{ customer.first_name }},\n\nWe received your payment of {{ order.total_price | money }} for order {{ order.name }}. Your order is now being prepared.\n\n— Rarehaul",
  },
  {
    key: "payment_confirmed_sms",
    channel: "sms",
    subject: null,
    bodyLiquid: "Rarehaul: payment received for order {{ order.name }} ({{ order.total_price | money }}). Thank you!",
  },
  {
    key: "shipped_email",
    channel: "email",
    subject: "Your Rarehaul order {{ order.name }} has shipped",
    bodyLiquid:
      "Hi {{ customer.first_name }},\n\nYour order {{ order.name }} is on its way ({{ order.tracking_carrier }} — tracking {{ order.tracking_number }}). Track it here: {{ order.url }}\n\n— Rarehaul",
  },
  {
    key: "shipped_sms",
    channel: "sms",
    subject: null,
    bodyLiquid: "Rarehaul: your order {{ order.name }} has shipped ({{ order.tracking_number }}). Track: {{ order.url }}",
  },
  {
    key: "delivered_email",
    channel: "email",
    subject: "Your Rarehaul order {{ order.name }} was delivered",
    bodyLiquid: "Hi {{ customer.first_name }},\n\nYour order {{ order.name }} has been delivered. Enjoy!\n\n— Rarehaul",
  },
  {
    key: "delivered_sms",
    channel: "sms",
    subject: null,
    bodyLiquid: "Rarehaul: your order {{ order.name }} was delivered. Enjoy!",
  },
  {
    key: "cancelled_email",
    channel: "email",
    subject: "Your Rarehaul order {{ order.name }} was cancelled",
    bodyLiquid:
      "Hi {{ customer.first_name }},\n\nYour order {{ order.name }} has been cancelled. If you paid already, your refund will be processed to the original payment method.\n\n— Rarehaul",
  },
  {
    key: "cancelled_sms",
    channel: "sms",
    subject: null,
    bodyLiquid: "Rarehaul: your order {{ order.name }} was cancelled.",
  },
  {
    key: "refunded_email",
    channel: "email",
    subject: "Refund processed for your Rarehaul order {{ order.name }}",
    bodyLiquid:
      "Hi {{ customer.first_name }},\n\nA refund of {{ order.refund_amount | money }} has been processed for order {{ order.name }} to your original payment method.\n\n— Rarehaul",
  },
  {
    key: "refunded_sms",
    channel: "sms",
    subject: null,
    bodyLiquid: "Rarehaul: a refund of {{ order.refund_amount | money }} was processed for order {{ order.name }}.",
  },
  {
    key: "low_stock_email",
    channel: "email",
    subject: "Low stock: {{ product.sku }} has {{ product.available }} left",
    bodyLiquid:
      "Low stock alert — SKU {{ product.sku }} has {{ product.available }} units available (threshold {{ product.threshold }}). Restock soon.\n\n— Rarehaul",
  },
];

/** Seed the Phase 6 templates if absent (never overwrites staff edits). */
let templatesEnsured = false;
export async function ensureNotificationTemplates(): Promise<void> {
  if (templatesEnsured) {
    // The templates can be deleted from the admin UI or the DB reseeded
    // under a live process — verify they are still there before trusting
    // the cache (one cheap count query).
    const count = await prisma.notificationTemplate.count({
      where: { key: { in: TEMPLATE_DEFS.map((t) => t.key) } },
    });
    if (count >= TEMPLATE_DEFS.length) return;
    templatesEnsured = false;
  }
  for (const t of TEMPLATE_DEFS) {
    await prisma.notificationTemplate.upsert({
      where: { key: t.key },
      update: {},
      create: { key: t.key, channel: t.channel, subject: t.subject, bodyLiquid: t.bodyLiquid, locale: "en", updatedBy: "system" },
    });
  }
  templatesEnsured = true;
}

export interface RenderedNotification {
  key: string;
  channel: string;
  subject: string | null;
  body: string;
}

/** Render a template against an order context (locale is stored per template; `locale` is accepted for the Phase 8 i18n pass). */
export async function renderNotification(
  key: NotificationKey,
  context: NotificationOrderContext & { refundPaisa?: number },
  _locale = "en"
): Promise<RenderedNotification> {
  await ensureNotificationTemplates();
  const scope = {
    order: {
      name: context.orderNumber,
      total_price: context.totalPaisa,
      url: `/account/orders/${encodeURIComponent(context.orderNumber)}`,
      tracking_number: context.trackingNumber ?? "",
      tracking_carrier: context.carrier ?? "",
      refund_amount: context.refundPaisa ?? 0,
      created_at: context.createdAt ? formatDhaka(context.createdAt) : "",
    },
    customer: {
      first_name: context.customerFirstName ?? "",
      email: context.customerEmail ?? "",
      phone: context.customerPhone ?? "",
    },
  };
  return renderNotificationTemplate(key, scope);
}

export interface TriggerResult {
  sent: boolean;
  reason: string;
  logId: string;
  subject: string | null;
  body: string;
}

/**
 * Render + record a notification attempt. Always returns sent:false
 * until an email/SMS provider is connected (Phase 8) — the record is
 * honest about it, and the UI surfaces that instead of a fake "sent".
 */
export async function triggerNotification(
  key: NotificationKey,
  context: NotificationOrderContext & { refundPaisa?: number; orderId?: string }
): Promise<TriggerResult> {
  const rendered = await renderNotification(key, context);
  const recipient = rendered.channel === "sms" ? (context.customerPhone ?? "") : (context.customerEmail ?? "");
  const log = await prisma.notificationLog.create({
    data: {
      key,
      channel: rendered.channel,
      orderId: context.orderId ?? null,
      recipient: recipient || null,
      subject: rendered.subject,
      body: rendered.body,
      status: "not_sent",
      reason: NOT_SENT_REASON,
    },
  });
  return { sent: false, reason: NOT_SENT_REASON, logId: log.id, subject: rendered.subject, body: rendered.body };
}

/** Low-stock alert to the admin recipients from settings (rendered, not sent). */
export async function triggerLowStockAlert(input: {
  variantId: string;
  sku: string;
  available: number;
  threshold: number;
}): Promise<TriggerResult> {
  await ensureNotificationTemplates();
  const settings = await getNotificationSettings();
  const scope = {
    product: { sku: input.sku, available: input.available, threshold: input.threshold, variant_id: input.variantId },
    order: { name: "", total_price: 0, url: "", tracking_number: "", tracking_carrier: "", refund_amount: 0, created_at: "" },
    customer: { first_name: "", email: "", phone: "" },
  };
  const rendered = await renderNotificationTemplate("low_stock_email", scope);
  const recipient = settings.adminAlertRecipients[0] ?? "";
  const log = await prisma.notificationLog.create({
    data: {
      key: "low_stock_email",
      channel: "email",
      recipient: recipient || null,
      subject: rendered.subject,
      body: rendered.body,
      status: "not_sent",
      reason: NOT_SENT_REASON,
    },
  });
  return { sent: false, reason: NOT_SENT_REASON, logId: log.id, subject: rendered.subject, body: rendered.body };
}

/** Human-readable total for templates that render outside Liquid. */
export function formatOrderTotal(paisa: number): string {
  return formatBDT(paisa);
}
