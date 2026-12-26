const { sendMessage } = require("./sendWhatsapp");
const { toE164Kenya } = require("./orderNotification");
const { matchAnswer, SUPPORT } = require("./answers");
const { productReply } = require("./products");
const { isGreetingOnly, greet, askHow } = require("./greeting");
const Order = require("../models/order");
const ChatSession = require("../models/chatSession");
const SITE = (process.env.SITE_URL || "www.ninetyone.co.ke").replace(/\/$/, "");

const ORDER_NO = /\bORD-[A-F0-9]{8}\b/i;
const ORDER_WORD = /\b(order|oda|agizo|parcel|package)\b/i;
const STATUS_WORD =
  /\b(track|tracking|status|where|wapi|arrive|ready|late|yet|when|cancel)\b/i;
const MINE_WORD = /\b(my|yangu|langu)\b/i;
const CANCEL = /\bcancel/i;
const UPSET =
  /\b(complain\w*|angry|upset|disappointed|terrible|worst|scam|fraud|never (came|arrived))\b/i;
const DELAY = /\b(late|delayed|imechelewa)\b/i;
const OPT_WORD = /^(stop|start|unsubscribe)\b/i;

const NEW_CHAT_AFTER_MS = 6 * 60 * 60 * 1000; // greet again after 6 quiet hours

const STATUS_TEXT = {
  Processing: "is being prepared 📦",
  Shipped: "is on its way to you 🚚",
  Delivered: "has been completed/delivered ✅",
  Cancelled: "was cancelled",
};

const formatKES = (n) => `KES ${Number(n || 0).toLocaleString("en-KE")}`;

function orderReply(order, text = "") {
  const what = STATUS_TEXT[order.status] || `status: ${order.status}`;
  const sorry =
    UPSET.test(text) || DELAY.test(text) ? "So sorry for the trouble 🙏\n" : "";
  const link = SITE ? `\nTrack: ${SITE}/track/${order.orderNo}` : "";
  const help =
    (CANCEL.test(text) && order.status !== "Cancelled") || sorry
      ? `\nTo cancel or follow up, call ${SUPPORT}.`
      : "";
  return `${sorry}Order *${order.orderNo}* ${what}. Total ${formatKES(order.totalPrice)}.${link}${help}`;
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

// null = stay silent (opted out); undefined = the lookup failed
async function fromProducts(phone, text) {
  try {
    return await productReply(phone, text);
  } catch (err) {
    console.error("[chatbot] product lookup failed:", err.message);
    return undefined;
  }
}

/**
 * Decide what to reply to one customer message. Returns a string or an array
 * of reply items, or null for no reply.
 *
 * Routing order:
 *   1) order number            -> that order's status
 *   2) greeting only           -> welcome + "how can I help?"
 *   3) question about THEIR order -> latest order (or a not-found message)
 *   4) saved FAQ answers
 *   5) complaint               -> apology + hand over to a person
 *   6) products.js             -> catalog, sizes, STOP/START, fallback menu
 */
async function getReply(phone, text, name) {
  const match = text.match(ORDER_NO);
  if (match) {
    const orderNo = match[0].toUpperCase();
    const order = await Order.findOne({ orderNo }).lean();
    if (!order)
      return `Sorry, we couldn't find order ${orderNo}. Please check the number or call ${SUPPORT}.`;
    if (!ownedBy(order, phone)) {
      return `That order isn't linked to this number. Please message from the phone used for the order, or call ${SUPPORT}.`;
    }
    return orderReply(order, text);
  }

  if (isGreetingOnly(text)) {
    // Still run the product flow: it recovers opted-out customers on a greeting
    if ((await fromProducts(phone, text)) === null) return null;
    return `${greet(text, name)}\n${askHow(text)}`;
  }

  // "I want to order jeans" is shopping; "where is my order" is a status question
  const aboutOrder =
    ORDER_WORD.test(text) &&
    (STATUS_WORD.test(text) ||
      MINE_WORD.test(text) ||
      text.split(/\s+/).length <= 2);
  if (aboutOrder) {
    const order = await findLatestOrderByPhone(phone);
    if (order) return orderReply(order, text);
    return `I couldn't find an order for this number. Send your order number like ORD-XXXXXXXX or call ${SUPPORT}.`;
  }

  const upset = UPSET.test(text);
  const saved = matchAnswer(text);
  if (saved) return upset ? `So sorry for the trouble 🙏\n${saved}` : saved;
  if (upset)
    return `I'm really sorry about that 🙏 Please call or WhatsApp ${SUPPORT} so a team member can sort it out for you.`;

  return (await fromProducts(phone, text)) || null;
}

// True on a first message, or the first after a quiet spell
async function isNewChat(phone) {
  try {
    const before = await ChatSession.findOneAndUpdate(
      { phone },
      { $set: { lastSeenAt: new Date() } },
      { upsert: true, new: false },
    ).lean();
    return !before || Date.now() - before.lastSeenAt > NEW_CHAT_AFTER_MS;
  } catch (err) {
    console.error("[chatbot] session lookup failed:", err.message);
    return false;
  }
}

// Put the welcome on the first reply item (one message, same retry keys)
function openConversation(reply, text, name) {
  const [first, ...rest] = [].concat(reply);
  const hello = greet(text, name);
  const body = typeof first === "string" ? first : first.text;
  let opened = `${hello}\n\n${body}`;
  if (!Array.isArray(reply) && !body.includes("?")) {
    opened += "\n\nAnything else I can help you with?";
  }
  return [
    typeof first === "string" ? opened : { ...first, text: opened },
    ...rest,
  ];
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
  const name = msg.name; // customer's profile name: check your webhook's field

  // Images stay silent: screenshots and order photos are handled by a person
  if (!text && !["audio", "video", "document"].includes(msg.type)) return;

  const fresh = await isNewChat(phone);
  let reply = text
    ? await getReply(phone, text, name)
    : `Thanks! I can only read text messages here. Type your question, or call us on ${SUPPORT}.`;
  if (!reply) return;

  if (fresh && !isGreetingOnly(text) && !OPT_WORD.test(text)) {
    reply = openConversation(reply, text, name);
  }
  await sendReplies(phone, msg.id, reply);
}

module.exports = { handleInboundMessage, getReply };
