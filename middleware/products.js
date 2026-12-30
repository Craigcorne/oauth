// products.js — WhatsApp customer-service product menu
//
// Flow:
//   1. Customer gets the categories menu (names + numbers)
//   2. Picks a category (e.g. "jeans" or "3")
//   3. Gets the subcategories of that category
//   4. Picks a subcategory -> bot ASKS FOR A SIZE (sizes come from the DB)
//   5. Customer replies with a size -> bot sends ALL in-stock products
//      in that subcategory available in that size (1 image per colour)
//
// Commands (work from any step):
//   STOP / ACHAS / UNSUBSCRIBE -> opt out, bot goes completely silent
//   START / SUBSCRIBE          -> opt back in
//   MENU                       -> back to the main categories menu

const Product = require("../models/product");
const ChatSession = require("../models/chatSession");

const FLOW_STALE_MS = 6 * 60 * 60 * 1000; // unfinished flow resets after 6 quiet hours
const MAX_ITEMS = 40; // safety cap on images sent in one go

const STOP_WORD = /^(stop|acha|unsubscribe)\b/i;
const START_WORD = /^(start|subscribe)\b/i;
const MENU_WORD = /^(menu|categories?|shop|products?)\b/i;

// ---------------------------------------------------------------------------
// small text helpers
// ---------------------------------------------------------------------------

const norm = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

// Accepts a 1-based number ("3") or an exact/partial name ("jeans")
function matchChoice(text, options) {
  const t = (text || "").trim();
  if (!t) return null;

  const asNum = parseInt(t, 10);
  if (
    Number.isInteger(asNum) &&
    String(asNum) === t.replace(/^0+/, "") &&
    asNum >= 1 &&
    asNum <= options.length
  ) {
    return options[asNum - 1];
  }

  const key = norm(t);
  if (!key) return null;
  return (
    options.find((o) => norm(o) === key) ||
    options.find((o) => norm(o).includes(key)) ||
    null
  );
}

const SIZE_ALIASES = {
  EXTRASMALL: "XS",
  EXTRALARGE: "XL",
  DOUBLEXL: "2XL",
  TRIPLEXL: "3XL",
  XXL: "2XL",
  XXXL: "3XL",
  XXXXL: "4XL",
};

function normalizeSize(t) {
  const squashed = String(t)
    .trim()
    .toUpperCase()
    .replace(/[\s.]+/g, "");
  return SIZE_ALIASES[squashed] || squashed;
}

// True when the message is clearly just a size ("M", "xl", "30", "30-32")
function looksLikeSize(t) {
  return /^\s*(\d{2}(\s*[-/]\s*\d{2})?|xs|s|m|l|xl|xxl|xxxl|xxxxl)\s*$/i.test(
    String(t || ""),
  );
}

function sortSizes(a, b) {
  const order = ["XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"];
  const rank = (s) => {
    const i = order.indexOf(String(s).toUpperCase());
    if (i !== -1) return i;
    const n = parseFloat(s);
    return Number.isFinite(n) ? 100 + n : 500;
  };
  return rank(a) - rank(b);
}

const formatKES = (n) => `KES ${Number(n || 0).toLocaleString("en-KE")}`;

// ---------------------------------------------------------------------------
// database queries  (adjust field names to match your Product model)
// ---------------------------------------------------------------------------

const ACTIVE = {
  $or: [{ isActive: true }, { isActive: { $exists: false } }],
};

const listCategories = async () =>
  (await Product.distinct("category", ACTIVE)).filter(Boolean).sort();

const listSubcategories = async (category) =>
  (
    await Product.distinct("subcategory", {
      ...ACTIVE,
      category,
    })
  )
    .filter(Boolean)
    .sort();

// Only sizes that actually have stock in this subcategory
const listSizes = async (category, subcategory) =>
  (
    await Product.distinct("sizes.size", {
      ...ACTIVE,
      category,
      subcategory,
      "sizes.stock": { $gt: 0 },
    })
  )
    .filter(Boolean)
    .sort(sortSizes);

// Every product in the subcategory that has this size in stock
const productsBySize = (category, subcategory, size) =>
  Product.find({
    ...ACTIVE,
    category,
    subcategory,
    sizes: { $elemMatch: { size, stock: { $gt: 0 } } },
  })
    .sort({ createdAt: -1 })
    .lean();

// ---------------------------------------------------------------------------
// per-phone flow state, persisted on the ChatSession document
// ---------------------------------------------------------------------------

async function getFlow(phone) {
  try {
    const session = await ChatSession.findOne({ phone }).lean();
    const flow = session && session.productFlow;
    if (!flow || !flow.step) return null;
    if (Date.now() - (flow.updatedAt || 0) > FLOW_STALE_MS) return null;
    return flow;
  } catch (err) {
    console.error("[products] flow load failed:", err.message);
    return null;
  }
}

async function saveFlow(phone, flow) {
  await ChatSession.updateOne(
    { phone },
    { $set: { productFlow: { ...flow, updatedAt: Date.now() } } },
    { upsert: true },
  );
}

const clearFlow = (phone) =>
  ChatSession.updateOne({ phone }, { $set: { productFlow: null } });

