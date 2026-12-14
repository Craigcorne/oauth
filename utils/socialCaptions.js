const MAX_META_IMAGES = 10; // Instagram carousel limit (Facebook uses the same cap)
const MAX_TIKTOK_IMAGES = 35; // TikTok photo post limit
const IG_CAPTION_LIMIT = 2200;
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

/* ─── Product helpers ─── */

const chunk = (arr, size) => {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

const productImages = (p) =>
  (p.variants || [])
    .flatMap((v) => (v.images || []).map((i) => i.url))
    .filter(Boolean);

// Variants that still have at least one size in stock
const liveVariants = (p) =>
  (p.variants || []).filter((v) => (v.sizes || []).some((s) => s.stock > 0));

const sizeRank = (s) => {
  const i = SIZE_ORDER.indexOf(String(s).toUpperCase());
  return i === -1 ? 100 : i;
};

const sizes = (p) =>
  [
    ...new Set(
      liveVariants(p).flatMap((v) =>
        (v.sizes || []).filter((s) => s.stock > 0).map((s) => s.size),
      ),
    ),
  ].sort(
    (a, b) =>
      sizeRank(a) - sizeRank(b) ||
      String(a).localeCompare(String(b), undefined, { numeric: true }),
  );

const money = (p) =>
  `${p.currency || "KES"} ${Number(p.basePrice || 0).toLocaleString("en-US")}`;

/* ─── Grouping: one carousel per subcategory ─── */

// Round-robin so every product gets its first image in before any gets a second
function pickImages(products, max) {
  const lists = products.map(productImages);
  const out = [];
  for (let round = 0; out.length < max; round++) {
    let added = false;
    for (const list of lists) {
      if (round < list.length && out.length < max) {
        out.push(list[round]);
        added = true;
      }
    }
    if (!added) break;
  }
  return out;
}

function groupProducts(products, maxImages) {
  const byKey = new Map();
  for (const p of products) {
    const key = String(p.subcategory?._id || p.category?._id || "other");
    if (!byKey.has(key)) {
      byKey.set(key, {
        name: p.subcategory?.name || p.category?.name || "New arrivals",
        products: [],
      });
    }
    byKey.get(key).products.push(p);
  }

  const groups = [];
  for (const g of byKey.values()) {
    const parts = chunk(g.products, maxImages);
    parts.forEach((items, i) =>
      groups.push({
        name: g.name,
        label:
          parts.length > 1 ? `${g.name} (${i + 1}/${parts.length})` : g.name,
        products: items,
        images: pickImages(items, maxImages),
      }),
    );
  }
  return groups;
}

/* ─── Store details shown at the bottom of Facebook + Instagram captions ───
   Override with env vars (STORE_ADDRESS, STORE_PHONE, STORE_DELIVERY_NOTE) or edit
   the defaults. Set one to an empty string to hide that line. */

const envOr = (key, fallback) =>
  process.env[key] !== undefined ? process.env[key] : fallback;

const store = () => ({
  address: envOr(
    "STORE_ADDRESS",
    "Hison plaza, biashara street 2nd floor shop 203,",
  ),
  phone: envOr("STORE_PHONE", "0112866754"),
  delivery: envOr("STORE_DELIVERY_NOTE", "Delivery done countrywide"),
});

/* ─── Captions ─── */

const priceText = (p) => {
  const cur = !p.currency || p.currency === "KES" ? "ksh" : p.currency;
  return `${Number(p.basePrice || 0)} ${cur}`;
};

// Quality Linen Pants
// Sizes : 30,32,34,36,38
// Price : 3000 ksh
function productBlock(p) {
  const sz = sizes(p);
  return [
    p.name,
    sz.length && `Sizes : ${sz.join(",")}`,
    `Price : ${priceText(p)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function storeFooter() {
  const s = store();
  const lines = [
    s.address && `📍${s.address}`,
    s.phone && `📞 ${s.phone}`,
    s.delivery && `🚚 ${s.delivery}`,
  ].filter(Boolean);
  return lines.length ? ["Visit us today;", ...lines].join("\n") : "";
}

// Facebook + Instagram: one block per product, then the store footer once
function metaCaption(group, { intro = "" }) {
  return [
    intro.trim(),
    group.products.map(productBlock).join("\n\n"),
    storeFooter(),
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, IG_CAPTION_LIMIT);
}

// TikTok: short and punchy. Edited in the app before posting.
function tiktokCaption(group, { intro = "" }) {
  const title = `${group.label} just dropped`.slice(0, 90);
  const lines = group.products.map((p) => `${p.name} - ${money(p)}`).join("\n");
  const description = [intro.trim(), lines]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 4000);
  return { title, description, text: `${title}\n\n${description}` };
}

module.exports = {
  MAX_META_IMAGES,
  MAX_TIKTOK_IMAGES,
  productImages,
  groupProducts,
  metaCaption,
  tiktokCaption,
};
