const mongoose = require("mongoose");
const Product = require("../models/product"); // <-- adjust to your Product model path

const SITE = (process.env.SITE_URL || "https://www.ninetyone.co.ke").replace(
  /\/$/,
  "",
);
const productUrl = (p) => (SITE ? `${SITE}/product/${p.slug}` : ""); // <-- adjust to your product page route
const CATALOGUE_URL = "https://ninetyone.co.ke/all-products?division=men";

const CATALOG_TTL_MS = 5 * 60 * 1000; // product list (names/categories) refreshed every 5 min
const CONTEXT_TTL_MS = 30 * 60 * 1000; // remember the product a customer is looking at for 30 min
const MAX_COLOR_PHOTOS = 6; // max color photos sent when someone opens a product
const CARD_LIMIT = 4; // how many product cards (photo + price + sizes) to send for a category
const MAX_CARD_COLOR_PHOTOS = 3; // max color photos per product in a category / search listing
const MAX_PICKS = 3; // max categories answered from one message ("1 and 2", "jeans and shirts")
const MAX_SIZE_PHOTOS = 100; // safety cap when sending ALL products for the chosen size(s)

const formatKES = (n) => `KES ${Number(n || 0).toLocaleString("en-KE")}`;

// ── What is each customer doing right now? ──────────────────────────────────
// Stored in MongoDB (not in memory) because serverless instances don't share memory:
// the customer's "L" or "2" must still work if a different instance handles it.
const ChatContext =
  mongoose.models.ChatContext ||
  mongoose.model(
    "ChatContext",
    new mongoose.Schema({
      phone: { type: String, unique: true, index: true },
      productId: String, // the product they're looking at (for "L", "black"...)
      awaiting: String, // "category" / "subcategory" / "size" while we wait for a pick, "moresize" after sending sizes
      options: [String], // the categories/subcategories/sizes we offered, in order
      parent: String, // the category a subcategory menu belongs to
      sizeContext: String, // "category|subcategory" while we wait for a size
      menuOptions: [String], // the category menu we already sent: kept for the whole chat so it is never re-sent on its own, and its numbers keep working
      updatedAt: { type: Date, default: Date.now, expires: 1800 }, // MongoDB auto-deletes after 30 min
    }),
  );

// Customers who texted STOP. Kept in its own collection (no TTL) so an opt-out
// survives until they text START — even weeks later.
const ChatOptOut =
  mongoose.models.ChatOptOut ||
  mongoose.model(
    "ChatOptOut",
    new mongoose.Schema({
      phone: { type: String, unique: true, index: true },
      updatedAt: { type: Date, default: Date.now },
    }),
  );

async function saveState(phone, fields) {
  try {
    await ChatContext.updateOne(
      { phone },
      { $set: { ...fields, updatedAt: new Date() } },
      { upsert: true },
    );
  } catch (err) {
    console.error("[products] could not save context:", err.message);
  }
}

const remember = (phone, productId) =>
  saveState(phone, { productId, awaiting: null, options: [] });
const settle = (phone) => saveState(phone, { awaiting: null, options: [] });
const askCategory = (phone, options) =>
  saveState(phone, {
    productId: null,
    awaiting: "category",
    options,
    parent: null,
    menuOptions: options, // remember the menu went out (see productReply)
  });

// Waiting for a subcategory pick inside a chosen category (e.g. T-Shirts -> Graphic / Plain)
const askSubCategory = (phone, parent, options) =>
  saveState(phone, {
    productId: null,
    awaiting: "subcategory",
    parent,
    options,
  });

async function getState(phone) {
  try {
    const doc = await ChatContext.findOne({ phone }).lean();
    if (doc && Date.now() - new Date(doc.updatedAt).getTime() < CONTEXT_TTL_MS)
      return doc;
  } catch (err) {
    console.error("[products] could not read context:", err.message);
  }
  return null;
}

