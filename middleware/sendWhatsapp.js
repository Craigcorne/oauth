const axios = require("axios");

/**
 * Send an SMS via the Reawap API.
 *
 * @param {Object} params
 * @param {string} params.to - Recipient in E.164 format, e.g. "+254712345678"
 * @param {string} params.text - Message body
 * @param {string} [params.idempotencyKey] - Prevents duplicate sends on retries, e.g. "order-1042-shipped"
 * @returns {Promise<Object>} Parsed API response
 */
async function sendMessage({ to, text, idempotencyKey }) {
  // Reawap only accepts 1-100 letters, numbers, dots, dashes or underscores
  if (idempotencyKey && !/^[A-Za-z0-9._-]{1,100}$/.test(idempotencyKey)) {
    throw new Error(`Invalid idempotencyKey: ${idempotencyKey}`);
  }

  const headers = {
    Authorization: `Bearer ${process.env.REAWAP_API_KEY}`,
    "Content-Type": "application/json",
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  try {
    const { data } = await axios.post(
      "https://reawap.com/api/v1/messages",
      { to, text },
      { headers },
    );
    return data;
  } catch (err) {
    // Axios throws on non-2xx; surface the API's error payload when present
    const apiError = err.response?.data;
    if (apiError) throw new Error(`${apiError.code}: ${apiError.message}`);
    throw err;
  }
}

module.exports = { sendMessage };
