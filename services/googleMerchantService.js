const { GoogleAuth } = require("google-auth-library");

const BASE = "https://merchantapi.googleapis.com/products/v1";
const ACCOUNT = process.env.GOOGLE_MERCHANT_ACCOUNT_ID;
const DATA_SOURCE_ID = process.env.GOOGLE_MERCHANT_DATA_SOURCE_ID;
const LANG = process.env.GOOGLE_CONTENT_LANGUAGE || "en";
const FEED_LABEL = process.env.GOOGLE_FEED_LABEL || "KE";
const SITE_URL = process.env.SITE_URL || "";
const CURRENCY_DEFAULT = "KES";
const BATCH_SIZE = 10;

const auth = new GoogleAuth({
  credentials: {
    client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    private_key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
  },
  scopes: ["https://www.googleapis.com/auth/content"],
});

const dataSourceName = `accounts/${ACCOUNT}/dataSources/${DATA_SOURCE_ID}`;
const productInputName = (offerId) =>
  `accounts/${ACCOUNT}/productInputs/${LANG}~${FEED_LABEL}~${encodeURIComponent(offerId)}`;

const toMicros = (p) => String(Math.round(Number(p) * 1_000_000));

async function call(method, url, params, data) {
  const client = await auth.getClient();
  const res = await client.request({ method, url, params, data });
  return res.data;
}

const is404 = (err) =>
  err?.response?.status === 404 ||
  err?.status === 404 ||
  String(err?.code) === "404";

// run promises in small batches so a product with many offers doesn't flood the API
async function settleInBatches(items, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    out.push(
      ...(await Promise.allSettled(items.slice(i, i + BATCH_SIZE).map(fn))),
    );
  }
  return out;
}

function logFailures(results, offers, label, slug) {
  results.forEach((r, i) => {
    if (r.status === "rejected") {
      console.error(
        `⚠️ Merchant ${label} failed for ${slug} offer ${offers[i].offerId}:`,
        r.reason?.response?.data || r.reason?.message,
      );
    }
  });
}

/* ─── schema helpers ─── */

const GENDER_MAP = {
  men: "MALE",
  man: "MALE",
  male: "MALE",
  women: "FEMALE",
  woman: "FEMALE",
  female: "FEMALE",
  unisex: "UNISEX",
};

function buildDescription(p) {
  if (p.description) return p.description;
  const parts = [
    [p.brand, p.name].filter(Boolean).join(" "),
    p.sex ? `${p.sex}'s` : null,
    p.material,
    p.fit ? `${p.fit} fit` : null,
    p.sleeve ? `${p.sleeve} sleeve` : null,
    p.occassion ? `Perfect for ${p.occassion}` : null,
  ].filter(Boolean);
  return parts.join(". ");
}

function buildPriceFields(p, currency) {
  const hasSale =
    p.originalPrice && Number(p.originalPrice) > Number(p.basePrice);
  return {
    price: {
      amountMicros: toMicros(hasSale ? p.originalPrice : p.basePrice),
      currencyCode: currency,
    },
    ...(hasSale && {
      salePrice: {
        amountMicros: toMicros(p.basePrice),
        currencyCode: currency,
      },
    }),
  };
}

/* ─── one Google offer per color + size ─── */

// Flatten a product into its offers: [{ variant, size, offerId }]
function offersFor(product) {
  const offers = [];
  for (const variant of product.variants || []) {
    const colorId = variant.color?._id?.toString();
    const sizes = variant.sizes || [];
    if (!sizes.length) {
      // one-size / no-size variant
      offers.push({
        variant,
        size: null,
        offerId: `${product._id}-${colorId}`,
      });
      continue;
    }
    for (const s of sizes) {
      offers.push({
        variant,
        size: s,
        offerId: s.sku || `${product._id}-${colorId}-${s.size}`,
      });
    }
  }
  return offers;
}

const offerAvailability = (offer) =>
  Number(offer.size ? offer.size.stock : 0) > 0 ? "IN_STOCK" : "OUT_OF_STOCK";

function buildProductInput(product, offer) {
  const { variant, size, offerId } = offer;
  const currency = (product.currency || CURRENCY_DEFAULT).toUpperCase();
  const images = (variant.images || []).map((i) => i.url).filter(Boolean);
  const colorName = variant.color?.name || "Default";
  const gender = GENDER_MAP[(product.sex || "").toLowerCase()];

  const productAttributes = {
    title: `${[product.brand, product.name].filter(Boolean).join(" ")} - ${colorName}`,
    description: buildDescription(product),
    link: `${SITE_URL}/product/${product.slug}?color=${encodeURIComponent(colorName)}`,
    ...(images[0] && { imageLink: images[0] }),
    ...(images.length > 1 && { additionalImageLinks: images.slice(1, 10) }),
    condition: "NEW",
    brand: product.brand,
    identifierExists: false, // no GTIN/MPN in schema
    itemGroupId: product._id.toString(), // groups all color+size offers as one product
    ageGroup: "ADULT",
    ...(gender && { gender }),
    color: colorName,
    ...(product.material && { material: product.material }),
    ...(size?.size && { size: size.size }),
    availability: offerAvailability(offer),
    ...buildPriceFields(product, currency),
    productTypes: [
      product.category?.name,
      product.subcategory?.name
        ? `${product.category?.name} > ${product.subcategory.name}`
        : null,
    ].filter(Boolean),
  };

  return {
    offerId,
    contentLanguage: LANG,
    feedLabel: FEED_LABEL,
    productAttributes,
  };
}

async function insertOffer(product, offer) {
  return call(
    "POST",
    `${BASE}/accounts/${ACCOUNT}/productInputs:insert`,
    { dataSource: dataSourceName },
    buildProductInput(product, offer),
  );
}

