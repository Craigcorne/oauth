const express = require("express");
const { isAuthenticated } = require("../middleware/auth");
const ErrorHandler = require("../utils/ErrorHandler");
const router = express.Router();
const c = require("../routes/socialController");

// Adjust these to match your project

// Same convention as your 2FA check: anyone above the plain "user" role
const staffOnly = (req, res, next) =>
  req.user?.role === "user"
    ? next(new ErrorHandler("Not allowed to manage social posts", 403))
    : next();

const guard = [isAuthenticated, staffOnly];

console.log({ guard: typeof guard, getAccounts: typeof c.getAccounts });
// Dashboard data
router.get("/accounts", guard, c.getAccounts);
router.get("/history", guard, c.getHistory);

// Products: grouped by subcategory -> carousels (Facebook, Instagram) / TikTok drafts
router.post("/posts", guard, c.createProductPosts);

// Video for Meta + TikTok: sign a Cloudinary upload, then publish the uploaded URL
router.post("/video/signature", guard, c.videoUploadSignature);
router.post("/video", guard, c.createVideoPost);

// Public on purpose: TikTok pulls product photos from here
router.get("/media/:version/:folder/:slug/:file", c.mediaProxy);

module.exports = router;
