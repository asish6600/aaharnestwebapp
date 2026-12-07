function isStudioPath(req) {
  const p = String(req.path || req.originalUrl || "").split("?")[0];
  const host = String(req.hostname || req.get?.("host") || "")
    .split(":")[0]
    .toLowerCase();
  return (
    host.startsWith("admin.") ||
    p === "/studio" ||
    p.startsWith("/studio/") ||
    p.startsWith("/api/studio") ||
    p.startsWith("/api/admin")
  );
}

const STOREFRONT_DIRECTIVES = {
  "default-src": ["'self'"],
  "base-uri": ["'self'"],
  "object-src": ["'none'"],
  "form-action": ["'self'", "https://api.razorpay.com"],
  "frame-ancestors": ["'self'"],
  "script-src": [
    "'self'",
    "https://checkout.razorpay.com",
    "https://www.googletagmanager.com",
    "https://pagead2.googlesyndication.com",
    "https://googleads.g.doubleclick.net",
    "https://tpc.googlesyndication.com",
    "https://maps.googleapis.com",
    "https://www.google.com",
    "https://www.gstatic.com",
  ],
  "script-src-attr": ["'none'"],
  "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
  "font-src": ["'self'", "https://fonts.gstatic.com", "data:"],
  "img-src": [
    "'self'",
    "data:",
    "blob:",
    "https://images.unsplash.com",
    "https://www.googletagmanager.com",
    "https://www.google-analytics.com",
    "https://maps.gstatic.com",
    "https://maps.googleapis.com",
    "https://pagead2.googlesyndication.com",
    "https://googleads.g.doubleclick.net",
    "https://tpc.googlesyndication.com",
    "https://checkout.razorpay.com",
    "https://cdn.razorpay.com",
    "https://rzp.io",
    "https://ep1.adtrafficquality.google",
  ],
  "connect-src": [
    "'self'",
    "https://api.razorpay.com",
    "https://lumberjack.razorpay.com",
    "https://www.google-analytics.com",
    "https://analytics.google.com",
    "https://region1.google-analytics.com",
    "https://stats.g.doubleclick.net",
    "https://www.googletagmanager.com",
    "https://maps.googleapis.com",
    "https://pagead2.googlesyndication.com",
    "https://ep1.adtrafficquality.google",
  ],
  "frame-src": [
    "'self'",
    "https://api.razorpay.com",
    "https://checkout.razorpay.com",
    "https://googleads.g.doubleclick.net",
    "https://tpc.googlesyndication.com",
    "https://ep2.adtrafficquality.google",
    "https://www.google.com",
  ],
  "worker-src": ["'self'", "blob:"],
  "manifest-src": ["'self'"],
};

const STUDIO_DIRECTIVES = {
  "default-src": ["'self'"],
  "base-uri": ["'self'"],
  "object-src": ["'none'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
  "script-src": ["'self'"],
  "script-src-attr": ["'none'"],
  "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
  "font-src": ["'self'", "https://fonts.gstatic.com", "data:"],
  "img-src": ["'self'", "data:", "blob:", "https://images.unsplash.com"],
  "connect-src": ["'self'"],
  "frame-src": ["'none'"],
  "worker-src": ["'self'"],
  "manifest-src": ["'self'"],
};

function serializeDirectives(directives, { isProd = false } = {}) {
  const parts = Object.entries(directives).map(([k, vals]) => `${k} ${vals.join(" ")}`);
  if (isProd) parts.push("upgrade-insecure-requests");
  return parts.join("; ");
}

function buildCspPolicy({ studio = false, isProd = false } = {}) {
  return serializeDirectives(studio ? STUDIO_DIRECTIVES : STOREFRONT_DIRECTIVES, { isProd });
}

function createCspMiddleware({ config }) {
  const isProd = Boolean(config?.isProd);
  const reportOnly = Boolean(config?.cspReportOnly);
  const headerName = reportOnly ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";
  const storefrontValue = buildCspPolicy({ studio: false, isProd });
  const studioValue = buildCspPolicy({ studio: true, isProd });

  return function cspMiddleware(req, res, next) {
    res.setHeader(headerName, isStudioPath(req) ? studioValue : storefrontValue);
    next();
  };
}

module.exports = {
  STOREFRONT_DIRECTIVES,
  STUDIO_DIRECTIVES,
  isStudioPath,
  buildCspPolicy,
  createCspMiddleware,
};
