const mongoose = require("mongoose");
const Product = require("../models/product"); // <-- adjust to your Product model path

const SITE = (process.env.SITE_URL || "").replace(/\/$/, "");
const productUrl = (p) => (SITE ? `${SITE}/product/${p.slug}` : ""); // <-- adjust to your product page route

const CATALOG_TTL_MS = 5 * 60 * 1000; // product list (names/categories) refreshed every 5 min
const CONTEXT_TTL_MS = 30 * 60 * 1000; // remember the product a customer is looking at for 30 min
const LIST_LIMIT = 5;

const formatKES = (n) => `KES ${Number(n || 0).toLocaleString("en-KE")}`;

// ── Which product is each customer looking at? ──────────────────────────────
// Stored in MongoDB (not in memory) because serverless instances don't share memory:
// the customer's "L" must still work if a different instance handles it.
const ChatContext =
  mongoose.models.ChatContext ||
  mongoose.model(
    "ChatContext",
    new mongoose.Schema({
      phone: { type: String, unique: true, index: true },
      productId: String,
      updatedAt: { type: Date, default: Date.now, expires: 1800 }, // MongoDB auto-deletes after 30 min
    }),
  );

async function remember(phone, productId) {
  try {
    await ChatContext.updateOne(
      { phone },
      { $set: { productId, updatedAt: new Date() } },
      { upsert: true },
    );
  } catch (err) {
    console.error("[products] could not save context:", err.message);
  }
}

async function recall(phone) {
  try {
    const doc = await ChatContext.findOne({ phone }).lean();
    if (doc && Date.now() - new Date(doc.updatedAt).getTime() < CONTEXT_TTL_MS)
      return doc.productId;
  } catch (err) {
    console.error("[products] could not read context:", err.message);
  }
  return null;
}

// ── Text helpers ────────────────────────────────────────────────────────────
const words = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

// "jeans" -> "jean", "shirts" -> "shirt" so singular/plural both match
const stem = (w) =>
  w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;

const mk = (s) => {
  const w = words(s).map(stem);
  return w.length ? { phrase: ` ${w.join(" ")} `, words: new Set(w) } : null;
};

const STOP = new Set([
  "hello",
  "have",
  "more",
  "info",
  "this",
  "that",
  "product",
  "price",
  "much",
  "what",
  "size",
  "color",
  "colour",
  "there",
  "your",
  "want",
  "need",
  "please",
  "with",
  "from",
  "about",
  "available",
  "stock",
  "looking",
  "interested",
  "show",
  "give",
  "send",
  "does",
  "sell",
  "tell",
  "like",
  "know",
  "detail",
  "item",
  "information",
]);

// Ad "click to chat" messages and similar generic info requests
const INFO_INTENT =
  /\b(more info|info on|information on|more details|this product|this item|this one|interested in)\b/i;

// ── Catalog (names + categories, cached per instance) ───────────────────────
let catalog = { at: 0, items: [] };

async function getCatalog() {
  if (catalog.items.length && Date.now() - catalog.at < CATALOG_TTL_MS)
    return catalog.items;

  const docs = await Product.find({ isActive: true })
    .select("name slug basePrice sold category.name subcategory.name")
    .lean();

  catalog = {
    at: Date.now(),
    items: docs.map((d) => ({
      id: String(d._id),
      name: d.name,
      price: d.basePrice,
      sold: d.sold || 0,
      category: d.category?.name || "",
      subcategory: d.subcategory?.name || "",
      n: mk(d.name),
      c: mk(d.category?.name),
      s: mk(d.subcategory?.name),
    })),
  };
  return catalog.items;
}

// One product, fetched fresh so stock is accurate
async function loadProduct(id) {
  const d = await Product.findOne({ _id: id, isActive: true })
    .select("name slug brand basePrice originalPrice variants")
    .lean();
  if (!d) return null;

  return {
    name: d.name,
    slug: d.slug,
    brand: d.brand,
    price: d.basePrice,
    originalPrice: d.originalPrice,
    variants: (d.variants || []).map((v) => ({
      color: v.color?.name || "Default",
      image: v.images?.[0]?.url || null,
      sizes: (v.sizes || []).map((s) => ({
        size: String(s.size).toUpperCase(),
        stock: Number(s.stock) || 0,
      })),
    })),
  };
}