// attributes that can disappear from an offer (sale ended, image removed...).
// Listing them in the mask without a body value tells Google to delete them.
const OPTIONAL_ATTRS = [
  "imageLink",
  "additionalImageLinks",
  "material",
  "size",
  "gender",
  "salePrice",
];

async function patchOffer(product, offer, fields) {
  const body = buildProductInput(product, offer);
  const attrs = fields || [
    ...new Set([...Object.keys(body.productAttributes), ...OPTIONAL_ATTRS]),
  ];
  const updateMask = attrs.map((k) => `productAttributes.${k}`).join(",");

  try {
    return await call(
      "PATCH",
      `${BASE}/${productInputName(offer.offerId)}`,
      { updateMask, dataSource: dataSourceName },
      body,
    );
  } catch (err) {
    if (is404(err)) return insertOffer(product, offer); // not in GMC yet → create it
    throw err;
  }
}

async function deleteOffer(offerId) {
  return call("DELETE", `${BASE}/${productInputName(offerId)}`, {
    dataSource: dataSourceName,
  });
}

/* ─── PUBLIC API ─── */

const ready = (product) =>
  ACCOUNT && DATA_SOURCE_ID && product?.variants?.length;

/* CREATE: insert every color+size offer */
async function merchantInsertProduct(product) {
  if (!ready(product)) return;
  const offers = offersFor(product);
  const results = await settleInBatches(offers, (o) => insertOffer(product, o));
  logFailures(results, offers, "insert", product.slug);
}

/* UPDATE: patch every offer; delete offers for colors/sizes that were REMOVED */
async function merchantPatchProduct(product, previousProduct) {
  if (!ready(product)) return;

  const offers = offersFor(product);
  const currentIds = new Set(offers.map((o) => o.offerId));
  const removed = offersFor(previousProduct || {}).filter(
    (o) => !currentIds.has(o.offerId),
  );

  const delResults = await settleInBatches(removed, (o) =>
    deleteOffer(o.offerId),
  );
  delResults.forEach((r, i) => {
    if (r.status === "rejected" && !is404(r.reason)) {
      console.error(
        `⚠️ Merchant delete (removed) failed for ${product.slug} offer ${removed[i].offerId}:`,
        r.reason?.response?.data || r.reason?.message,
      );
    }
  });

  const results = await settleInBatches(offers, (o) => patchOffer(product, o));
  logFailures(results, offers, "patch", product.slug);
}

/* DELETE: remove all offers */
async function merchantDeleteProduct(product) {
  if (!ready(product)) return;
  const offers = offersFor(product);
  const results = await settleInBatches(offers, (o) => deleteOffer(o.offerId));
  results.forEach((r, i) => {
    if (r.status === "rejected" && !is404(r.reason)) {
      console.error(
        `⚠️ Merchant delete failed for ${product.slug} offer ${offers[i].offerId}:`,
        r.reason?.response?.data || r.reason?.message,
      );
    }
  });
}

/* INVENTORY SYNC after orders: refresh availability + price on every offer.
 * The update mask must be the top-level "productAttributes" (nested paths are rejected). */
async function merchantUpdateAvailability(product) {
  if (!ready(product)) return;
  const offers = offersFor(product);
  const results = await settleInBatches(offers, (o) =>
    patchOffer(product, o, ["availability", "price", "salePrice"]),
  );
  logFailures(results, offers, "availability sync", product.slug);
}

/* BACKFILL: push existing products to Merchant Center
 *
 * Usage: await merchantSyncAllProducts(Product, { dryRun: true })
 * Options:
 *   filter   – Mongo filter (default: { isActive: true })
 *   dryRun   – count offers only, send nothing
 *   delayMs  – pause between products to stay under rate limits (default 200)
 */
async function merchantSyncAllProducts(
  ProductModel,
  { filter = { isActive: true }, dryRun = false, delayMs = 200 } = {},
) {
  if (!ACCOUNT || !DATA_SOURCE_ID) {
    throw new Error(
      "GOOGLE_MERCHANT_ACCOUNT_ID / GOOGLE_MERCHANT_DATA_SOURCE_ID not set",
    );
  }

  const summary = {
    products: 0,
    skipped: 0,
    offers: 0,
    succeeded: 0,
    failed: 0,
    failures: [],
  };
  const cursor = ProductModel.find(filter).lean().cursor();

  for await (const product of cursor) {
    if (!product.variants?.length) {
      summary.skipped++;
      continue;
    }

    const offers = offersFor(product);
    summary.products++;
    summary.offers += offers.length;

    if (dryRun) {
      console.log(`[dry run] ${product.slug}: ${offers.length} offers`);
      continue;
    }

    const results = await settleInBatches(offers, (o) =>
      insertOffer(product, o),
    );
    results.forEach((r, i) => {
      if (r.status === "fulfilled") {
        summary.succeeded++;
      } else {
        summary.failed++;
        const reason = r.reason?.response?.data || r.reason?.message;
        summary.failures.push({
          slug: product.slug,
          offerId: offers[i].offerId,
          reason,
        });
        console.error(`⚠️ ${product.slug} offer ${offers[i].offerId}:`, reason);
      }
    });

    console.log(`✓ ${product.slug}: ${offers.length} offers sent`);
    if (delayMs) await new Promise((res) => setTimeout(res, delayMs));
  }

  console.log(
    `Done. ${summary.products} products, ${summary.succeeded}/${summary.offers} offers ok, ${summary.failed} failed, ${summary.skipped} skipped.`,
  );
  return summary;
}

module.exports = {
  merchantInsertProduct,
  merchantPatchProduct,
  merchantDeleteProduct,
  merchantUpdateAvailability,
  merchantSyncAllProducts,
};
