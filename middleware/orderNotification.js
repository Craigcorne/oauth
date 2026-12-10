import { sendMessage } from "./sendWhatsapp.js";

/**
 * Convert a Kenyan number to E.164 (+254...). Returns null if it isn't valid.
 * Handles: 0712345678, 712345678, 254712345678, +254712345678
 */
export function toE164Kenya(raw) {
  if (!raw) return null;
  const digits = String(raw).replace(/[^\d]/g, "");

  let national;
  if (digits.startsWith("254")) national = digits.slice(3);
  else if (digits.startsWith("0")) national = digits.slice(1);
  else national = digits;

  // Kenyan mobiles are 9 digits after the country code, starting with 7 or 1
  return /^[17]\d{8}$/.test(national) ? `+254${national}` : null;
}

const formatKES = (n) => `KES ${Number(n || 0).toLocaleString("en-KE")}`;

/**
 * Text the customer and the store about a new order.
 * Never throws, so it's safe to call after the HTTP response has been sent.
 */
export async function notifyOrderPlaced(order) {
  const isPickup = order.shippingAddress?.shippingType === "pickup";

  // shippingAddress.phone first, then fall back to the order's payment phone
  const customerPhone =
    toE164Kenya(order.shippingAddress?.phone) || toE164Kenya(order.phoneNumber);
  const storePhone = +254112866754;

  const customerName =
    order.shippingAddress?.name || order.user?.name || "there";

  const items = order.cart
    .map((i) => `${i.quantity}x ${i.name} (${i.color?.name}, ${i.size})`)
    .join(", ");

  const siteUrl = "https://ninetyone.co.ke";

  const customerText = siteUrl
    ? `Hi ${customerName}, we got your order/tracking no. ${order.orderNo} (${formatKES(order.totalPrice)}). ` +
      `Track it: ${siteUrl}/trackorder\n\n` +
      `Sign in for exclusive deals: ${siteUrl}`
    : `Hi ${customerName}, we got your order ${order.orderNo} (${formatKES(order.totalPrice)}). Thank you!`;

  const storeText =
    `New order ${order.orderNo}: ${items}. ` +
    `Total: ${formatKES(order.totalPrice)} (${order.paymentMethod}). ` +
    `Customer: ${customerName}, ${customerPhone || order.phoneNumber || "no phone"}. ` +
    (isPickup
      ? "Pickup in-store."
      : `Deliver to ${order.shippingAddress?.city}, ${order.shippingAddress?.county}.`);

  const jobs = [];
  if (customerPhone) {
    jobs.push({
      label: "customer",
      send: () =>
        sendMessage({
          to: customerPhone,
          text: customerText,
          idempotencyKey: `${order.orderNo}-placed-customer`,
        }),
    });
  } else {
    console.warn(`[notify] ${order.orderNo}: no valid customer phone`);
  }

  if (storePhone) {
    jobs.push({
      label: "store",
      send: () =>
        sendMessage({
          to: storePhone,
          text: storeText,
          idempotencyKey: `${order.orderNo}-placed-store`,
        }),
    });
  } else {
    console.warn("[notify] STORE_PHONE is missing or invalid");
  }

  const results = await Promise.allSettled(jobs.map((j) => j.send()));
  results.forEach((r, i) => {
    if (r.status === "rejected") {
      console.error(
        `[notify] ${order.orderNo} ${jobs[i].label} SMS failed:`,
        r.reason?.message,
      );
    }
  });
}