// ── Opt-out (STOP / START) ──────────────────────────────────────────────────
async function optOut(phone) {
  try {
    await ChatOptOut.updateOne(
      { phone },
      { $set: { phone, updatedAt: new Date() } },
      { upsert: true },
    );
    await ChatContext.deleteOne({ phone });
  } catch (err) {
    console.error("[products] opt-out failed:", err.message);
  }
}

async function isOptedOut(phone) {
  try {
    return !!(await ChatOptOut.findOne({ phone }).lean());
  } catch (err) {
    console.error("[products] could not read opt-out:", err.message);
    return false;
  }
}

async function clearOptOut(phone) {
  try {
    await ChatOptOut.deleteOne({ phone });
  } catch (err) {
    console.error("[products] could not clear opt-out:", err.message);
  }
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

// "What do you sell?" / "send me your catalog"
const CATALOG_INTENT =
  /\b(catalog|catalogue|products|collection|collections|what do you (sell|have)|what you (sell|have)|bidhaa|orodha|categories|category|price list|menu|browse)\b/i;
// "all", used on its own after the category menu, or with a catalog request ("all products")
const ALL_WORD = /\b(all|everything|yote)\b/i;
// Just "all": the menu says "reply ALL to see every product", which keeps working once the menu has been sent
const BARE_ALL = /^\s*(all|everything|yote)\s*[.!]*\s*$/i;

// ── Customer-service commands ───────────────────────────────────────────────
// STOP on its own line: unsubscribe. Anchored so "please stop making it tight" never triggers it.
const STOP_INTENT = /^\s*(stop|unsubscribe|cancel|quit)\s*[.!]*\s*$/i;
// START / MENU: bring the customer back and show the menu
const START_INTENT =
  /^\s*(start|begin|menu|catalog|catalogue|categories)\s*[.!]*\s*$/i;
// Plain greetings route to the menu too — feels like a real customer-service line
const GREETING_INTENT =
  /^\s*(hi|hello|hey|habari|mambo|sasa|good (morning|afternoon|evening))\s*[.!]*\s*$/i;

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
// In-stock colors that have their own photo. Black and white come first so the cap never drops them.
function photoVariants(p, size) {
  const rank = (v) =>
    ({ black: 0, white: 1 })[v.color.trim().toLowerCase()] ?? 2;
  return p.variants
    .filter(
      (v) => v.image && (size ? stockOf(v, size) > 0 : inStockSizes(v).length),
    )
    .sort((a, b) => rank(a) - rank(b));
}

const colorCaption = (p, v) =>
  `*${p.name}*${p.brand ? ` (${p.brand})` : ""} - ${v.color}\n` +
  formatKES(p.price) +
  (p.originalPrice > p.price ? ` (was ${formatKES(p.originalPrice)})` : "") +
  `\n*Sizes:* ${inStockSizes(v).join(", ")}`;

function detailsReply(p) {
  const { colors, sizes } = stockSummary(p);
  const link = productUrl(p);

  if (!colors.length) {
    return [
      `${priceLine(p)}\nSorry, this is currently out of stock.${SITE ? `\nSee similar: ${SITE}` : ""}`,
    ];
  }

  const first = p.variants.find((v) => inStockSizes(v).length);
  const hint =
    `Reply with a size and color to check stock, e.g. "${inStockSizes(first)[0]} ${first.color}".` +
    (link ? `\n\nOrder: ${link}` : "");

  // Only colors that still have stock, and that have a photo
  const inStock = p.variants.filter((v) => inStockSizes(v).length);
  const withPhoto_ = inStock.filter((v) => v.image).slice(0, MAX_COLOR_PHOTOS);

  // One photo (or none): a single message with everything in it
  if (withPhoto_.length <= 1) {
    const text = `${priceLine(p)}\n\n*Colors:* ${colors.join(", ")}\n*Sizes:* ${sizes.join(", ")}\n\n${hint}`;
    return [withPhoto(text, withPhoto_[0]?.image || imageFor(p))];
  }

  // Several colors: one photo per available color, each captioned with its own sizes
  const price =
    formatKES(p.price) +
    (p.originalPrice > p.price ? ` (was ${formatKES(p.originalPrice)})` : "");
  const photos = withPhoto_.map((v) => ({
    text: `*${p.name}*${p.brand ? ` (${p.brand})` : ""} - ${v.color}\n${price}\n*Sizes:* ${inStockSizes(v).join(", ")}`,
    mediaUrl: v.image,
  }));

  // Colors without a photo (or beyond the cap) are listed in the closing message
  const shown = new Set(withPhoto_.map((v) => v.color));
  const others = inStock.filter((v) => !shown.has(v.color));
  const othersText = others.length
    ? `Also available: ${others.map((v) => `${v.color} (${inStockSizes(v).join(", ")})`).join("; ")}\n\n`
    : "";

  return [...photos, `${othersText}${hint}`];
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

    // One photo for each color available in this size
    const photos = photoVariants(p, size).slice(0, MAX_COLOR_PHOTOS);
    if (photos.length > 1) {
      return [
        ...photos.map((v) => ({
          text: `*${p.name}* - ${v.color}, size ${size}`,
          mediaUrl: v.image,
        })),
        text,
      ];
    }
    if (photos.length === 1) return [withPhoto(text, photos[0].image)];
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

// One product as a card: price, sizes and colors that are actually in stock
function cardText(p) {
  const { colors, sizes } = stockSummary(p);
  const link = productUrl(p);
  if (!colors.length) return `${priceLine(p)}\nOut of stock right now.`;
  return (
    `${priceLine(p)}\n*Sizes:* ${sizes.join(", ")}\n*Colors:* ${colors.join(", ")}` +
    (link ? `\n${link}` : "")
  );
}

// A category / search with several matches: one photo for each color of each product.
// `limit` = how many products to show; `hint` = whether to add the closing "how to check a size" line.
async function cardsReply(
  items,
  heading,
  { limit = CARD_LIMIT, hint: showHint = true } = {},
) {
  const candidates = [...items]
    .sort((a, b) => b.sold - a.sold)
    .slice(0, limit * 2);
  const loaded = (
    await Promise.all(candidates.map((i) => loadProduct(i.id)))
  ).filter(Boolean);

  // Products with stock first, best sellers first within each group
  const hasStock = (p) => stockSummary(p).colors.length > 0;
  const products = loaded
    .map((p, idx) => ({ p, idx }))
    .sort((a, b) => hasStock(b.p) - hasStock(a.p) || a.idx - b.idx)
    .slice(0, limit)
    .map((x) => x.p);

  if (!products.length) return null;

  const cards = products.flatMap((p) => {
    const photos = photoVariants(p).slice(0, MAX_CARD_COLOR_PHOTOS);

    // One color photo (or none): a single card, as before
    if (photos.length <= 1) {
      return [{ text: cardText(p), mediaUrl: photos[0]?.image || imageFor(p) }];
    }

    const perColor = photos.map((v) => ({
      text: colorCaption(p, v),
      mediaUrl: v.image,
    }));

    // Colors without a photo (or beyond the cap), then the link, go on the last photo
    const shown = new Set(photos.map((v) => v.color));
    const others = stockSummary(p).colors.filter((c) => !shown.has(c));
    const last = perColor[perColor.length - 1];
    if (others.length) last.text += `\nAlso available: ${others.join(", ")}`;
    const link = productUrl(p);
    if (link) last.text += `\n${link}`;
    return perColor;
  });

  // Closing hint on the last card: how to check a specific size
  if (showHint) {
    const lead = products.find(hasStock);
    let hint = "";
    if (lead) {
      const v = lead.variants.find((x) => inStockSizes(x).length);
      hint = `\n\nReply with a product name and your size to check stock, e.g. "${lead.name} ${inStockSizes(v)[0]}".\nReply *MENU* for the category list or *STOP* to unsubscribe.`;
    }
    if (items.length > products.length && SITE) hint += `\nSee all: ${SITE}`;
    cards[cards.length - 1].text += hint;
  }

  return [`*${heading}*`, ...cards.map((c) => withPhoto(c.text, c.mediaUrl))];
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

const categoryOf = (i) => i.category || i.subcategory;

// "Pick a category" menu. The customer can answer with a number, a name, or ALL.
async function menuReply(phone, items, intro) {
  const map = new Map();
  for (const i of items) {
    const c = categoryOf(i);
    if (!c) continue;
    const e = map.get(c) || { name: c, count: 0, sold: 0 };
    e.count += 1;
    e.sold += i.sold;
    map.set(c, e);
  }
  const cats = [...map.values()].sort((a, b) => b.sold - a.sold).slice(0, 10);
  if (!cats.length) return null;

  await askCategory(
    phone,
    cats.map((c) => c.name),
  );
  const lines = cats.map((c, n) => `${n + 1}. ${c.name} `);
  return [
    `${intro}\n\n${lines.join("\n")}\n\nReply with a number or category name (you can pick more than one, e.g. "1 and 2" or "jeans and shirts"), or *ALL* to see every product.` +
      (SITE ? `\nBrowse: ${SITE}` : "") +
      `\n\n_Type STOP anytime to STOP._`,
  ];
}

// Fallback list used when there are no categories to build a menu from:
// every product in stock (name, price, sizes), split into several messages if long.
async function allProductsReply(phone, items, heading) {
  await settle(phone);

  const ids = new Set(items.map((i) => i.id));
  const docs = await Product.find({ isActive: true })
    .select("name basePrice sold category.name subcategory.name variants.sizes")
    .lean();

  const rows = docs
    .filter((d) => ids.has(String(d._id)))
    .map((d) => {
      const sizes = new Set();
      for (const v of d.variants || []) {
        for (const s of v.sizes || [])
          if (Number(s.stock) > 0) sizes.add(String(s.size).toUpperCase());
      }
      return {
        name: d.name,
        price: d.basePrice,
        sold: d.sold || 0,
        cat: d.category?.name || d.subcategory?.name || "Other",
        sizes: sortSizes([...sizes]),
      };
    })
    .filter((r) => r.sizes.length) // in stock only
    .sort((a, b) => b.sold - a.sold);

  if (!rows.length) return null;

  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.cat)) groups.set(r.cat, []);
    groups.get(r.cat).push(r);
  }

  // WhatsApp allows 4,096 characters per message; stay well under
  const chunks = [];
  let cur = `*${heading}* (${rows.length} in stock)`;
  const push = (line) => {
    if (cur && (cur + "\n" + line).length > 3500) {
      chunks.push(cur);
      cur = "";
    }
    cur = cur ? `${cur}\n${line}` : line;
  };

  for (const [cat, list] of groups) {
    push(`\n*${cat}*`);
    list.forEach((r) =>
      push(`- ${r.name} - ${formatKES(r.price)} (${r.sizes.join(", ")})`),
    );
  }
  cur +=
    `\n\nReply with a product name to get its photo, sizes and colors.` +
    (SITE ? `\nBrowse: ${SITE}` : "") +
    `\nReply *MENU* for categories or *STOP* to stop`;
  chunks.push(cur.trim());
  return chunks;
}