async function isOptedOut(phone) {
  const session = await ChatSession.findOne({ phone }).lean();
  return !!(session && session.optedOut);
}

async function setOptedOut(phone, value) {
  await ChatSession.updateOne(
    { phone },
    {
      $set: {
        optedOut: value,
        ...(value ? { productFlow: null } : {}),
      },
    },
    { upsert: true },
  );
}

// ---------------------------------------------------------------------------
// message builders
// ---------------------------------------------------------------------------

function numberedList(title, options) {
  const lines = options.map((o, i) => `${i + 1}. ${o}`).join("\n");
  return `${title}\n\n${lines}\n\nReply with the number or the name. Send STOP to opt out.`;
}

const mainMenu = async () =>
  numberedList("🛍️ *What are you looking for?*", await listCategories());

function sizePrompt(subcategory, sizes) {
  const list = sizes.map((s, i) => `${i + 1}. ${s}`).join("\n");
  return (
    `What size are you in *${subcategory}*?\n\n${list}\n\n` +
    `Reply with your size (or its number). Send MENU to go back.`
  );
}

// One { text, mediaUrl } item per in-stock colour, so the customer sees
// 4 images for a product with 4 colours; out-of-stock colours are skipped.
function productItems(products, size) {
  const items = [];

  for (const product of products) {
    const colors =
      Array.isArray(product.colors) && product.colors.length
        ? product.colors
        : [{ name: "", image: product.image, stock: 1 }]; // single-image product

    for (const color of colors) {
      if (items.length >= MAX_ITEMS) return items;
      if (!color.image) continue;
      if (Number(color.stock) <= 0) continue; // avoid zero-stock items

      const colorName = color.name ? ` — ${color.name}` : "";
      items.push({
        text:
          `*${product.name}*${colorName}\n` +
          `Size ${size} · ${formatKES(product.price)}\n\n` +
          `Send MENU for more categories.`,
        mediaUrl: color.image,
      });
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// flow steps
// ---------------------------------------------------------------------------

async function goToSubcategoryStep(phone, category) {
  const subs = await listSubcategories(category);
  if (!subs.length) return goToSizeStep(phone, category, category);
  await saveFlow(phone, { step: "subcategory", category });
  return numberedList(`*${category}* — pick one:`, subs);
}

async function goToSizeStep(phone, category, subcategory) {
  const sizes = await listSizes(category, subcategory);
  if (!sizes.length) {
    await clearFlow(phone);
    return (
      `New *${subcategory}* items are restocking soon — they sell out fast! ` +
      `Send MENU to browse other categories.`
    );
  }
  await saveFlow(phone, { step: "size", category, subcategory });
  return sizePrompt(subcategory, sizes);
}

// ---------------------------------------------------------------------------
// entry point used by the chatbot handler
// ---------------------------------------------------------------------------

async function productReply(phone, text) {
  const t = (text || "").trim();

  // 1) opt-out / opt-in works from any step, before anything else
  if (STOP_WORD.test(t)) {
    await setOptedOut(phone, true);
    return null; // silent from now on — the handler treats null as "no reply"
  }
  if (await isOptedOut(phone)) {
    if (START_WORD.test(t)) {
      await setOptedOut(phone, false);
      return `Welcome back! 🎉\n\n${await mainMenu()}`;
    }
    return null;
  }
  if (START_WORD.test(t)) {
    return `You're already subscribed ✅\n\n${await mainMenu()}`;
  }

  const flow = await getFlow(phone);

  // 2) MENU restarts from anywhere
  if (MENU_WORD.test(t)) {
    await clearFlow(phone);
    return mainMenu();
  }

  // 3) waiting for the size -> send ALL matching products
  if (flow && flow.step === "size") {
    const sizes = await listSizes(flow.category, flow.subcategory);
    const size =
      matchChoice(t, sizes) || (looksLikeSize(t) ? normalizeSize(t) : null);

    if (!size || !sizes.some((s) => norm(s) === norm(size))) {
      return (
        `Sorry, *${t}* isn't available in ${flow.subcategory} right now.\n\n` +
        sizePrompt(flow.subcategory, sizes)
      );
    }

    const products = await productsBySize(
      flow.category,
      flow.subcategory,
      size,
    );
    await clearFlow(phone);

    if (!products.length) {
      return (
        `Nothing in ${flow.subcategory} in size ${size} at the moment — ` +
        `it sells out fast! Send MENU to see other categories.`
      );
    }
    return productItems(products, size);
  }

  // 4) waiting for the subcategory -> ask for the size next
  if (flow && flow.step === "subcategory") {
    const subs = await listSubcategories(flow.category);
    const sub = matchChoice(t, subs);
    if (!sub) {
      return numberedList(`Please pick a *${flow.category}* option:`, subs);
    }
    return goToSizeStep(phone, flow.category, sub);
  }

  // 5) idle: a category name/number ("jeans", "3") starts the flow,
  //    anything else just shows the menu — products are only ever sent
  //    after the customer picks from the menu
  const categories = await listCategories();
  const chosen = matchChoice(t, categories);
  if (chosen) return goToSubcategoryStep(phone, chosen);

  return mainMenu();
}

module.exports = { productReply };
