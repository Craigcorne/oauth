// Remembers when each number last messaged, so we greet once per conversation.
const mongoose = require("mongoose");

const chatSessionSchema = new mongoose.Schema({
  phone: { type: String, required: true, unique: true },
  lastSeenAt: { type: Date, required: true, expires: "30d" }, // auto-cleanup
});

module.exports =
  mongoose.models.ChatSession ||
  mongoose.model("ChatSession", chatSessionSchema);
