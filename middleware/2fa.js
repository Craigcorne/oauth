// utils/twoFactorUtils.js
const crypto = require("crypto");
const sendEmail = require("./sendMail");
const { sendMessage } = require("./sendWhatsapp");
const { toE164Kenya } = require("./orderNotification");
// const sendSms = require("./sendSms");

const CODE_LENGTH = 6;
const CODE_TTL_MINUTES = 10;

function generateNumericCode(length = CODE_LENGTH) {
  const max = 10 ** length; // 1_000_000 for 6 digits
  return crypto.randomInt(0, max).toString().padStart(length, "0");
}

function hashCode(code) {
  return crypto.createHash("sha256").update(code).digest("hex");
}

/**
 * Generates a 2FA code, stores its hash + expiry on the user, and sends the
 * plaintext code by email (preferred) or SMS.
 * @returns {"email" | "phone"}
 */
// Add these imports at the top of your existing file.
// Keep your existing generateNumericCode, hashCode, CODE_TTL_MINUTES and sendEmail.

async function generateAndSendTwoFactorCode(user) {
  const phone = toE164Kenya(user.phoneNumber);

  if (!user.email && !phone) {
    throw new Error(
      "User has no valid email or phone number to verify against",
    );
  }

  const code = generateNumericCode();

  // Keep expiry as a plain number: user.twoFactorCodeExpire becomes a Date
  // after save, which breaks the idempotency key.
  const expiresAt = Date.now() + CODE_TTL_MINUTES * 60 * 1000;

  // Store hash + expiry (never store plaintext)
  user.twoFactorCode = hashCode(code);
  user.twoFactorCodeExpire = expiresAt;
  await user.save({ validateBeforeSave: false });

  const message = `Your verification code is ${code}. It expires in ${CODE_TTL_MINUTES} minutes.`;

  const channels = [];

  if (user.email) {
    channels.push({
      name: "email",
      send: () =>
        sendEmail({
          email: user.email,
          subject: "Your verification code",
          html: `<p>${message}</p>`,
        }),
    });
  }

  if (phone) {
    channels.push({
      name: "phone",
      send: () =>
        sendMessage({
          to: phone,
          text: message,
          // Unique per code, so retries of this send don't duplicate,
          // but a newly generated code always goes out.
          idempotencyKey: `2fa-${user._id}-${expiresAt}`,
        }),
    });
  }

  // Send on all channels in parallel; one failing shouldn't block the other
  const results = await Promise.allSettled(channels.map((c) => c.send()));

  const delivered = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") {
      delivered.push(channels[i].name);
    } else {
      console.error(
        `[2fa] ${channels[i].name} delivery failed:`,
        r.reason?.message,
      );
    }
  });

  if (delivered.length === 0) {
    throw new Error("Failed to deliver verification code");
  }

  return delivered;
}

/**
 * Verifies a 2FA code using constant-time comparison.
 * Clears expired codes immediately to prevent replay.
 * @returns {{ valid: boolean, reason: "no_code" | "expired" | "invalid" | null }}
 */
function verifyCode(user, inputCode) {
  // 1. No code on file
  if (!user.twoFactorCode || !user.twoFactorCodeExpire) {
    return { valid: false, reason: "no_code" };
  }

  // 2. Expired → clear immediately so it cannot be replayed
  if (Date.now() > user.twoFactorCodeExpire) {
    clearCode(user); // fire-and-forget; caller should await save
    return { valid: false, reason: "expired" };
  }

  // 3. Hash the input and compare in constant time
  const hashedInput = hashCode(inputCode);
  const storedHash = user.twoFactorCode;

  try {
    // timingSafeEqual requires equal-length buffers
    const isMatch = crypto.timingSafeEqual(
      Buffer.from(storedHash, "hex"),
      Buffer.from(hashedInput, "hex"),
    );

    if (!isMatch) {
      return { valid: false, reason: "invalid" };
    }

    return { valid: true, reason: null };
  } catch {
    // Buffer length mismatch (shouldn't happen with same algo, but defensively)
    return { valid: false, reason: "invalid" };
  }
}

/**
 * Removes the 2FA code from the user document.
 * Call `await user.save({ validateBeforeSave: false })` after this.
 */
function clearCode(user) {
  user.twoFactorCode = undefined;
  user.twoFactorCodeExpire = undefined;
}

module.exports = {
  generateAndSendTwoFactorCode,
  verifyCode,
  clearCode,
  hashCode,
};
