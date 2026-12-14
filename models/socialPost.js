const mongoose = require("mongoose");

const resultSchema = new mongoose.Schema(
  {
    platform: {
      type: String,
      enum: ["facebook", "instagram", "tiktok"],
      required: true,
    },
    group: String, // subcategory label, or "video"
    status: { type: String, enum: ["success", "failed"], required: true },
    externalId: String, // post id / TikTok publish_id
    caption: String,
    error: String,
  },
  { _id: false },
);

const socialPostSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    kind: { type: String, enum: ["products", "video"], required: true },
    summary: String, // e.g. "Cargo, Hoodies"
    intro: String,
    platforms: [String],
    productIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Product" }],
    videoUrl: String,
    results: [resultSchema],
    status: {
      type: String,
      enum: ["published", "partial", "failed"],
      required: true,
    },
  },
  { timestamps: true },
);

socialPostSchema.index({ createdAt: -1 });

module.exports = mongoose.model("SocialPost", socialPostSchema);
