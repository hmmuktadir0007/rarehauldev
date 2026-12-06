/**
 * Invoices — spec §12 (Phase 6).
 * PDF invoice / packing slip / shipping label via pdfkit (installed in
 * @ecommerce/db). Invoice numbers are sequential (INV-10001…) from the
 * same atomic-counter pattern as order numbers; `getInvoicePdf` creates
 * the Invoice row on first call and is idempotent — the same order
 * always returns the same invoice number.
 */
import PDFDocument from "pdfkit";
import { prisma } from "../prisma/client";
import { formatBDT } from "@ecommerce/core/money";
import { formatDhaka } from "@ecommerce/core/time";
import { formatOrderNumber } from "@ecommerce/core/checkout";
import { getStoreDetails } from "./settings";
import type { OrderView } from "./orders";

function isNotFound(e: unknown): boolean {
  return e instanceof Error && "code" in e && (e as { code?: string }).code === "P2025";
}
function isUniqueViolation(e: unknown): boolean {
  return e instanceof Error && "code" in e && (e as { code?: string }).code === "P2002";
}

/** Atomically reserve the next invoice number (INV-10001 first). */
export async function nextInvoiceNumber(): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const row = await prisma.orderNumberCounter.update({
        where: { prefix: "INV" },
        data: { nextNumber: { increment: 1 } },
        select: { nextNumber: true },
      });
      return formatOrderNumber("INV", row.nextNumber - 1);
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
    try {
      await prisma.orderNumberCounter.create({ data: { prefix: "INV", nextNumber: 10002 } });
      return "INV-10001";
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
  }
  throw new Error("Could not reserve an invoice number. Please try again.");
}

/** Create the Invoice row for an order on first call; later calls return the same row. */
export async function ensureInvoice(orderId: string): Promise<{ id: string; invoiceNumber: string; issuedAt: Date }> {
  const existing = await prisma.invoice.findUnique({ where: { orderId } });
  if (existing) return existing;
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true } });
  if (!order) throw new Error(`Order not found: ${orderId}`);
  const invoiceNumber = await nextInvoiceNumber();
  try {
    return await prisma.invoice.create({ data: { orderId, invoiceNumber } });
  } catch (e) {
    if (isUniqueViolation(e)) {
      // Lost a race with another caller for this order — return the row it made.
      const raced = await prisma.invoice.findUnique({ where: { orderId } });
      if (raced) return raced;
    }
    throw e;
  }
}

function renderPdf(build: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // compress:false keeps text streams readable (and the PDFs greppable in tests).
    const doc = new PDFDocument({ size: "A4", margin: 48, compress: false });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    build(doc);
    doc.end();
  });
}

function addressLines(addr: unknown): string[] {
  if (!addr || typeof addr !== "object") return ["—"];
  const a = addr as Record<string, unknown>;
  const lines: string[] = [];
  if (a.fullName) lines.push(String(a.fullName));
  if (a.addressLine1) lines.push(String(a.addressLine1));
  if (a.upazila) lines.push(String(a.upazila));
  const city = [a.district, a.division, a.postalCode].filter(Boolean).join(", ");
  if (city) lines.push(city);
  if (a.phone) lines.push(String(a.phone));
  return lines.length ? lines : ["—"];
}

function header(doc: PDFKit.PDFDocument, title: string, store: Awaited<ReturnType<typeof getStoreDetails>>, invoiceNumber?: string) {
  doc.fontSize(20).font("Helvetica-Bold").text(store.businessName, { align: "left" });
  doc.fontSize(10).font("Helvetica").text(store.address);
  const contact = [store.phone, store.email, store.whatsapp].filter(Boolean).join("  •  ");
  if (contact) doc.text(contact);
  doc.moveDown(0.5);
  doc.fontSize(16).font("Helvetica-Bold").text(title);
  if (invoiceNumber) doc.fontSize(11).font("Helvetica").text(`Invoice ${invoiceNumber}`);
  doc.moveDown(0.5);
  doc.moveTo(48, doc.y).lineTo(552, doc.y).stroke();
  doc.moveDown(0.5);
}

function totalsBlock(doc: PDFKit.PDFDocument, order: OrderView) {
  const discountLabel = order.discountCode ? `Discount (${order.discountCode})` : "Discount";
  const rows: Array<[string, number]> = [
    ["Subtotal", order.subtotalPaisa],
    ...(order.discountPaisa > 0 ? ([[discountLabel, -order.discountPaisa]] as Array<[string, number]>) : []),
    ["Shipping", order.shippingPaisa],
    ["VAT", order.taxPaisa],
    ...(order.codFeePaisa > 0 ? ([["Cash on delivery fee", order.codFeePaisa]] as Array<[string, number]>) : []),
  ];
  for (const [label, amount] of rows) {
    doc.fontSize(11).font("Helvetica").text(label, 350, doc.y, { continued: true });
    doc.text(formatBDT(amount), { align: "right" });
  }
  doc.fontSize(13).font("Helvetica-Bold").text("Total", 350, doc.y, { continued: true });
  doc.text(formatBDT(order.totalPaisa), { align: "right" });
}

