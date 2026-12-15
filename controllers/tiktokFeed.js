// routes/tiktokFeed.js
// Serves your products as a TikTok catalog CSV: one row per color + size (one SKU per row).

const express = require("express");
const Product = require("../models/product");

const router = express.Router();

const SITE_URL = process.env.SITE_URL || "https://ninetyone.co.ke";
const FEED_TOKEN = process.env.TIKTOK_FEED_TOKEN; // optional shared secret

const HEADERS = [
  "sku_id",
  "item_group_id",
  "title",
  "description",
  "availability",
  "condition",
  "price",
  "sale_price",
  "link",
  "image_link",
  "additional_image_link",
  "brand",
  "color",
  "size",
  "gender",
  "material",
  "google_product_category",
  "product_type",
];

const GENDER = { men: "male", women: "female", unisex: "unisex" };

// Quote every value and flatten newlines so commas/quotes never break the CSV
const esc = (v) =>
  `"${String(v ?? "")
    .replace(/"/g, '""')
    .replace(/\r?\n/g, " ")}"`;

const fmt = (amount, currency) =>
  `${Number(amount).toFixed(2)} ${currency || "KES"}`;

// Your schema has no description field, so build one from the product attributes
const describe = (p, color) =>
  [
    `${p.name} by ${p.brand} in ${color}.`,
    p.material && `Material: ${p.material}.`,
    p.fit && `${p.fit} fit.`,
    p.sleeve && `${p.sleeve} sleeve.`,
    p.occassion && `Style: ${p.occassion}.`,
  ]
    .filter(Boolean)
    .join(" ");

// Google's taxonomy (TikTok only reads the first three levels).
// Keys are your category/subcategory slugs. Add any categories you sell.
const GOOGLE_CATEGORY = {
  shirts: "Apparel & Accessories > Clothing > Shirts & Tops",
  "t-shirts": "Apparel & Accessories > Clothing > Shirts & Tops",
  tshirts: "Apparel & Accessories > Clothing > Shirts & Tops",
  polos: "Apparel & Accessories > Clothing > Shirts & Tops",
  jeans: "Apparel & Accessories > Clothing > Pants",
  trousers: "Apparel & Accessories > Clothing > Pants",
  pants: "Apparel & Accessories > Clothing > Pants",
  shorts: "Apparel & Accessories > Clothing > Shorts",
  jackets: "Apparel & Accessories > Clothing > Outerwear",
  hoodies: "Apparel & Accessories > Clothing > Outerwear",
  sweaters: "Apparel & Accessories > Clothing > Outerwear",
  shoes: "Apparel & Accessories > Shoes",
};
const DEFAULT_GOOGLE_CATEGORY = "Apparel & Accessories > Clothing";

const googleCategory = (p) =>
  GOOGLE_CATEGORY[p.subcategory?.slug] ||
  GOOGLE_CATEGORY[p.category?.slug] ||
  DEFAULT_GOOGLE_CATEGORY;

// Your own category path, max three levels, e.g. "Men > Shirts > Cargo"
const productType = (p) =>
  [p.sex, p.category?.name, p.subcategory?.name].filter(Boolean).join(" > ");

const rowsFor = (p) => {
  // TikTok: price = regular price, sale_price = discounted price
  const onSale = p.originalPrice && p.originalPrice > p.basePrice;
  const price = fmt(onSale ? p.originalPrice : p.basePrice, p.currency);
  const salePrice = onSale ? fmt(p.basePrice, p.currency) : "";
  const rows = [];

  for (const v of p.variants || []) {
    const imgs = (v.images || []).map((i) => i.url).filter(Boolean);
    if (!imgs.length) continue; // image_link is required, so skip variants without one

    for (const s of v.sizes || []) {
      rows.push(
        [
          s.sku, // sku_id (unique per color + size)
          p._id.toString(), // item_group_id (groups all variants)
          `${p.name} - ${v.color.name}`, // title
          describe(p, v.color.name), // description
          s.stock > 0 ? "in stock" : "out of stock",
          "new",
          price,
          salePrice,
          // Matches your product page pattern: https://ninetyone.co.ke/product/<slug>
          `${SITE_URL}/product/${p.slug}?color=${encodeURIComponent(v.color.name)}&size=${encodeURIComponent(s.size)}`,
          imgs[0],
          imgs.slice(1, 10).join(","),
          p.brand,
          v.color.name,
          s.size,
          GENDER[(p.sex || "").toLowerCase()] || "",
          p.material || "",
          googleCategory(p),
          productType(p),
        ]
          .map(esc)
          .join(","),
      );
    }
  }
  return rows;
};

router.get("/feeds/tiktok.csv", async (req, res) => {
  if (FEED_TOKEN && req.query.token !== FEED_TOKEN) {
    return res.status(401).send("Unauthorized");
  }

  try {
    const products = await Product.find({ isActive: true }).lean();
    const csv = [HEADERS.join(","), ...products.flatMap(rowsFor)].join("\n");

    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Cache-Control", "no-cache"); // always fresh stock when TikTok fetches
    res.send(csv);
  } catch (err) {
    console.error("TikTok feed error:", err);
    res.status(500).send("Feed generation failed");
  }
});

module.exports = router;
