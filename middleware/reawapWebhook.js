const crypto = require("node:crypto");

// Reawap-Signature looks like: t=1796109903,v1=5257a8...
// v1 = HMAC-SHA256 (hex) of `${t}.${rawBody}` with your webhook signing secret.
function isValidSignature(rawBody, header, secret) {
  if (!header || !secret) return false;

  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const { t, v1 } = parts;
  if (!t || !v1) return false;

  // Reject anything older than five minutes
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${t}.${rawBody}`)
    .digest("hex");
  return (
    expected.length === v1.length &&
    crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1))
  );
}

/**
 * Express handler for Reawap webhooks.
 * Must receive the RAW body, so mount it with express.raw() BEFORE express.json():
 *
 *   app.post("/webhooks/reawap", express.raw({ type: "application/json" }), reawapWebhook);
 */
async function reawapWebhook(req, res) {
  if (!Buffer.isBuffer(req.body)) {
    console.error(
      "[webhook] body was already parsed. Mount this route before express.json().",
    );
    return res.status(500).send("Misconfigured");
  }

  const rawBody = req.body.toString("utf8");

  if (
    !isValidSignature(
      rawBody,
      req.get("Reawap-Signature"),
      process.env.REAWAP_WEBHOOK_SECRET,
    )
  ) {
    return res.status(400).send("Bad signature");
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return res.status(400).send("Bad JSON");
  }

  if (
    event.type === "message.received" &&
    event.data?.direction === "inbound"
  ) {
    try {
      // Required here, not at the top of the file, so a circular require can never hand us a half-loaded module
      const chatbot = require("./chatbot");
      if (typeof chatbot.handleInboundMessage !== "function") {
        throw new Error(
          `chatbot.js exports [${Object.keys(chatbot).join(", ")}] but not handleInboundMessage. ` +
            "Is the deployed chatbot.js the latest version?",
        );
      }
      await chatbot.handleInboundMessage(event.data);
    } catch (err) {
      // Always answer 2xx below: if a bug made every event fail, Reawap would switch the webhook off
      console.error(
        `[webhook] failed to handle ${event.data?.id}:`,
        err.message,
      );
    }
  }

  return res.sendStatus(200);
}

module.exports = { reawapWebhook, isValidSignature };
