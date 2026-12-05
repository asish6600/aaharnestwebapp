const express = require("express");
const { verifyCsrf } = require("../security/csrf");
const { createRateLimiterStore } = require("../security/rate-limit");
const { createSessionService } = require("../security/session");
const { createAuthMiddleware } = require("../middleware/auth");
const { createEmailService } = require("../services/email-service");
const { createSmsService } = require("../services/sms-service");
const { createLoyaltyService } = require("../services/loyalty-service");
const { createSearchService } = require("../services/search-service");
const { createCheckoutService } = require("../services/checkout-service");
const { createCatalogRepo } = require("../repositories/catalog-repo");
const { createCartRepo } = require("../repositories/cart-repo");
const { createUserRepo } = require("../repositories/user-repo");
const { createReviewRepo } = require("../repositories/review-repo");
const { createSupportRepo } = require("../repositories/support-repo");
const { createHealthRouter } = require("./health");
const { createAuthRouter } = require("./auth");
const { createCatalogRouter } = require("./catalog");
const { createCartRouter } = require("./cart");
const { createCheckoutRouter } = require("./checkout");
const { createAccountRouter } = require("./account");
const { createReviewsRouter } = require("./reviews");
const { createSupportRouter } = require("./support");

function createApiRouter({ config, getDbState, emailTransport = null, smsTransport = null, rateLimiter = null }) {
  const router = express.Router();
  const limiter = rateLimiter || createRateLimiterStore();

  // Security headers for sensitive API paths
  router.use((req, res, next) => {
    const p = req.path;
    if (
      p.startsWith("/auth") ||
      p.startsWith("/me") ||
      p.startsWith("/orders") ||
      p.startsWith("/admin") ||
      p.startsWith("/studio")
    ) {
      res.setHeader("Cache-Control", "no-store");
    }
    if (p.startsWith("/admin") || p.startsWith("/studio")) {
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader("Referrer-Policy", "same-origin");
    }
    next();
  });

  // Always-available infrastructure endpoints (health, CSRF token bootstrap, media, robots)
  router.use(createHealthRouter({ config, getDbState }));

  // Enforce double-submit CSRF on all state-changing API routes
  router.use(verifyCsrf);

  // Lazy per-request DB binding so startup cleanly handles missing/reconnecting DB (never in-memory fallback!)
  let wiredDb = null;
  let subRouter = null;

  function buildSubRouter(state) {
    const { client, db } = state;
    const emailService = createEmailService({ config, transport: emailTransport });
    const smsService = createSmsService({ config, transport: smsTransport });
    const sessionService = createSessionService({ db, config });
    const authMiddleware = createAuthMiddleware({ sessionService });
    const loyaltyService = createLoyaltyService({ db });
    const searchService = createSearchService({ db });
    const catalogRepo = createCatalogRepo({ db, searchService });
    const cartRepo = createCartRepo({ db });
    const userRepo = createUserRepo({ db });
    const reviewRepo = createReviewRepo({ db });
    const supportRepo = createSupportRepo({ db, config });
    const checkoutService = createCheckoutService({
      client,
      db,
      loyaltyService,
      supportsTransactions: () => Boolean(getDbState()?.supportsTransactions),
    });

    const r = express.Router();
    r.use(
      "/auth",
      createAuthRouter({
        db,
        config,
        userRepo,
        cartRepo,
        sessionService,
        emailService,
        authMiddleware,
        rateLimiter: limiter,
      })
    );
    r.use("/", createCatalogRouter({ db, catalogRepo, searchService, authMiddleware }));
    r.use("/cart", createCartRouter({ config, cartRepo, authMiddleware, rateLimiter: limiter }));
    r.use("/", createCheckoutRouter({ db, config, checkoutService, authMiddleware, rateLimiter: limiter }));
    r.use(
      "/",
      createAccountRouter({
        db,
        config,
        userRepo,
        cartRepo,
        loyaltyService,
        sessionService,
        smsService,
        authMiddleware,
      })
    );
    r.use("/", createReviewsRouter({ reviewRepo, authMiddleware }));
    r.use("/", createSupportRouter({ config, userRepo, supportRepo, authMiddleware, rateLimiter: limiter }));

    // Phase 3 / Phase 4 reserved route placeholders (never fake success)
    r.all("/studio/auth/me", (_req, res) => {
      res.status(401).json({ detail: "Not signed in to Admin Studio." });
    });
    r.all("/studio/{*path}", (_req, res) => {
      res.status(501).json({ detail: "Admin Studio endpoints are scheduled for Phase 4." });
    });
    r.all("/admin/{*path}", (_req, res) => {
      res.status(501).json({ detail: "Admin endpoints are scheduled for Phase 4." });
    });

    return r;
  }

  router.use((req, res, next) => {
    const state = getDbState();
    if (!state || !state.connected || !state.db) {
      return res.status(503).json({ detail: "Database is unavailable." });
    }
    if (wiredDb !== state.db || !subRouter) {
      wiredDb = state.db;
      subRouter = buildSubRouter(state);
    }
    return subRouter(req, res, next);
  });

  // Explicit JSON 404 for unmatched /api/* endpoints
  router.use((_req, res) => {
    res.status(404).json({ detail: "API endpoint not found" });
  });

  return router;
}

module.exports = {
  createApiRouter,
};