// A category that contains several subcategories: ask which subcategory first.
// Product images only go out after the customer picks one. Returns null when
// the category has a single subcategory (or none) — caller asks for the size instead.
async function subcategoryMenuReply(phone, group, label) {
  const map = new Map();
  for (const i of group) {
    if (!i.subcategory) continue;
    const e = map.get(i.subcategory) || {
      name: i.subcategory,
      count: 0,
      sold: 0,
    };
    e.count += 1;
    e.sold += i.sold;
    map.set(i.subcategory, e);
  }
  const subs = [...map.values()].sort((a, b) => b.sold - a.sold);
  if (subs.length < 2) return null;

  await askSubCategory(
    phone,
    label,
    subs.map((s) => s.name),
  );
  const lines = subs.map((s, n) => `${n + 1}. ${s.name} (${s.count})`);
  return [
    `*${label}* — which one would you like?\n\n${lines.join("\n")}\n\nReply with a number or a name (you can pick more than one, e.g. "1 and 2").`,
  ];
}

// ── Size-first flow ─────────────────────────────────────────────────────────
// Every size that actually has stock in this subcategory (aggregated, so a size
// only appears if some variant has it in stock — no "ghost" sizes).
async function inStockSizesFor(category, subcategory) {
  const match = { isActive: true, "subcategory.name": subcategory };
  if (category) match["category.name"] = category;
  try {
    const rows = await Product.aggregate([
      { $match: match },
      { $unwind: "$variants" },
      { $unwind: "$variants.sizes" },
      { $match: { "variants.sizes.stock": { $gt: 0 } } },
      { $group: { _id: "$variants.sizes.size" } },
    ]);
    return sortSizes(
      rows.map((r) => String(r._id).toUpperCase()).filter(Boolean),
    );
  } catch (err) {
    console.error("[products] size aggregation failed:", err.message);
    return [];
  }
}

