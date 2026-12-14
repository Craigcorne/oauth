const axios = require("axios");
const SocialAccount = require("../models/socialAccount");
const { encrypt, decrypt } = require("../utils/tokenCrypto");

const TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";

// Save (or update) the tokens for a TikTok account, keyed by providerId
async function saveTikTokTokens({ userId, providerId, tokenData }) {
  const now = Date.now();
  return SocialAccount.findOneAndUpdate(
    { provider: "tiktok", providerId },
    {
      user: userId,
      openId: tokenData.open_id,
      scope: tokenData.scope,
      accessToken: encrypt(tokenData.access_token),
      accessTokenExpiresAt: new Date(now + tokenData.expires_in * 1000),
      refreshToken: encrypt(tokenData.refresh_token),
      refreshTokenExpiresAt: new Date(
        now + tokenData.refresh_expires_in * 1000,
      ),
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );
}

// Use this whenever you need to call TikTok (e.g. when publishing a post).
// Returns a valid access token, refreshing it first if it expires within 5 minutes.
async function getValidTikTokAccessToken(userId) {
  const account = await SocialAccount.findOne({
    user: userId,
    provider: "tiktok",
  });
  if (!account) throw new Error("TikTok account not connected");

  if (account.accessTokenExpiresAt.getTime() - Date.now() > 5 * 60 * 1000) {
    return decrypt(account.accessToken);
  }

  if (account.refreshTokenExpiresAt <= new Date()) {
    throw new Error(
      "TikTok connection expired. Please reconnect your account.",
    );
  }

  const { data } = await axios.post(
    TOKEN_URL,
    new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY,
      client_secret: process.env.TIKTOK_CLIENT_SECRET,
      grant_type: "refresh_token",
      refresh_token: decrypt(account.refreshToken),
    }),
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } },
  );

  if (!data.access_token) {
    throw new Error(data.error_description || "Failed to refresh TikTok token");
  }

  // TikTok may rotate the refresh token, so always store the new one
  await saveTikTokTokens({
    userId,
    providerId: account.providerId,
    tokenData: data,
  });
  return data.access_token;
}

module.exports = { saveTikTokTokens, getValidTikTokAccessToken };
