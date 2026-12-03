import axios from "axios";

/**
 * Send an SMS via the Reawap API.
 
 */
export async function sendMessage({ to, text, idempotencyKey }) {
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