const canonSize = (s) =>
  String(s)
    .toUpperCase()
    .replace(/^XXXL$/, "3XL")
    .replace(/^2XL$/, "XXL");

// Words that can sit around the sizes: "can I get M and L please"
const SIZE_FILLER =
  /^(and|na|or|plus|also|too|both|add|send|me|i|want|need|can|get|do|you|have|the|in|size|sizes|please|pls)$/;

// "M and L", "m, xl", "1 and 2", "30 32" -> { picked, missing }.
// Returns null when the message isn't a size answer.
// `allowNumbers`: a number may mean its position in the size list we just sent.
function parseSizes(text, options, allowNumbers) {
  if (/\ball\s+(the\s+)?sizes\b/i.test(text))
    return { picked: options, missing: [] };

  const tokens = text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/\bextra[\s-]*small\b/g, "xs")
    .replace(/\bextra[\s-]*large\b/g, "xl")
    .replace(/\bsmall\b/g, "s")
    .replace(/\bmedium\b/g, "m")
    .replace(/\blarge\b/g, "l")
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !SIZE_FILLER.test(w));
  if (!tokens.length) return null;

  const picked = new Set();
  const missing = [];
  for (const token of tokens) {
    const size = canonSize(token);
    const match = options.find((o) => canonSize(o) === size);
    const n = /^\d+$/.test(token) ? Number(token) : null;

    if (match) picked.add(match);
    else if (allowNumbers && n >= 1 && n <= options.length)
      picked.add(options[n - 1]);
    else if (/^(x{0,3}s|x{0,3}l|m|[2-5]xl|[2-5]\d)$/.test(token))
      missing.push(size);
    else return null;
  }
  return { picked: [...picked], missing };
}

