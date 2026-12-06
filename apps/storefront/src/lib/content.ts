/**
 * Static content pages (footer/help links). Real copy written for the
 * store — not placeholder text. Kept in code until a CMS/content section
 * exists; the pages are real routes under /pages/[slug].
 */
export interface ContentPage {
  slug: string;
  title: string;
  body: string[];
}

export const CONTENT_PAGES: ContentPage[] = [
  {
    slug: "help",
    title: "Help",
    body: [
      "Need a hand? Here is how to get one.",
      "Orders: sign in and open My account → Orders to see your order status. Delivery usually takes 2–3 working days inside Dhaka and 3–5 days outside Dhaka.",
      "Sizing: every product page has a Size guide link with the measurements for that style in centimetres and inches.",
      "Returns: unworn items can be returned within 7 days of delivery — see Delivery & returns for the steps.",
      "If you still need help, write to us from the contact details on your order confirmation. We reply within one working day.",
    ],
  },
  {
    slug: "store-locator",
    title: "Store locator",
    body: [
      "Rarehaul is an online-only store for now — there is no physical shop to visit yet.",
      "Every order is packed and dispatched from our Dhaka studio, and delivery covers all of Bangladesh.",
      "If you would like to see a product in person before buying, the product page shows the fabric, fit and measurements, and our 7-day return policy covers you if it is not right.",
    ],
  },
  {
    slug: "size-guide",
    title: "Size guide",
    body: [
      "Sizes are listed in centimetres on every product page — open the Size guide link next to the size selector to see the full chart for that style, with an inch conversion.",
      "How to measure: chest — measure around the fullest part, keeping the tape level. Length — measure from the highest point of the shoulder to the hem. Waist — measure around your natural waistline.",
      "Between sizes? Choose the larger size for a relaxed fit, or the smaller size for a slim fit. Kids' sizes follow age in years.",
      "If a size you need is out of stock, choose it on the product page and use Notify me — we will email you when it is back.",
    ],
  },
  {
    slug: "delivery-returns",
    title: "Delivery & returns",
    body: [
      "Delivery: orders are dispatched within 2–3 working days. Delivery is ৳70 inside Dhaka and ৳120 outside Dhaka, and free on orders over ৳2,000.",
      "Payment: Cash on Delivery, bKash, Nagad and cards are accepted at checkout.",
      "Returns: unworn items in original condition can be returned within 7 days of delivery for a refund or exchange. The item must not have been washed or worn, and tags must still be attached.",
      "To start a return, sign in, open the order in My account → Orders, and follow the return steps. Refunds are issued to the original payment method within 5 working days of the returned item reaching us.",
      "Sale items can be exchanged for another size where stock allows, but are not refundable unless faulty.",
    ],
  },
  {
    slug: "privacy-policy",
    title: "Privacy policy",
    body: [
      "We collect only what an order needs: your name, contact details and delivery address, plus the items you buy.",
      "Your details are used to fulfil and deliver your order, to contact you about it, and — only if you subscribe — to send you our newsletter. We never sell your personal information.",
      "Payment details are processed by the payment provider you choose at checkout; card numbers never touch our servers.",
      "You can ask for a copy of your data, or for it to be deleted, by contacting us with the email address on your account.",
    ],
  },
  {
    slug: "terms-of-service",
    title: "Terms of service",
    body: [
      "Prices are shown in Bangladeshi Taka (BDT) and include all applicable taxes. Delivery charges are shown before you place an order.",
      "An order is confirmed once you receive an order confirmation. We may cancel an order if an item is out of stock or a payment cannot be verified — in that case any payment taken is refunded in full.",
      "Product colours may vary slightly from screen to screen. Size and fabric details on the product page are part of the product description.",
      "By placing an order you agree to these terms and to our privacy policy and returns policy.",
    ],
  },
];

export function getContentPage(slug: string): ContentPage | undefined {
  return CONTENT_PAGES.find((p) => p.slug === slug);
}
