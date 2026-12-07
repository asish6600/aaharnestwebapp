const crypto = require("crypto");

const CSRF_COOKIE = "an_csrf";
const SESSION_COOKIE = "an_session";
const CHAT_COOKIE = "an_chat";
const CHAT_COOKIE_PATH = "/api/support";
const GUEST_COOKIE = "an_cart";
const LEGACY_GUEST_COOKIE = "an_guest";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function isHttpsRequest(req) {
  if (req.secure) return true;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (proto === "https") return true;
  return String(req.headers.origin || "").startsWith("https://");
}

function cookieOptions(req, config, { httpOnly = true, maxAge = 14 * 86400 * 1000, path = "/" } = {}) {
  const secure = isHttpsRequest(req) || Boolean(config?.isProd);
  const crossOrigin = Boolean(config?.corsOrigins?.length) && secure;
  return {
    httpOnly,
    secure,
    sameSite: crossOrigin ? "none" : "lax",
    path,
    maxAge,
  };
}

function ensureCsrfCookie(req, res, config) {
  let token = req.cookies?.[CSRF_COOKIE];
  if (!token || typeof token !== "string" || token.length < 16) {
    token = crypto.randomBytes(24).toString("base64url");
    res.cookie(
      CSRF_COOKIE,
      token,
      cookieOptions(req, config, { httpOnly: false, maxAge: 60 * 86400 * 1000 })
    );
  }
  return token;
}

function setAuthCookies(req, res, config, sessionToken) {
  const days = config?.session?.absoluteDays || 14;
  const maxAge = days * 86400 * 1000;
  const csrf = crypto.randomBytes(24).toString("base64url");
  res.cookie(SESSION_COOKIE, sessionToken, cookieOptions(req, config, { httpOnly: true, maxAge }));
  res.cookie(CSRF_COOKIE, csrf, cookieOptions(req, config, { httpOnly: false, maxAge }));
  return csrf;
}

function clearAuthCookies(req, res, config) {
  const opts = cookieOptions(req, config, { httpOnly: true });
  delete opts.maxAge;
  res.clearCookie(SESSION_COOKIE, { path: "/", secure: opts.secure, sameSite: opts.sameSite });
  res.clearCookie(CSRF_COOKIE, { path: "/", secure: opts.secure, sameSite: opts.sameSite });
  res.clearCookie(CHAT_COOKIE, { path: CHAT_COOKIE_PATH, secure: opts.secure, sameSite: opts.sameSite });
}

function setChatCookie(req, res, config, token, maxAge = 7 * 86400 * 1000) {
  res.cookie(
    CHAT_COOKIE,
    token,
    cookieOptions(req, config, { httpOnly: true, path: CHAT_COOKIE_PATH, maxAge })
  );
}

function clearChatCookie(req, res, config) {
  const opts = cookieOptions(req, config, { httpOnly: true, path: CHAT_COOKIE_PATH });
  res.clearCookie(CHAT_COOKIE, { path: CHAT_COOKIE_PATH, secure: opts.secure, sameSite: opts.sameSite });
}

function timingSafeMatch(a, b) {
  if (!a || !b || typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const CSRF_EXEMPT_PATHS = new Set([
  "/studio/webhooks/razorpay",
  "/webhooks/razorpay",
]);

/**
 * Enforced double-submit CSRF validation for state-changing browser requests.
 * Signed webhook and Bearer-token cron endpoints enforce cryptographic auth instead.
 */
function verifyCsrf(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  const reqPath = String(req.path || "");
  if (CSRF_EXEMPT_PATHS.has(reqPath) || reqPath.startsWith("/cron/")) {
    return next();
  }
  const headerToken = req.get("X-CSRF-Token");
  const cookieToken = req.cookies?.[CSRF_COOKIE];
  if (!timingSafeMatch(headerToken, cookieToken)) {
    return res.status(403).json({ detail: "Invalid request token. Please refresh and try again." });
  }
  return next();
}

module.exports = {
  CSRF_COOKIE,
  SESSION_COOKIE,
  CHAT_COOKIE,
  CHAT_COOKIE_PATH,
  GUEST_COOKIE,
  LEGACY_GUEST_COOKIE,
  isHttpsRequest,
  cookieOptions,
  ensureCsrfCookie,
  setAuthCookies,
  clearAuthCookies,
  setChatCookie,
  clearChatCookie,
  timingSafeMatch,
  verifyCsrf,
};