// ── Stock helpers (derived from variants, never from availableColors) ──────
const SIZE_ORDER = [
  "XXS",
  "XS",
  "S",
  "M",
  "L",
  "XL",
  "XXL",
  "3XL",
  "4XL",
  "5XL",
];
const sizeRank = (s) => {
  const i = SIZE_ORDER.indexOf(s);
  if (i !== -1) return i;
  const n = parseFloat(s); // numeric sizes like 30, 32, 34 sort after letter sizes
  return Number.isNaN(n) ? 1000 : 100 + n;
};
const sortSizes = (arr) => [...arr].sort((a, b) => sizeRank(a) - sizeRank(b));

const stockOf = (v, size) => v.sizes.find((s) => s.size === size)?.stock || 0;
const inStockSizes = (v) =>
  sortSizes(v.sizes.filter((s) => s.stock > 0).map((s) => s.size));

function stockSummary(p) {
  const colors = [];
  const sizes = [];
  for (const v of p.variants) {
    const avail = inStockSizes(v);
    if (!avail.length) continue;
    colors.push(v.color);
    avail.forEach((s) => sizes.includes(s) || sizes.push(s));
  }
  return { colors, sizes: sortSizes(sizes) };
}

// A product photo to send. With a color, only that color's own photo is used.
function imageFor(p, color) {
  if (color) return p.variants.find((v) => v.color === color)?.image || null;
  const inStock = p.variants.find((v) => v.image && inStockSizes(v).length);
  return (inStock || p.variants.find((v) => v.image))?.image || null;
}

const priceLine = (p) =>
  `*${p.name}*${p.brand ? ` (${p.brand})` : ""} - ${formatKES(p.price)}` +
  (p.originalPrice > p.price ? ` (was ${formatKES(p.originalPrice)})` : "");

// A reply item is a string, or { text, mediaUrl } for a photo with a caption
const withPhoto = (text, mediaUrl) => (mediaUrl ? { text, mediaUrl } : text);

// ── Replies ─────────────────────────────────────────────────────────────────
function detailsReply(p) {
  const { colors, sizes } = stockSummary(p);
  const link = productUrl(p);

  if (!colors.length) {
    return [
      `${priceLine(p)}\nSorry, this is currently out of stock.${SITE ? `\nSee similar: ${SITE}` : ""}`,
    ];
  }

  const first = p.variants.find((v) => inStockSizes(v).length);
  const example = `${inStockSizes(first)[0]} ${first.color}`;

  const text =
    `${priceLine(p)}\n\n*Colors:* ${colors.join(", ")}\n*Sizes:* ${sizes.join(", ")}\n\n` +
    `Reply with a size and color to check stock, e.g. "${example}".` +
    (link ? `\n\nOrder: ${link}` : "");

  return [withPhoto(text, imageFor(p))];
}

function parseWants(p, text) {
  const toks = words(text);
  const sizeSet = new Set();
  const colorNames = [];
  for (const v of p.variants) {
    if (!colorNames.includes(v.color)) colorNames.push(v.color);
    v.sizes.forEach((s) => sizeSet.add(s.size));
  }

  const wordMap = { small: "S", medium: "M", large: "L" };
  let size = null;
  toks.forEach((t, i) => {
    if (size) return;
    const cand = (wordMap[t] || t).toUpperCase();
    if (!sizeSet.has(cand)) return;

    // Bare S / M / L letters are easy to hit by accident ("I'm"), so be strict
    if (cand.length === 1 && !wordMap[t]) {
      const prev = toks[i - 1];
      const ok =
        toks.length <= 4 ||
        toks.includes("size") ||
        prev === "in" ||
        prev === "size";
      if (!ok || prev === "i") return;
    }
    size = cand;
  });

  const padded = ` ${toks.join(" ")} `;
  const color =
    colorNames.find((c) => padded.includes(` ${words(c).join(" ")} `)) ||
    colorNames.find((c) =>
      words(c).some((w) => w.length >= 4 && toks.includes(w)),
    ) ||
    null;

  return { size, color };
}

