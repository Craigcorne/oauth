const axios = require("axios");
const cloudinary = require("cloudinary").v2;

// Adjust these paths to match your project

const Product = require("../models/product");
const SocialPost = require("../models/socialPost");
const SocialAccount = require("../models/socialAccount");
const captions = require("../utils/socialCaptions");
const { getValidTikTokAccessToken } = require("../middleware/tiktpkTokens");
const catchAsyncErrors = require("../middleware/catchAsyncErrors");
const ErrorHandler = require("../utils/ErrorHandler");
const meta = require("../services/metaServices");
const tiktok = require("../services/tiktokPublish");

const DAILY_LIMIT = 25;
const MAX_PRODUCTS = 25;
const PLATFORMS = ["facebook", "instagram", "tiktok"];
const TIKTOK_MAX_UPLOADS = 5; // TikTok allows 5 pending API uploads per 24h
const DAY_MS = 24 * 60 * 60 * 1000;
const TZ_OFFSET_MS = 3 * 60 * 60 * 1000; // Africa/Nairobi (UTC+3)
const IG_LOCATION_ID = process.env.META_PAGE_ID;
/* ─── Helpers ─── */

const cleanPlatforms = (list) =>
  [...new Set(Array.isArray(list) ? list : [])].filter((p) =>
    PLATFORMS.includes(p),
  );

const startOfToday = () =>
  new Date(
    Math.floor((Date.now() + TZ_OFFSET_MS) / DAY_MS) * DAY_MS - TZ_OFFSET_MS,
  );

const countToday = () =>
  SocialPost.countDocuments({
    createdAt: { $gte: startOfToday() },
    status: { $ne: "failed" },
  });

async function assertUnderDailyLimit() {
  if ((await countToday()) >= DAILY_LIMIT) {
    throw new ErrorHandler(
      `Daily limit reached: up to ${DAILY_LIMIT} posts per day.`,
      429,
    );
  }
}

const overallStatus = (results) =>
  results.every((r) => r.status === "success")
    ? "published"
    : results.some((r) => r.status === "success")
      ? "partial"
      : "failed";

const failure = (platform, group, error, caption) => ({
  platform,
  group,
  status: "failed",
  error,
  caption,
});

const attempt = async (platform, group, caption, fn) => {
  try {
    return {
      platform,
      group,
      status: "success",
      externalId: await fn(),
      caption,
    };
  } catch (err) {
    return failure(platform, group, err.message, caption);
  }
};

async function inSequence(items, fn) {
  const out = [];
  for (const item of items) out.push(await fn(item));
  return out;
}

const label = (p) => p[0].toUpperCase() + p.slice(1);

/* ─── Product carousels ─── */

const runMeta = (platform, groups, intro) => {
  const ready =
    platform === "facebook" ? meta.facebookReady() : meta.instagramReady();
  if (!ready) {
    return [
      failure(
        platform,
        "all",
        `${label(platform)} is not configured on the server`,
      ),
    ];
  }
  return inSequence(groups, (g) => {
    const caption = captions.metaCaption(g, { intro, platform });
    return attempt(platform, g.label, caption, () =>
      platform === "facebook"
        ? meta.postFacebookPhotos({ images: g.images, message: caption })
        : meta.postInstagramImages({
            images: g.images,
            caption,
            locationId: IG_LOCATION_ID,
          }),
    );
  });
};

const runTikTok = async (userId, groups, intro) => {
  let token;
  try {
    token = await getValidTikTokAccessToken(userId);
  } catch (err) {
    return [failure("tiktok", "all", err.message)];
  }

  const results = [];
  for (const [i, g] of groups.entries()) {
    const c = captions.tiktokCaption(g, { intro });
    if (i >= TIKTOK_MAX_UPLOADS) {
      results.push(
        failure(
          "tiktok",
          g.label,
          "Skipped: TikTok allows 5 pending uploads per 24 hours.",
          c.text,
        ),
      );
      continue;
    }
    results.push(
      await attempt("tiktok", g.label, c.text, () =>
        tiktok.uploadPhotos(token, {
          title: c.title,
          description: c.description,
          images: g.images,
        }),
      ),
    );
  }
  return results;
};

exports.createProductPosts = catchAsyncErrors(async (req, res) => {
  const { productIds, intro = "" } = req.body;
  const platforms = cleanPlatforms(req.body.platforms);

  if (!platforms.length)
    throw new ErrorHandler("Select at least one platform", 400);
  if (
    !Array.isArray(productIds) ||
    productIds.length === 0 ||
    productIds.length > MAX_PRODUCTS
  ) {
    throw new ErrorHandler(
      `Select between 1 and ${MAX_PRODUCTS} products`,
      400,
    );
  }
  await assertUnderDailyLimit();

  // Load from the database so the client can't post arbitrary data
  const found = await Product.find({
    _id: { $in: productIds },
    isActive: true,
  }).lean();
  const byId = new Map(found.map((p) => [String(p._id), p]));
  const ordered = productIds.map((id) => byId.get(String(id))).filter(Boolean);
  const products = ordered.filter((p) => captions.productImages(p).length > 0);
  if (!products.length) {
    throw new ErrorHandler(
      "None of the selected products are active with images",
      400,
    );
  }
  const skipped = ordered
    .filter((p) => !products.includes(p))
    .map((p) => p.name);

  // Same products, grouped by subcategory. Meta and TikTok have different image caps.
  const metaGroups = captions.groupProducts(products, captions.MAX_META_IMAGES);
  const tiktokGroups = captions.groupProducts(
    products,
    captions.MAX_TIKTOK_IMAGES,
  );

  const tasks = [];
  if (platforms.includes("facebook"))
    tasks.push(runMeta("facebook", metaGroups, intro));
  if (platforms.includes("instagram"))
    tasks.push(runMeta("instagram", metaGroups, intro));
  if (platforms.includes("tiktok"))
    tasks.push(runTikTok(req.user._id, tiktokGroups, intro));
  const results = (await Promise.all(tasks)).flat();

  const post = await SocialPost.create({
    user: req.user._id,
    kind: "products",
    summary: [...new Set(metaGroups.map((g) => g.name))].join(", "),
    intro: String(intro).slice(0, 2000),
    platforms,
    productIds: products.map((p) => p._id),
    results,
    status: overallStatus(results),
  });

  res
    .status(200)
    .json({ success: true, status: post.status, results, skipped });
});

