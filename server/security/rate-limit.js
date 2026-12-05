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

/**
 * Resolve client IP trusting configured proxy hops (matches Python security.py:client_ip).
 */
function clientIp(req, trustedProxyHops = 1) {
  const xff = String(req.headers["x-forwarded-for"] || "");
  const fwd = xff
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (fwd.length > trustedProxyHops) {
    return fwd[fwd.length - (trustedProxyHops + 1)];
  }
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function rateLimitMiddleware(store, { max, windowSeconds, keyFn, trustedProxyHops = 1 }) {
  return (req, res, next) => {
    const ip = clientIp(req, trustedProxyHops);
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
  clientIp,
  rateLimitMiddleware,
};
