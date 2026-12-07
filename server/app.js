const express = require("express");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const { createApiRouter } = require("./routes");
const { createSeoPublicRouter } = require("./routes/seo-public");
const { createSsrHtmlHandler } = require("./services/seo-html");
const { createCspMiddleware } = require("./security/csp");
const { createTrustProxyFn } = require("./security/rate-limit");
const { ROOT_DIR } = require("./config/env");

const STATIC_PREFIXES = ["/images/", "/static/", "/brand/"];
const STATIC_EXT_RE = /\.(?:avif|webp|png|jpe?g|gif|svg|ico|css|js|map|json|woff2?|ttf|eot|txt|xml)$/i;

function isStaticAssetPath(reqPath) {
  return STATIC_PREFIXES.some((p) => reqPath.startsWith(p)) || STATIC_EXT_RE.test(reqPath);
}

function createApp({
  config,
  getDbState,
  emailTransport = null,
  smsTransport = null,
  razorpayTransport = null,
  rateLimiter = null,
  buildDir = path.join(ROOT_DIR, "frontend", "build"),
}) {
  const app = express();

  app.disable("x-powered-by");
  app.set(
    "trust proxy",
    config.trustedProxyHops > 0
      ? createTrustProxyFn(config.trustedProxyHops, config.trustedProxyIps)
      : false
  );

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      hsts: config.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
    })
  );
  app.use(createCspMiddleware({ config }));

  if (config.corsOrigins.length > 0) {
    const allowSet = new Set(config.corsOrigins);
    app.use(
      cors({
        origin(origin, cb) {
          if (!origin || allowSet.has(origin)) return cb(null, true);
          return cb(null, false);
        },
        credentials: true,
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "X-CSRF-Token", "X-Studio-CSRF", "Authorization", "X-Idempotency-Key"],
      })
    );
  }

  app.use(
    express.json({
      limit: "2mb",
      verify(req, _res, buf) {
        req.rawBody = buf;
      },
    })
  );
  app.use(cookieParser());

  // Mount dynamic robots.txt, sitemap.xml, ads.txt, X-Robots-Tag, and 301 legal redirects
  // before /api, express.static, and STATIC_EXT_RE / SPA fallback.
  app.use(createSeoPublicRouter({ config, getDbState, mountRootDirectives: true }));

  app.use(
    "/api",
    createApiRouter({ config, getDbState, emailTransport, smsTransport, razorpayTransport, rateLimiter })
  );

  if (fs.existsSync(buildDir)) {
    const ssrHtmlHandler = createSsrHtmlHandler({ config, getDbState, buildDir });

    // Serve root and explicit /index.html through SSR metadata injection rather than express.static.
    app.get(["/", "/index.html"], ssrHtmlHandler);

    app.use(
      express.static(buildDir, {
        index: false,
        maxAge: "1d",
        setHeaders: (res, filePath) => {
          if (filePath.endsWith(".html")) {
            res.setHeader("Cache-Control", "no-cache");
          }
        },
      })
    );

    app.get("/{*path}", (req, res, next) => {
      if (req.path === "/api" || req.path.startsWith("/api/")) return next();
      if (isStaticAssetPath(req.path)) {
        return res.status(404).type("text/plain").send("Asset not found");
      }
      return ssrHtmlHandler(req, res, next);
    });
  } else {
    app.get("/{*path}", (req, res, next) => {
      if (req.path.startsWith("/api/")) return next();
      if (isStaticAssetPath(req.path)) {
        return res.status(404).type("text/plain").send("Asset not found");
      }
      return res
        .status(503)
        .send("Frontend build not found. Run `yarn --cwd frontend build` to build the AaharNest storefront.");
    });
  }

  app.use((err, _req, res, _next) => {
    const status = Number(err?.statusCode) || (err?.type === "entity.parse.failed" ? 400 : 500);
    if (status >= 500 && status !== 503) {
      console.error("[AaharNest server error]", err?.message || err);
    }
    const detail =
      status >= 500 && !(status === 503 && err?.detail)
        ? "Internal server error"
        : err?.detail || err?.message || "Request could not be completed.";
    res.status(status).json({ detail });
  });

  return app;
}

module.exports = {
  createApp,
};
