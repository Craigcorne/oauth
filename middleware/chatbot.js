const { sendMessage } = require("./sendWhatsapp");
const { toE164Kenya } = require("./orderNotification");
const { answers, matchAnswer, SUPPORT } = require("./answers");
const { productReply } = require("./products");
const Order = require("../models/order");
const POLL_MS = 5000;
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
  const link = SITE ? ` Track: ${SITE}/track/${order.orderNo}` : "";
  return `Order ${order.orderNo} ${what}. Total ${formatKES(order.totalPrice)}.${link}`;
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

/** Decide what to reply to one customer message. */
async function getReply(phone, text) {
  // 1) They sent an order number
  const match = text.match(ORDER_NO);
  if (match) {
    const orderNo = match[0].toUpperCase();
    const order = await Order.findOne({ orderNo }).lean();
    if (!order)
      return `We couldn't find order ${orderNo}. Please check the number or call ${SUPPORT}.`;
    if (!ownedBy(order, phone)) {
      return `That order isn't linked to this number. Please text from the phone used for the order, or call ${SUPPORT}.`;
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

const safeKey = (s) =>
  String(s)
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(0, 100);

let since = new Date().toISOString();
const seen = new Set();
let running = false;

async function handleInbound(msg) {
  const id = msg.id || `${msg.from}-${msg.createdAt}`;
  if (seen.has(id)) return;
  seen.add(id);
  if (seen.size > 1000) seen.delete(seen.values().next().value);

  const phone = toE164Kenya(msg.from);
  if (!phone || !msg.text) return;
  if (/^\s*(stop|unsubscribe)\s*$/i.test(msg.text)) return; // respect opt-outs

  const reply = await getReply(phone, msg.text);
  if (!reply) return;

  // A reply can be one text or several (e.g. details, then the photo link)
  const texts = [].concat(reply);
  for (let i = 0; i < texts.length; i++) {
    await sendMessage({
      to: phone,
      text: texts[i],
      idempotencyKey: safeKey(`reply-${id}-${i}`), // a retry never double-replies
    });
  }
}

async function poll() {
  if (running) return; // don't overlap runs
  running = true;
  try {
    const url = `https://reawap.com/api/v1/messages?direction=inbound&since=${encodeURIComponent(since)}&limit=100`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${process.env.REAWAP_API_KEY}` },
    });
    if (!res.ok) throw new Error(`Poll failed: HTTP ${res.status}`);
    const { data } = await res.json();

    for (const msg of data.reverse()) {
      // oldest first
      try {
        await handleInbound(msg);
      } catch (err) {
        console.error("[chatbot] failed to handle message:", err.message);
      }
      since = msg.createdAt;
    }
  } catch (err) {
    console.error("[chatbot] poll error:", err.message);
  } finally {
    running = false;
  }
}

function startChatbot() {
  // Warn if any saved answer still has a placeholder
  answers
    .filter((a) => a.answer.includes("[EDIT"))
    .forEach((a) =>
      console.warn(
        `[chatbot] answer "${a.name}" still has an [EDIT: ...] placeholder`,
      ),
    );

  console.log("[chatbot] polling for inbound messages...");
  setInterval(poll, POLL_MS);
}

module.exports = { startChatbot, getReply };