// Subcategory picked -> don't send products yet. Ask which size(s) they need.
async function askSizeReply(phone, category, subcategory) {
  const sizes = await inStockSizesFor(category, subcategory);
  if (!sizes.length) {
    await settle(phone);
    return [
      `New *${subcategory}* items are restocking soon — they sell out fast! Reply *MENU* to browse other categories.`,
    ];
  }
  await saveState(phone, {
    productId: null,
    awaiting: "size",
    options: sizes, // the customer can reply with sizes or their numbers
    parent: category || "",
    sizeContext: `${category || ""}|${subcategory}`,
  });
  const lines = sizes.map((s, n) => `${n + 1}. ${s}`).join("\n");
  const example = sizes.slice(0, 2).join(" and ");
  return [
    `*${subcategory}* — what size(s) do you need?\n\n${lines}\n\nReply with one or more sizes (or their numbers), e.g. "${example}", and I'll send everything we have.\nSend *MENU* to go back.`,
  ];
}

// Size(s) given -> send ALL products in this subcategory available in any of them:
// every in-stock colour photo once, best sellers first, out-of-stock colours skipped.
async function productsWithSizeReply(category, subcategory, sizes) {
  const wanted = sizes.map((s) => String(s).toUpperCase());
  const hasWanted = (v) => wanted.some((s) => stockOf(v, s) > 0);
  const label = `size ${wanted.join(", ")}`;
  const q = {
    isActive: true,
    "subcategory.name": subcategory,
    "variants.sizes.stock": { $gt: 0 },
  };
  if (category) q["category.name"] = category;

  const docs = await Product.find(q)
    .select("name slug brand basePrice originalPrice sold variants")
    .sort({ sold: -1 })
    .lean();

  const products = docs
    .map((d) => ({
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
    }))
    .filter((p) => p.variants.some(hasWanted));

  if (!products.length) {
    return [
      `Sorry, nothing in *${subcategory}* in ${label} right now — it sells out fast! Reply *MENU* to see other categories.`,
    ];
  }

  const cards = products.flatMap((p) => {
    const shots = photoVariants(p).filter(hasWanted);
    // No photo: still list the product, as text
    return shots.length
      ? shots.map((v) => ({ text: colorCaption(p, v), mediaUrl: v.image }))
      : [{ text: cardText(p) }];
  });

  const shown = cards.slice(0, MAX_SIZE_PHOTOS);
  shown[shown.length - 1].text +=
    `\n\nWant another size too? Just send it. Reply *MENU* for categories or *STOP* to stop.` +
    (cards.length > shown.length ? `\nSee the rest: ${CATALOGUE_URL}` : "");

  return [
    `*${subcategory} — ${label}* (${products.length} ${products.length === 1 ? "product" : "products"} in stock)`,
    ...shown.map((c) => withPhoto(c.text, c.mediaUrl)),
  ];
}