function availabilityReply(p, { size, color }) {
  const link = productUrl(p);
  const order = link ? `\n\nOrder: ${link}` : "";
  const { sizes: allSizes, colors: allColors } = stockSummary(p);
  const colorV = color && p.variants.find((v) => v.color === color);
  let text;
  let photoColor = null;

  if (size && color) {
    const stock = stockOf(colorV, size);
    if (stock > 0) {
      text = `Yes! *${p.name}* in ${color}, size ${size} is in stock${stock <= 3 ? ` (only ${stock} left)` : ""}. ${formatKES(p.price)}.${order}`;
      photoColor = color;
    } else {
      const otherColors = p.variants
        .filter((v) => stockOf(v, size) > 0)
        .map((v) => v.color);
      const otherSizes = inStockSizes(colorV);
      text =
        `Sorry, ${color} in size ${size} is out of stock.` +
        (otherColors.length
          ? ` Size ${size} is available in: ${otherColors.join(", ")}.`
          : "") +
        (otherSizes.length
          ? ` ${color} is available in sizes: ${otherSizes.join(", ")}.`
          : "") +
        order;
    }
  } else if (size) {
    const colors = p.variants
      .filter((v) => stockOf(v, size) > 0)
      .map((v) => v.color);
    text = colors.length
      ? `*${p.name}* in size ${size} is available in: ${colors.join(", ")}. Reply with a color to confirm.${order}`
      : `Sorry, size ${size} is out of stock.` +
        (allSizes.length ? ` Available sizes: ${allSizes.join(", ")}.` : "") +
        order;
  } else {
    const sizes = inStockSizes(colorV);
    if (sizes.length) {
      text = `*${p.name}* in ${color} is available in sizes: ${sizes.join(", ")}. Reply with your size.${order}`;
      photoColor = color;
    } else {
      text =
        `Sorry, ${color} is out of stock.` +
        (allColors.length
          ? ` Available colors: ${allColors.join(", ")}.`
          : "") +
        order;
    }
  }

  return [withPhoto(text, photoColor && imageFor(p, photoColor))];
}

function listReply(items, heading) {
  const top = [...items].sort((a, b) => b.sold - a.sold).slice(0, LIST_LIMIT);
  const lines = top.map((i) => `- ${i.name} ${formatKES(i.price)}`);
  return [
    `*${heading}*\n${lines.join("\n")}\n\nReply with a product name for sizes, colors and photos.` +
      (SITE ? `\nBrowse: ${SITE}` : ""),
  ];
}

async function showProduct(phone, id, text) {
  const p = await loadProduct(id);
  if (!p) return null;
  await remember(phone, id);
  const wants = parseWants(p, text);
  return wants.size || wants.color
    ? availabilityReply(p, wants)
    : detailsReply(p);
}

/**
 * Handles ads ("more info on this product"), product names, categories
 * ("jeans", "cargo shirts") and size/color follow-ups.
 * Returns an array of reply items (string, or { text, mediaUrl }), or null
 * if the message isn't about products.
 */
async function productReply(phone, text) {
  const items = await getCatalog();
  const t = ` ${words(text).map(stem).join(" ")} `;

  // 1) A product named in the message (longest name wins)
  const named = items
    .filter((i) => i.n && t.includes(i.n.phrase))
    .sort((a, b) => b.n.phrase.length - a.n.phrase.length)[0];
  if (named) return showProduct(phone, named.id, text);

  // 2) Follow-up about the product they were just looking at ("L", "black", "XL light blue")
  const ctxId = await recall(phone);
  if (ctxId) {
    const p = await loadProduct(ctxId);
    if (p) {
      const wants = parseWants(p, text);
      if (wants.size || wants.color) {
        await remember(phone, ctxId); // keep the 30 minutes rolling
        return availabilityReply(p, wants);
      }
    }
  }

  // 3) A category or subcategory ("jeans", "shirts")
  const bySub = items.filter((i) => i.s && t.includes(i.s.phrase));
  const byCat = items.filter((i) => i.c && t.includes(i.c.phrase));
  const group = bySub.length ? bySub : byCat;
  if (group.length === 1) return showProduct(phone, group[0].id, text);
  if (group.length > 1) {
    const label = bySub.length ? group[0].subcategory : group[0].category;
    return listReply(group, `Here's what we have in ${label}:`);
  }

  // 4) Loose keyword search over product names
  const tokens = words(text)
    .map(stem)
    .filter((w) => w.length >= 4 && !STOP.has(w));
  if (tokens.length) {
    const scored = items
      .map((i) => ({
        i,
        score: i.n ? tokens.filter((w) => i.n.words.has(w)).length : 0,
      }))
      .filter((x) => x.score > 0);
    if (scored.length) {
      const best = Math.max(...scored.map((x) => x.score));
      const top = scored.filter((x) => x.score === best).map((x) => x.i);
      if (top.length === 1) return showProduct(phone, top[0].id, text);
      return listReply(top, "Here's what we found:");
    }
  }

  // 5) Generic ad / "more info" message with no product named: ask which one
  if (INFO_INTENT.test(text)) {
    const cats = [
      ...new Set(items.map((i) => i.category || i.subcategory).filter(Boolean)),
    ].slice(0, 6);
    return [
      `Hi! Which product are you asking about? Send its name${cats.length ? `, or a category like ${cats.join(", ")}` : ""}.` +
        (SITE ? `\nBrowse: ${SITE}` : ""),
    ];
  }

  return null;
}

module.exports = { productReply };
