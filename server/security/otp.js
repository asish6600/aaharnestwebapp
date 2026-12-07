const crypto = require("crypto");
const { hashPassword, verifyPassword } = require("./password");

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const EPHEMERAL_DEV_OTP_KEY = crypto.randomBytes(32).toString("hex");

function generateOtp() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

async function hashOtp(code) {
  return hashPassword(String(code || "").trim());
}

async function verifyOtpHash(storedHash, code) {
  return verifyPassword(storedHash, String(code || "").trim());
}

function resolveMobileOtpKey(config) {
  const raw = config?.otpSecret || config?.studioSecretKey || "";
  if (!raw && config?.isProd) {
    throw new Error("OTP_SECRET or STUDIO_SECRET_KEY is required in production.");
  }
  return raw || EPHEMERAL_DEV_OTP_KEY;
}

function hashMobileOtp(code, userId, config) {
  const key = resolveMobileOtpKey(config);
  return crypto
    .createHmac("sha256", key)
    .update(`${userId}:${String(code || "").trim()}`)
    .digest("hex");
}

function verifyMobileOtpHash(expectedHex, code, userId, config) {
  const actualHex = hashMobileOtp(code, userId, config);
  const a = Buffer.from(String(expectedHex || ""), "utf8");
  const b = Buffer.from(actualHex, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function generateResetToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function hashResetToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

module.exports = {
  OTP_TTL_MS,
  OTP_COOLDOWN_MS,
  OTP_MAX_ATTEMPTS,
  generateOtp,
  hashOtp,
  verifyOtpHash,
  hashMobileOtp,
  verifyMobileOtpHash,
  generateResetToken,
  hashResetToken,
};
