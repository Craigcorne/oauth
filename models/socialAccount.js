const mongoose = require("mongoose");

const socialAccountSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    provider: { type: String, required: true }, // "tiktok"
    providerId: { type: String, required: true }, // ttk.union_id || ttk.open_id
    openId: String,
    scope: String,
    accessToken: String, // encrypted
    accessTokenExpiresAt: Date,
    refreshToken: String, // encrypted
    refreshTokenExpiresAt: Date,
  },
  { timestamps: true },
);

socialAccountSchema.index({ provider: 1, providerId: 1 }, { unique: true });

module.exports = mongoose.model("SocialAccount", socialAccountSchema);