// A category (or search) with one or more products
async function categoryReply(
  phone,
  group,
  label,
  { text = "", parent = null } = {},
) {
  if (group.length === 1) return showProduct(phone, group[0].id, text);
  // Several subcategories? Ask which one first — product images only after that pick.
  const subMenu = await subcategoryMenuReply(phone, group, label);
  if (subMenu) return subMenu;
  // Otherwise ask which size(s) they need. `label` may be a category name,
  // so use the subcategory's own name when there is one.
  const sub = group.find((i) => i.subcategory)?.subcategory || label;
  return askSizeReply(phone, parent, sub);
}

// ── Multiple picks ("1 and 2", "1,2", "jeans and shirts") ───────────────────
// "1 and 2", "1,2", "1 & 3", "1 na 2", "1 2", "2." -> [1, 2]
function parsePicks(text) {
  const cleaned = text
    .toLowerCase()
    .replace(/\b(and|na)\b|[,&+]/g, " ")
    .trim();
  if (!/^\d{1,2}(?:\s+\d{1,2})*\s*[.)]?$/.test(cleaned)) return null;
  return [...new Set(cleaned.match(/\d{1,2}/g).map(Number))];
}

// Every category/subcategory named in the message. "jeans and shirts" -> 2 groups.
// The longest name wins, so "t shirts" doesn't also trigger "shirts".
function matchedGroups(items, t) {
  const collect = (key, pkey) => {
    const m = new Map();
    for (const i of items) {
      if (!i[pkey] || !t.includes(i[pkey].phrase)) continue;
      const g = m.get(i[key]) || {
        name: i[key],
        phrase: i[pkey].phrase,
        items: [],
      };
      g.items.push(i);
      m.set(i[key], g);
    }
    return [...m.values()];
  };
  let groups = collect("subcategory", "s");
  if (!groups.length) groups = collect("category", "c");
  return groups.filter(
    (g) =>
      !groups.some(
        (o) => o !== g && o.phrase !== g.phrase && o.phrase.includes(g.phrase),
      ),
  );
}

// Answer several categories in one go, in order
async function multiReply(phone, picks, { text = "", parent = null } = {}) {
  const out = [];
  for (const { name, group } of picks) {
    const r = await categoryReply(phone, group, name, { text, parent });
    if (r) out.push(...[].concat(r));
  }
  return out.length ? out : null;
}