function linesTable(doc: PDFKit.PDFDocument, order: OrderView) {
  doc.fontSize(11).font("Helvetica-Bold");
  doc.text("Item", 48, doc.y, { continued: true });
  doc.text("Qty", 340, doc.y, { continued: true });
  doc.text("Unit", 400, doc.y, { continued: true });
  doc.text("Amount", { align: "right" });
  doc.moveTo(48, doc.y).lineTo(552, doc.y).stroke();
  doc.moveDown(0.25);
  doc.font("Helvetica");
  for (const line of order.lines) {
    const label = `${line.productTitle} — ${line.sku}${line.size ? ` (${line.size}${line.colour ? `, ${line.colour}` : ""})` : ""}`;
    doc.fontSize(11).text(label, 48, doc.y, { continued: true, width: 280 });
    doc.text(String(line.quantity), 340, doc.y, { continued: true });
    doc.text(formatBDT(line.unitPricePaisa), 400, doc.y, { continued: true });
    doc.text(formatBDT(line.unitPricePaisa * line.quantity), { align: "right" });
  }
  doc.moveDown(0.5);
}

/** Full invoice PDF for an order (creates the Invoice row on first call). */
export async function generateInvoicePdf(order: OrderView): Promise<Buffer> {
  const invoice = await ensureInvoice(order.id);
  const store = await getStoreDetails();
  return renderPdf((doc) => {
    header(doc, "Tax Invoice", store, invoice.invoiceNumber);
    doc.fontSize(11).font("Helvetica");
    doc.text(`Order: ${order.orderNumber}`);
    doc.text(`Date: ${formatDhaka(order.createdAt)}`);
    doc.text(`Payment: ${order.paymentMethod ?? "—"} (${order.paymentStatus})`);
    doc.moveDown(0.5);
    doc.font("Helvetica-Bold").text("Ship to:");
    doc.font("Helvetica");
    for (const line of addressLines(order.shippingAddress)) doc.text(line);
    doc.moveDown(0.5);
    linesTable(doc, order);
    totalsBlock(doc, order);
    doc.moveDown(1);
    doc.fontSize(9).font("Helvetica").text(`Invoice ${invoice.invoiceNumber} issued ${formatDhaka(invoice.issuedAt)}. Prices include VAT where applicable. Thank you for shopping with ${store.businessName}.`);
  });
}

/** Packing slip: items + quantities, no prices. */
export async function generatePackingSlipPdf(order: OrderView): Promise<Buffer> {
  const store = await getStoreDetails();
  return renderPdf((doc) => {
    header(doc, "Packing Slip", store);
    doc.fontSize(11).font("Helvetica");
    doc.text(`Order: ${order.orderNumber}`);
    doc.text(`Date: ${formatDhaka(order.createdAt)}`);
    doc.moveDown(0.5);
    doc.font("Helvetica-Bold").text("Ship to:");
    doc.font("Helvetica");
    for (const line of addressLines(order.shippingAddress)) doc.text(line);
    if (order.notes) {
      doc.moveDown(0.5);
      doc.font("Helvetica-Bold").text("Order note:");
      doc.font("Helvetica").text(order.notes);
    }
    doc.moveDown(0.5);
    doc.fontSize(11).font("Helvetica-Bold");
    doc.text("Item", 48, doc.y, { continued: true });
    doc.text("Qty", { align: "right" });
    doc.moveTo(48, doc.y).lineTo(552, doc.y).stroke();
    doc.moveDown(0.25);
    doc.font("Helvetica");
    for (const line of order.lines) {
      const label = `${line.productTitle} — ${line.sku}${line.size ? ` (${line.size}${line.colour ? `, ${line.colour}` : ""})` : ""}`;
      doc.fontSize(11).text(label, 48, doc.y, { continued: true, width: 400 });
      doc.text(String(line.quantity), { align: "right" });
    }
    doc.moveDown(0.5);
    doc.fontSize(11).font("Helvetica-Bold").text(`Total items: ${order.lines.reduce((n, l) => n + l.quantity, 0)}`);
  });
}

/** Shipping label: recipient address + order number, large and scannable by eye. */
export async function generateShippingLabelPdf(
  order: OrderView,
  shipment: { carrier: string; trackingNumber: string }
): Promise<Buffer> {
  const store = await getStoreDetails();
  return renderPdf((doc) => {
    doc.fontSize(20).font("Helvetica-Bold").text(store.businessName);
    doc.fontSize(12).font("Helvetica").text(`Carrier: ${shipment.carrier}`);
    doc.fontSize(14).font("Helvetica-Bold").text(`Tracking: ${shipment.trackingNumber}`);
    doc.moveDown(0.5);
    doc.moveTo(48, doc.y).lineTo(552, doc.y).stroke();
    doc.moveDown(0.5);
    doc.fontSize(16).font("Helvetica-Bold").text("SHIP TO:");
    doc.fontSize(14).font("Helvetica");
    for (const line of addressLines(order.shippingAddress)) doc.text(line);
    doc.moveDown(1);
    doc.fontSize(16).font("Helvetica-Bold").text(`Order ${order.orderNumber}`);
    doc.fontSize(12).font("Helvetica").text(`Total items: ${order.lines.reduce((n, l) => n + l.quantity, 0)}`);
  });
}

/** Convenience: load the order and return its invoice PDF (idempotent invoice number). */
export async function getInvoicePdf(orderId: string): Promise<Buffer> {
  const { getOrder } = await import("./orders");
  const order = await getOrder(orderId);
  if (!order) throw new Error(`Order not found: ${orderId}`);
  return generateInvoicePdf(order);
}
