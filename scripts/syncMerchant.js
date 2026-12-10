require("dotenv").config();
const mongoose = require("mongoose");
const Product = require("../models/product");
const {
  merchantSyncAllProducts,
} = require("../services/googleMerchantService");

(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const dryRun = process.argv.includes("--dry");
  const summary = await merchantSyncAllProducts(Product, { dryRun });
  if (summary.failed) console.error(JSON.stringify(summary.failures, null, 2));
  await mongoose.disconnect();
  process.exit(summary.failed ? 1 : 0);
})();
