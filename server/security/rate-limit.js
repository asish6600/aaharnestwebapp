const net = require("net");
const proxyaddr = require("proxy-addr");

const MAX_BUCKETS = 20000;

function createRateLimiterStore() {
  const buckets = new Map();

  function prune(nowMs) {
    if (buckets.size <= MAX_BUCKETS) return;
    for (const [k, arr] of buckets.entries()) {
      if (!arr.length || nowMs - arr[arr.length - 1] > 3600 * 1000) {
        buckets.delete(k);
      }
    }
  }

  function check(key, maxCalls, windowSeconds, nowMs = Date.now()) {
    prune(nowMs);
    const windowMs = windowSeconds * 1000;
    const prev = buckets.get(key) || [];
    const active = prev.filter((ts) => nowMs - ts < windowMs);
    if (active.length >= maxCalls) {
      buckets.set(key, active);
      return false;
    }
    active.push(nowMs);
    buckets.set(key, active);
    return true;
  }

  function reset() {
    buckets.clear();
  }

  return { check, reset };
}

function normalizeValidIp(raw) {
  if (!raw || typeof raw !== "string") return "";
  let s = raw.trim();
  if (!s) return "";
  if (s.startsWith("[") && s.endsWith("]")) {
    s = s.slice(1, -1);
  }
  if (s.toLowerCase().startsWith("::ffff:")) {
    const v4 = s.slice(7);
    if (net.isIP(v4) === 4) s = v4;
  }
  return net.isIP(s) ? s : "";
}

/**
 * Build an Express-compatible proxy-addr trust predicate:
 * - Never trusts any forwarded header when trustedProxyHops <= 0.
 * - Requires hop 0 (direct TCP peer) to match trustedProxyIps (default: loopback).
 * - Walks at most trustedProxyHops right-to-left hops; when explicit upstream proxy IPs
 *   beyond "loopback" are configured, verifies every hop against the trusted list.
 */
function createTrustProxyFn(trustedProxyHops = 1, trustedProxyIps = ["loopback"]) {
  const hops = Number.isInteger(Number(trustedProxyHops)) ? Math.max(0, Number(trustedProxyHops)) : 1;
  if (hops <= 0) return () => false;

  const list = Array.isArray(trustedProxyIps) && trustedProxyIps.length
    ? trustedProxyIps.map((s) => String(s || "").trim()).filter(Boolean)
    : ["loopback"];
  const compiledMatcher = proxyaddr.compile(list);
  const explicitUpstream = list.some((entry) => entry.toLowerCase() !== "loopback");

  return (addr, hopIndex) => {
    if (hopIndex >= hops) return false;
    if (hopIndex === 0) return compiledMatcher(addr, 0);
    return explicitUpstream ? compiledMatcher(addr, hopIndex) : true;
  };
}

/**
 * Resolve verified client IP from Express/proxy-addr without trusting leftmost spoofed XFF entries.
 */
function clientIp(req, trustedProxyHops = 1, trustedProxyIps = undefined) {
  if (!req) return "unknown";
  const hops = Number.isInteger(Number(trustedProxyHops)) ? Math.max(0, Number(trustedProxyHops)) : 1;
  const socketIp = normalizeValidIp(req.socket?.remoteAddress || "");

  if (hops <= 0) {
    return socketIp || normalizeValidIp(req.ip || "") || "unknown";
  }

  const appTrustFn =
    trustedProxyIps === undefined && typeof req.app?.get === "function"
      ? req.app.get("trust proxy fn")
      : null;
  const trustFn = typeof appTrustFn === "function" ? appTrustFn : createTrustProxyFn(hops, trustedProxyIps ?? ["loopback"]);
  const effectiveSocketIp = socketIp || normalizeValidIp(req.ip || "") || "127.0.0.1";
  const addrReq = req.socket?.remoteAddress
    ? req
    : { headers: req.headers || {}, socket: { remoteAddress: effectiveSocketIp } };

  const chain = proxyaddr.all(addrReq, trustFn);
  for (let idx = chain.length - 1; idx >= 0; idx--) {
    const valid = normalizeValidIp(chain[idx]);
    if (valid) return valid;
  }
  return effectiveSocketIp || "unknown";
}

function rateLimitMiddleware(store, { max, windowSeconds, keyFn, trustedProxyHops = 1, trustedProxyIps = undefined }) {
  return (req, res, next) => {
    const ip = clientIp(req, trustedProxyHops, trustedProxyIps);
    const key = keyFn ? keyFn(req, ip) : `ip:${ip}:${req.baseUrl}${req.path}`;
    if (!key) return next();
    if (!store.check(key, max, windowSeconds)) {
      return res.status(429).json({ detail: "Too many attempts. Please wait a little and try again." });
    }
    return next();
  };
}

module.exports = {
  createRateLimiterStore,
  normalizeValidIp,
  createTrustProxyFn,
  clientIp,
  rateLimitMiddleware,
};
