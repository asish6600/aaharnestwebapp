const path = require("path");
const fs = require("fs");
const dotenv = require("dotenv");

const ROOT_DIR = path.join(__dirname, "..", "..");
const ENV_PATH = path.join(ROOT_DIR, ".env");

if (fs.existsSync(ENV_PATH)) {
  dotenv.config({ path: ENV_PATH });
}

function cleanStr(val, fallback = "") {
  if (val === undefined || val === null) return fallback;
  return String(val).split("#")[0].trim() || fallback;
}

function cleanBool(val, fallback = false) {
  const s = cleanStr(val, "").toLowerCase();
  if (!s) return fallback;
  if (["1", "true", "yes"].includes(s)) return true;
  if (["0", "false", "no"].includes(s)) return false;
  throw new Error(`Invalid boolean environment value: ${JSON.stringify(val)}`);
}

function cleanInt(val, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER, name = "number" } = {}) {
  const s = cleanStr(val, "");
  if (!s) return fallback;
  const n = Number(s);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Invalid integer environment value for ${name}: ${JSON.stringify(val)}`);
  }
  return n;
}

function parseCorsOrigins(raw) {
  return cleanStr(raw, "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && s !== "*");
}

function loadConfig(env = process.env) {
  const appEnv = cleanStr(env.APP_ENV, "development").toLowerCase();
  const isProd = appEnv === "production";
  const dbName = cleanStr(env.DB_NAME, appEnv === "test" ? "aaharnest_test" : "aaharnest_staging");
  const mongoUrl = cleanStr(env.MONGO_URL, "");
  const mongoTimeoutMs = cleanInt(env.MONGO_TIMEOUT_MS, 10000, { min: 500, max: 120000, name: "MONGO_TIMEOUT_MS" });
  const mongoMaxPoolSize = cleanInt(env.MONGO_MAX_POOL_SIZE, 20, { min: 1, max: 200, name: "MONGO_MAX_POOL_SIZE" });
  const mongoMinPoolSize = cleanInt(env.MONGO_MIN_POOL_SIZE, 0, { min: 0, max: 50, name: "MONGO_MIN_POOL_SIZE" });
  const port = cleanInt(env.PORT, 3000, { min: 1, max: 65535, name: "PORT" });
  const host = cleanStr(env.HOST, isProd ? "127.0.0.1" : "0.0.0.0");
  const trustedProxyHops = cleanInt(env.TRUSTED_PROXY_HOPS, 1, { min: 0, max: 10, name: "TRUSTED_PROXY_HOPS" });
  const trustedProxyIps = cleanStr(env.TRUSTED_PROXY_IPS, "loopback")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const seedOnStartup = isProd ? false : cleanBool(env.SEED_ON_STARTUP, false);

  const otpSecret = cleanStr(env.OTP_SECRET, "");
  const studioSecretKey = cleanStr(env.STUDIO_SECRET_KEY, "");
  const webhookCronSecret = cleanStr(env.WEBHOOK_CRON_SECRET, "");

  if (isProd) {
    if (!mongoUrl) {
      throw new Error("MONGO_URL is required when APP_ENV=production.");
    }
    if (!dbName) {
      throw new Error("DB_NAME is required when APP_ENV=production.");
    }
    if (/CHANGE_ME/i.test(mongoUrl)) {
      throw new Error("MONGO_URL still contains placeholder credentials.");
    }
    if (!otpSecret || /CHANGE_ME/i.test(otpSecret)) {
      throw new Error("OTP_SECRET is required and must not be a placeholder when APP_ENV=production.");
    }
    if (!studioSecretKey || /CHANGE_ME/i.test(studioSecretKey)) {
      throw new Error("STUDIO_SECRET_KEY is required and must not be a placeholder when APP_ENV=production.");
    }
    if (!webhookCronSecret || /CHANGE_ME/i.test(webhookCronSecret)) {
      throw new Error("WEBHOOK_CRON_SECRET is required and must not be a placeholder when APP_ENV=production.");
    }
  }

  return {
    appEnv,
    isProd,
    host,
    port,
    trustedProxyHops,
    trustedProxyIps,
    mongoUrl,
    dbName,
    mongoTimeoutMs,
    mongoMaxPoolSize,
    mongoMinPoolSize,
    seedOnStartup,
    corsOrigins: parseCorsOrigins(env.CORS_ORIGINS),
    otpSecret,
    studioSecretKey,
    webhookCronSecret,
    cspReportOnly: cleanBool(env.CSP_REPORT_ONLY, false),
    appUrl: cleanStr(env.APP_URL, ""),
    googleMapsBrowserKey: cleanStr(env.GOOGLE_MAPS_BROWSER_KEY, ""),
    tax: {
      legalName: cleanStr(env.LEGAL_ENTITY_NAME, ""),
      gstin: cleanStr(env.GSTIN, ""),
      fssaiLicense: cleanStr(env.FSSAI_LICENSE, ""),
      packerAddress: cleanStr(env.PACKER_ADDRESS, ""),
      sellerState: cleanStr(env.SELLER_STATE, "Odisha"),
    },
    email: {
      provider: cleanStr(env.EMAIL_PROVIDER, "resend").toLowerCase(),
      resendApiKey: cleanStr(env.RESEND_API_KEY, ""),
      resendApiUrl: cleanStr(env.RESEND_API_URL, "https://api.resend.com/emails"),
      fromAddress: cleanStr(env.EMAIL_FROM_ADDRESS, ""),
      fromName: cleanStr(env.EMAIL_FROM_NAME, "AaharNest"),
      replyTo: cleanStr(env.EMAIL_REPLY_TO, ""),
      supportTicketEmail: cleanStr(env.SUPPORT_TICKET_EMAIL, ""),
      invoiceAdminEmails: cleanStr(env.INVOICE_ADMIN_EMAILS, "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      timeoutMs: cleanInt(env.EMAIL_TIMEOUT_SECONDS, 30, { min: 1, max: 120, name: "EMAIL_TIMEOUT_SECONDS" }) * 1000,
      maxAttempts: cleanInt(env.EMAIL_MAX_ATTEMPTS, 3, { min: 1, max: 10, name: "EMAIL_MAX_ATTEMPTS" }),
    },
    sms: {
      provider: cleanStr(env.SMS_PROVIDER, "").toLowerCase(),
      msg91AuthKey: cleanStr(env.MSG91_AUTH_KEY, ""),
      msg91TemplateId: cleanStr(env.MSG91_TEMPLATE_ID, ""),
    },
    payments: {
      razorpayKeyId: cleanStr(env.RAZORPAY_KEY_ID, ""),
      razorpayKeySecret: cleanStr(env.RAZORPAY_KEY_SECRET, ""),
      razorpayWebhookSecret: cleanStr(env.RAZORPAY_WEBHOOK_SECRET, ""),
      allowLive: cleanBool(env.RAZORPAY_ALLOW_LIVE, false),
    },
    session: {
      idleMinutes: cleanInt(env.SESSION_IDLE_MINUTES, 1440, { min: 5, max: 43200, name: "SESSION_IDLE_MINUTES" }),
      absoluteDays: cleanInt(env.SESSION_ABSOLUTE_DAYS, 14, { min: 1, max: 90, name: "SESSION_ABSOLUTE_DAYS" }),
    },
    studio: {
      idleMinutes: cleanInt(env.STUDIO_IDLE_MINUTES, 30, { min: 5, max: 1440, name: "STUDIO_IDLE_MINUTES" }),
      absoluteHours: cleanInt(env.STUDIO_ABSOLUTE_HOURS, 12, { min: 1, max: 168, name: "STUDIO_ABSOLUTE_HOURS" }),
      refundDualApprovalThreshold: cleanInt(env.REFUND_DUAL_APPROVAL_THRESHOLD, 0, {
        min: 0,
        max: 10000000,
        name: "REFUND_DUAL_APPROVAL_THRESHOLD",
      }),
    },
    storageLocalRoot: (() => {
      const configured = cleanStr(env.STORAGE_LOCAL_ROOT, "");
      if (!configured) return path.join(ROOT_DIR, "server", "storage");
      if (process.platform === "win32" && configured.startsWith("/") && !configured.startsWith("//")) {
        return path.join(ROOT_DIR, "server", "storage");
      }
      return configured;
    })(),
  };
}

module.exports = {
  ROOT_DIR,
  loadConfig,
  cleanStr,
  cleanBool,
  cleanInt,
  parseCorsOrigins,
};
