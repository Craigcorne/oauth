const express = require("express");
require("dotenv").config();
const cors = require("cors");
const Product = require("./models/product");
const bodyParser = require("body-parser");
const cookieParser = require("cookie-parser");
const passport = require("passport");
const ErrorHandler = require("./middleware/error");
const cloudinary = require("cloudinary");
const user = require("./controllers/user");
const category = require("./controllers/category");
const coupon = require("./controllers/coupon");
const product = require("./controllers/product");
const wishlist = require("./controllers/wishlist");
const invoice = require("./controllers/invoice");
const review = require("./controllers/review");
const qrCode = require("./controllers/admin");
const analytics = require("./controllers/analytics");
const color = require("./routes/color");
const location = require("./controllers/location");
const collection = require("./controllers/collections");
const transaction = require("./controllers/transactions");
const order = require("./controllers/order");
const meta = require("./controllers/meta");
const social = require("./controllers/social");
const tiktok = require("./controllers/tiktokFeed");
const feed = require("./controllers/feeds");
const mongoose = require("mongoose");
const connectDatabase = require("./config/db");
const app = express();
const { reawapWebhook } = require("./middleware/reawapWebhook");

require("./config/passport");
const port = 5000;

connectDatabase();

app.set("trust proxy", 1);

const allowed = [
  "https://ninetyone.co.ke",
  "https://www.ninetyone.co.ke",
  // "http://localhost:3000",
];

app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin) {
        return cb(null, true);
      }

      if (allowed.includes(origin)) {
        return cb(null, true);
      }

      return cb(new Error(`Not allowed by CORS: ${origin}`));
    },

    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],

    allowedHeaders: ["Content-Type", "Authorization"],

    credentials: true,
    optionsSuccessStatus: 204,
  }),
);

// app.use(
//   cors({
//     origin: [
//       "https://www.ninetyone.co.ke",
//       "https://ninetyone.co.ke",
//       "https://www.ninetyone.co.ke/",
//       "https://ninetyone.co.ke/",
//       "www.ninetyone.co.ke/",
//       "ninetyone.co.ke",
//       "www.ninetyone.co.ke",
//       "ninetyone.co.ke",
//       "https://whatsapp-delta-nine.vercel.app",
//       "https://threed-edu.vercel.app",
//       "http://localhost:3000",
//       "http://localhost:3000/",
//     ],

//     allowedHeaders: [
//       "Content-Type",
//       "Authorization",
//       "Access-Control-Allow-Credentials",
//       "Access-Control-Allow-Origin",
//     ],
//     credentials: true,
//     methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
//   }),
// );

app.get("/sitemap.xml", async (req, res) => {
  try {
    const products = await Product.find({}, "slug updatedAt").lean();

    const staticPages = [
      "",
      "/shop",
      "shipping",
      "return-policy",
      "faqs",
      "/store-locator",
      "/contact-us",
      "our-story",
    ]; // edit to match your site
    const staticUrls = staticPages
      .map((p) => `<url><loc>https://ninetyone.co.ke${p}</loc></url>`)
      .join("");

    const productUrls = products
      .map(
        (p) => `<url>
  <loc>https://ninetyone.co.ke/product/${p.slug}</loc>
  <lastmod>${new Date(p.updatedAt).toISOString()}</lastmod>
</url>`,
      )
      .join("");

    res.header("Content-Type", "application/xml");
    res.send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${staticUrls}
${productUrls}
</urlset>`);
  } catch (err) {
    res.status(500).send("Error generating sitemap");
  }
});
app.use((req, res, next) => {
  res.setHeader("Vary", "Origin");
  res.setHeader("Cache-Control", "no-store");
  next();
});
app.post(
  "/webhooks/reawap",
  express.raw({ type: "application/json" }),
  reawapWebhook,
);
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));

app.use(cookieParser());

app.use(passport.initialize());

//config cloundinary
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

// Routes AFTER middleware
app.use("/api/v2/user", user);
app.use("/api/v2/categories", category);
app.use("/api/v2/product", product);
app.use("/api/v2/coupon", coupon);
app.use("/api/v2/color", color);
app.use("/api/v2/wishlist", wishlist);
app.use("/api/v2/location", location);
app.use("/api/v2/order", order);
app.use("/api/v2/invoice", invoice);
app.use("/api/v2/review", review);
app.use("/api/v2/qrcode", qrCode);
app.use("/api/v2/analytics", analytics);
app.use("/api/v2/collections", collection);
app.use("/api/v2/transaction", transaction);
app.use("/api/v2/feeds", feed);
app.use("/api/v2/meta", meta);
app.use("/api/v2/social", social);
app.use("/api/v2/tiktok", tiktok);

app.use(ErrorHandler);

app.listen(port, () => console.log(`Example app listening on port ${port}!`));