/**
 * Customer-service style handler:
 *   - MENU / greeting          -> numbered category menu
 *   - "3" or "jeans"           -> both pick a category (number OR name)
 *   - category pick            -> subcategory menu (if several) -> ASK FOR SIZE(S)
 *   - size answer(s)           -> ALL products in that subcategory in those sizes
 *   - another size afterwards  -> ALL products in that size too
 *   - ALL / "all products"     -> link to the online catalogue
 *   - product name, sizes      -> details / stock checks (as before)
 *   - STOP                     -> unsubscribe (bot goes silent until START)
 *   - START / MENU             -> resubscribe + show the menu
 *   - the menu goes out ONCE per chat (first greeting / ad click / unmatched
 *     message). After that it is only sent when the customer asks for it
 *     (MENU, "catalog", "what do you sell?"); anything we can't answer gets no
 *     reply, so a person can follow up.
 * Returns an array of reply items (string, or { text, mediaUrl }), or null
 * if the message isn't about products.
 */
async function productReply(phone, text) {
  // 0) STOP: unsubscribe. Works from ANY state, even if the 30-min context expired.
  if (STOP_INTENT.test(text)) {
    await optOut(phone);
    return [
      "You have been unsubscribed \u2705 You won't receive any more messages from us.\n\nReply *START* anytime to see the menu again.",
    ];
  }

  // Opted out: stay completely silent unless they text START / a greeting.
  // (Returning null means your webhook should send nothing.)
  const optedOut = await isOptedOut(phone);
  if (optedOut && !(START_INTENT.test(text) || GREETING_INTENT.test(text))) {
    return null;
  }
  if (optedOut) await clearOptOut(phone); // they came back — resubscribe

  const items = await getCatalog();
  const t = ` ${words(text).map(stem).join(" ")} `;
  const state = await getState(phone);

  // Has this customer already been sent the category menu in this chat? If so we
  // never push it again on our own: it only goes out again when they ask for it.
  const menuSent = !!state?.menuOptions?.length;

  // 1) MENU / START on its own = the customer asked for the menu: always send it.
  //    A plain greeting gets the menu too, but only if they haven't seen it yet.
  const askedForMenu = START_INTENT.test(text);
  if (askedForMenu || GREETING_INTENT.test(text)) {
    if (menuSent && !askedForMenu) return null;
    return (
      (await menuReply(
        phone,
        items,
        "Welcome to Ninety One! Here's what we have:",
      )) || allProductsReply(phone, items, "Everything we have")
    );
  }

  // 1b) We asked for size(s), or just sent some and they may want more.
  //     Runs before everything else so a size ("M", "30", "2") is never mistaken
  //     for a product name or a menu number.
  const sizing = state?.awaiting === "size";
  if ((sizing || state?.awaiting === "moresize") && state.sizeContext) {
    const sep = state.sizeContext.indexOf("|");
    const category = state.sizeContext.slice(0, sep) || null;
    const subcategory = state.sizeContext.slice(sep + 1);
    const sizes = (state.options || []).map(String);
    // After sending, plain numbers go back to meaning menu picks
    const wanted = parseSizes(text, sizes, sizing);

    if (wanted?.picked.length) {
      await saveState(phone, { awaiting: "moresize" });
      const out = await productsWithSizeReply(
        category,
        subcategory,
        wanted.picked,
      );
      if (wanted.missing.length) {
        out.unshift(
          `Size ${wanted.missing.join(", ")} isn't available in *${subcategory}* right now.`,
        );
      }
      return out;
    }

    const somethingElse =
      ALL_WORD.test(text) ||
      CATALOG_INTENT.test(text) ||
      matchedGroups(items, t).length > 0 ||
      items.some((i) => i.n && t.includes(i.n.phrase));

    // An unavailable size, or an unclear answer to our question: ask again
    if (wanted || (sizing && !somethingElse)) {
      await saveState(phone, { awaiting: "size" });
      const lines = sizes.map((s, n) => `${n + 1}. ${s}`).join("\n");
      return [
        `Sorry, *${text.trim()}* isn't an available size in *${subcategory}* right now.\n\n${lines}\n\nReply with your size(s) or their numbers, or send *MENU* to go back.`,
      ];
    }
  }

  // 2) A product named in the message (longest name wins) — only answered
  //    during an active session (customer selected from the menu recently).
  //    Cold product names fall through to the menu; no products are sent.
  const named = items
    .filter((i) => i.n && t.includes(i.n.phrase))
    .sort((a, b) => b.n.phrase.length - a.n.phrase.length)[0];
  if (named && state) return showProduct(phone, named.id, text);

  // 3) Follow-up about the product they were just looking at ("L", "black", "XL light blue")
  if (state?.productId) {
    const p = await loadProduct(state.productId);
    if (p) {
      const wants = parseWants(p, text);
      if (wants.size || wants.color) {
        await remember(phone, state.productId); // keep the 30 minutes rolling
        return availabilityReply(p, wants);
      }
    }
  }

  // 4) They typed one or more numbers ("2", "1 and 2", "1,2"): pick from the menu.
  //    Works whenever a menu is on screen; if none is, show the menu first so they
  //    can see what each number means.
  const nums = parsePicks(text);
  if (nums?.length) {
    // Numbers answer whichever menu is on screen: the subcategory list if that's
    // what we just asked, otherwise the category menu sent earlier (still valid
    // after product cards have been shown, so we never need to re-send it).
    const onSub =
      state?.awaiting === "subcategory" && state.options?.length > 0;
    const options = onSub
      ? state.options
      : state?.menuOptions?.length
        ? state.menuOptions
        : null;

    // No menu sent yet in this chat: show it so the numbers mean something
    if (!options) {
      return menuReply(
        phone,
        items,
        'Here\'s what we have — reply with a number (or a name like "jeans") to pick:',
      );
    }

    const picks = nums
      .slice(0, MAX_PICKS)
      .map((n) => options[n - 1])
      .filter(Boolean)
      .map((name) => ({
        name,
        parent: onSub ? state.parent || null : null,
        group: onSub
          ? items.filter(
              (i) =>
                i.subcategory === name &&
                (!state.parent || i.category === state.parent),
            )
          : items.filter((i) => categoryOf(i) === name),
      }))
      .filter((p) => p.group.length);

    if (picks.length) {
      return multiReply(phone, picks, { parent: picks[0].parent });
    }

    // Number outside the list: point back to the menu instead of re-sending it
    return [
      `Please reply with a number from 1 to ${options.length}, or type *MENU* to see the category list again.`,
    ];
  }

  // 5) One or more categories named in the message ("jeans", "jeans and shirts", "all shirts")
  const wantsAll = ALL_WORD.test(text);
  const groups = matchedGroups(items, t).slice(0, MAX_PICKS);
  if (groups.length) {
    return multiReply(
      phone,
      groups.map((g) => ({ name: g.name, group: g.items })),
      { text },
    );
  }

  // 6) "ALL" (after the menu, or "all products") -> catalogue link. "What do you sell?" -> menu.
  const catalogIntent = CATALOG_INTENT.test(text);
  if (
    wantsAll &&
    (catalogIntent ||
      ["category", "subcategory", "size"].includes(state?.awaiting) ||
      (menuSent && BARE_ALL.test(text)))
  ) {
    await settle(phone);
    return [`Here's our full catalogue 🛍️\n${CATALOGUE_URL}`];
  }
  if (catalogIntent) {
    return (
      (await menuReply(phone, items, "Here's what we have:")) ||
      allProductsReply(phone, items, "Everything we have")
    );
  }

  // 7) Loose keyword search removed on purpose: products are ONLY sent after
  //    the customer selects from the menu (a number, or a category name).
  //    Unmatched text falls through to the menu / silence below.

  // From here on the only thing left to do is send the category menu unprompted.
  // If the customer already has it, stay quiet (a person follows up on anything we
  // couldn't answer). They can type MENU whenever they want it again.
  if (menuSent) return null;

  // 8) Generic ad / "more info" message with no product named: let them pick a category
  if (INFO_INTENT.test(text)) {
    return menuReply(
      phone,
      items,
      "Hi! Which product are you asking about? Send its name, or pick a category:",
    );
  }

  // 9) Nothing matched at all and they haven't seen the menu yet: show it (once)
  return menuReply(
    phone,
    items,
    'I can help you find products. Pick a category below, or send a product name (e.g. "jeans"):',
  );
}

module.exports = { productReply };