/* ─── Video (Meta + TikTok) ─── */

// The browser uploads the video straight to Cloudinary, so it never passes
// through this server (keeps you clear of request-size limits).
exports.videoUploadSignature = catchAsyncErrors(async (req, res) => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const timestamp = Math.round(Date.now() / 1000);
  const folder = "social/videos";
  const signature = cloudinary.utils.api_sign_request(
    { timestamp, folder },
    process.env.CLOUDINARY_API_SECRET,
  );
  res.json({
    success: true,
    cloudName,
    apiKey,
    timestamp,
    folder,
    signature,
    uploadUrl: `https://api.cloudinary.com/v1_1/${cloudName}/video/upload`,
  });
});

exports.createVideoPost = catchAsyncErrors(async (req, res) => {
  const { videoUrl, caption = "" } = req.body;
  const platforms = cleanPlatforms(req.body.platforms);
  const cloud = process.env.CLOUDINARY_CLOUD_NAME;

  // Only accept videos from our own Cloudinary account (the server fetches this URL)
  if (
    typeof videoUrl !== "string" ||
    !videoUrl.startsWith(`https://res.cloudinary.com/${cloud}/video/upload/`)
  ) {
    throw new ErrorHandler("Upload the video first", 400);
  }
  if (!platforms.length)
    throw new ErrorHandler("Select at least one platform", 400);
  await assertUnderDailyLimit();

  const text = String(caption).trim();
  const metaText = text;
  const tasks = [];

  if (platforms.includes("facebook")) {
    tasks.push(
      meta.facebookReady()
        ? attempt("facebook", "video", metaText, () =>
            meta.postFacebookVideo({ videoUrl, description: metaText }),
          )
        : failure(
            "facebook",
            "video",
            "Facebook is not configured on the server",
          ),
    );
  }
  if (platforms.includes("instagram")) {
    tasks.push(
      meta.instagramReady()
        ? attempt("instagram", "video", metaText, () =>
            meta.postInstagramReel({
              videoUrl,
              caption: metaText,
              locationId: IG_LOCATION_ID,
            }),
          )
        : failure(
            "instagram",
            "video",
            "Instagram is not configured on the server",
          ),
    );
  }
  if (platforms.includes("tiktok")) {
    tasks.push(
      (async () => {
        try {
          const token = await getValidTikTokAccessToken(req.user._id);
          return attempt("tiktok", "video", text, () =>
            tiktok.uploadVideoFromUrl(token, videoUrl),
          );
        } catch (err) {
          return failure("tiktok", "video", err.message, text);
        }
      })(),
    );
  }
  const results = await Promise.all(tasks);

  const post = await SocialPost.create({
    user: req.user._id,
    kind: "video",
    summary: text.slice(0, 80) || "Video",
    intro: text.slice(0, 2000),
    platforms,
    videoUrl,
    results,
    status: overallStatus(results),
  });

  res.status(200).json({ success: true, status: post.status, results });
});

/* ─── Status for the dashboard ─── */

exports.getAccounts = catchAsyncErrors(async (req, res) => {
  const tt = await SocialAccount.findOne({
    user: req.user._id,
    provider: "tiktok",
  }).lean();
  const live = Boolean(tt && tt.refreshTokenExpiresAt > new Date());
  const canUpload =
    live && (tt.scope || "").split(",").includes("video.upload");

  res.json({
    success: true,
    accounts: {
      tiktok: {
        connected: canUpload,
        needsReconnect: Boolean(tt) && !canUpload,
      },
      facebook: { connected: meta.facebookReady() },
      instagram: { connected: meta.instagramReady() },
    },
  });
});

exports.getHistory = catchAsyncErrors(async (req, res) => {
  const items = await SocialPost.find()
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();
  res.json({
    success: true,
    items: items.map((i) => ({
      _id: i._id,
      kind: i.kind,
      summary: i.summary,
      platforms: i.platforms,
      status: i.status,
      createdAt: i.createdAt,
      productCount: i.productIds?.length || 0,
    })),
    postsToday: await countToday(),
    dailyLimit: DAILY_LIMIT,
  });
});

/* ─── Public image proxy for TikTok ─── */

// GET /api/v2/social/media/v123/products/cargo-shirts/abc.jpg
// Only serves product images from your own Cloudinary account.
exports.mediaProxy = async (req, res) => {
  const { version, folder, slug, file } = req.params;
  const valid =
    /^v\d+$/.test(version) &&
    folder === "products" &&
    /^[\w.-]+$/.test(slug) &&
    /^[\w.-]+\.(jpe?g|png|webp)$/i.test(file);
  if (!valid) return res.status(400).end();

  try {
    const upstream = await axios.get(
      `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload/${version}/${folder}/${slug}/${file}`,
      { responseType: "stream", timeout: 15000 },
    );
    res.set("Content-Type", upstream.headers["content-type"]);
    res.set("Cache-Control", "public, max-age=86400");
    upstream.data.pipe(res);
  } catch {
    res.status(404).end();
  }
};
