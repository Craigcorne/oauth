const { sendMessage } = require("./sendWhatsapp");
const { toE164Kenya } = require("./orderNotifications");
const { matchAnswer, SUPPORT } = require("./answers");
const { productReply } = require("./products");
const Order = require("../models/order");
const SITE = (process.env.SITE_URL || "www.ninetyone.co.ke").replace(/\/$/, "");

const ORDER_NO = /\bORD-[A-F0-9]{8}\b/i;
const ORDER_WORD = /\b(order|oda|agizo|parcel|package)\b/i;
const STATUS_WORD =
  /\b(track|tracking|status|where|wapi|arrive|ready|late|yet|when)\b/i;

const STATUS_TEXT = {
  Processing: "is being prepared",
  Shipped: "is on its way to you",
  Delivered: "has been completed/delivered",
  Cancelled: "was cancelled",
};

const formatKES = (n) => `KES ${Number(n || 0).toLocaleString("en-KE")}`;

function orderReply(order) {
  const what = STATUS_TEXT[order.status] || `status: ${order.status}`;
  const link = SITE ? `\nTrack: ${SITE}/track/${order.orderNo}` : "";
  return `Order *${order.orderNo}* ${what}. Total ${formatKES(order.totalPrice)}.${link}`;
}

// Only reveal an order to the phone number that placed it
const ownedBy = (order, phone) =>
  [order.phoneNumber, order.shippingAddress?.phone]
    .map(toE164Kenya)
    .includes(phone);

async function findLatestOrderByPhone(phone) {
  const tail = new RegExp(`${phone.slice(-9)}$`);
  return Order.findOne({
    $or: [{ phoneNumber: tail }, { "shippingAddress.phone": tail }],
  })
    .sort({ createdAt: -1 })
    .lean();
}

/** Decide what to reply to one customer message. Returns a string or an array of reply items. */
async function getReply(phone, text) {
  // 1) They sent an order number
  const match = text.match(ORDER_NO);
  if (match) {
    const orderNo = match[0].toUpperCase();
    const order = await Order.findOne({ orderNo }).lean();
    if (!order)
      return `We couldn't find order ${orderNo}. Please check the number or call ${SUPPORT}.`;
    if (!ownedBy(order, phone)) {
      return `That order isn't linked to this number. Please message from the phone used for the order, or call ${SUPPORT}.`;
    }
    return orderReply(order);
  }

  // 2) They're asking about an order without giving the number: use their latest
  if (ORDER_WORD.test(text) && STATUS_WORD.test(text)) {
    const order = await findLatestOrderByPhone(phone);
    return order
      ? orderReply(order)
      : `We couldn't find an order for this number. Send your order number like ORD-XXXXXXXX or call ${SUPPORT}.`;
  }

  // 3) Products: ads, categories ("jeans"), sizes and colors
  try {
    const productAnswer = await productReply(phone, text);
    if (productAnswer) return productAnswer;
  } catch (err) {
    console.error("[chatbot] product lookup failed:", err.message);
  }

  // 4) Saved answers
  return (
    matchAnswer(text) ||
    `Sorry, I didn't get that. Ask about delivery, payment or returns, send your order number, or call ${SUPPORT}.`
  );
}

// Reply ids can contain only letters, numbers, dots, dashes, colons, underscores
const safeKey = (s) =>
  String(s)
    .replace(/[^A-Za-z0-9._:-]/g, "_")
    .slice(0, 100);

// A reply item is a string, or { text, mediaUrl } (a photo with a caption)
async function sendReplies(phone, msgId, reply) {
  const items = [].concat(reply);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const text = typeof item === "string" ? item : item.text;
    const idempotencyKey = safeKey(`reply-${msgId}-${i}`); // a retry never double-replies

    try {
      if (item.mediaUrl) {
        await sendMessage({
          to: phone,
          type: "image",
          mediaUrl: item.mediaUrl,
          text,
          idempotencyKey,
        });
      } else {
        await sendMessage({ to: phone, text, idempotencyKey });
      }
    } catch (err) {
      // The photo couldn't be downloaded: still send the details as plain text
      if (item.mediaUrl && err.code === "media_unavailable") {
        await sendMessage({ to: phone, text, idempotencyKey });
      } else {
        throw err;
      }
    }
  }
}

/**
 * Handle one inbound WhatsApp message (the `data` of a message.received webhook event).
 */
async function handleInboundMessage(msg) {
  // msg.from is digits only, e.g. "254712345678"
  const phone =
    toE164Kenya(msg.from) ||
    (msg.from ? `+${String(msg.from).replace(/\D/g, "")}` : null);
  if (!phone) return;

  const text = (msg.text || "").trim();

  // A photo, voice note, sticker... with no caption
  if (!text) {
    if (["image", "audio", "video", "document"].includes(msg.type)) {
      await sendReplies(
        phone,
        msg.id,
        `Thanks! I can only read text messages here. Type your question, or call us on ${SUPPORT}.`,
      );
    }
    return;
  }

  if (/^\s*(stop|unsubscribe)\s*$/i.test(text)) return; // Reawap handles opt-outs itself

  const reply = await getReply(phone, text);
  if (reply) await sendReplies(phone, msg.id, reply);
}

module.exports = { handleInboundMessage, getReply };
