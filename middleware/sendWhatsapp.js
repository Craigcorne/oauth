const axios = require("axios");

/**
 * Send a WhatsApp message via the Reawap API.
 * Text:  sendMessage({ to, text })
 * Image: sendMessage({ to, type: "image", mediaUrl, text })   // text = caption
 *
 * @param {Object} params
 * @param {string} params.to - Recipient in international format, e.g. "+254712345678"
 * @param {string} [params.text] - Message body (or the caption for media). WhatsApp *bold* and _italic_ work.
 * @param {"image"|"video"|"audio"|"document"} [params.type] - Set with mediaUrl to send a file
 * @param {string} [params.mediaUrl] - Public https link to the file (max 16 MB)
 * @param {string} [params.fileName] - Name shown for documents
 * @param {string} [params.replyTo] - Id of a message to quote
 * @param {string} [params.idempotencyKey] - Prevents duplicate sends on retries, e.g. "order-1042-shipped"
 * @returns {Promise<Object>} Parsed API response (status "queued")
 * @throws {Error} with .code (e.g. "not_on_whatsapp", "media_unavailable"), .status and .requestId
 */
async function sendMessage({
  to,
  text,
  type,
  mediaUrl,
  fileName,
  replyTo,
  idempotencyKey,
}) {
  // Reawap only accepts 1-100 letters, numbers, dots, dashes, colons or underscores
  if (idempotencyKey && !/^[A-Za-z0-9._:-]{1,100}$/.test(idempotencyKey)) {
    throw new Error(`Invalid idempotencyKey: ${idempotencyKey}`);
  }

  const headers = {
    Authorization: `Bearer ${process.env.REAWAP_API_KEY}`,
    "Content-Type": "application/json",
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  const body = { to };
  if (text) body.text = text;
  if (type) body.type = type;
  if (mediaUrl) body.mediaUrl = mediaUrl;
  if (fileName) body.fileName = fileName;
  if (replyTo) body.replyTo = replyTo;

  try {
    const { data } = await axios.post(
      "https://reawap.com/api/v1/messages",
      body,
      {
        headers,
        timeout: 10000,
      },
    );
    return data;
  } catch (err) {
    // Axios throws on non-2xx; surface the API's error payload when present
    const api = err.response?.data;
    if (api?.code) {
      const e = new Error(`${api.code}: ${api.message}`);
      e.code = api.code;
      e.status = err.response.status;
      e.requestId = api.requestId;
      throw e;
    }
    throw err;
  }
}

module.exports = { sendMessage };
