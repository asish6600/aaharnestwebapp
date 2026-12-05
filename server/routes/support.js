const express = require("express");
const { rateLimitMiddleware, clientIp } = require("../security/rate-limit");
const {
  otpRequestSchema,
  supportFormSchema,
  chatStartSchema,
  chatMessageSchema,
  pageviewSchema,
  parseBody,
} = require("../validators/schemas");

function createSupportRouter({ config, userRepo, supportRepo, authMiddleware, rateLimiter }) {
  const router = express.Router();
  const hops = config.trustedProxyHops;

  router.post(
    "/newsletter",
    rateLimitMiddleware(rateLimiter, {
      max: 5,
      windowSeconds: 600,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `news:${ip}`,
    }),
    async (req, res, next) => {
      try {
        const { email } = parseBody(otpRequestSchema, req.body);
        await userRepo.subscribeNewsletter(email);
        res.json({ status: "ok", message: "You're on the list. Welcome to the AaharNest table." });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/support",
    rateLimitMiddleware(rateLimiter, {
      max: 5,
      windowSeconds: 600,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `support:${ip}`,
    }),
    async (req, res, next) => {
      try {
        const input = parseBody(supportFormSchema, req.body);
        if (input.website) return res.json({ status: "ok" });
        if (input.message.length < 5) {
          return res.status(400).json({ detail: "Please add a little more detail to your message." });
        }
        await supportRepo.createSupportRequest(input);
        return res.json({
          status: "ok",
          message: "Thanks for reaching out. AaharNest Support will get back to you soon.",
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post(
    "/support/chat/start",
    rateLimitMiddleware(rateLimiter, {
      max: 10,
      windowSeconds: 600,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `botstart:${ip}`,
    }),
    authMiddleware.attachOptionalUser,
    async (req, res, next) => {
      try {
        const input = parseBody(chatStartSchema, req.body);
        res.json(await supportRepo.startChat(input, req.user));
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/support/chat/:id", async (req, res, next) => {
    try {
      const chat = await supportRepo.getChat(req.params.id);
      if (!chat) return res.status(404).json({ detail: "Chat not found. Please start a new chat." });
      return res.json(chat);
    } catch (err) {
      return next(err);
    }
  });

  router.post("/support/chat/:id/message", async (req, res, next) => {
    try {
      const ip = clientIp(req, hops);
      if (
        !rateLimiter.check(`botmsg:${req.params.id}`, 40, 600) ||
        !rateLimiter.check(`botmsg-ip:${ip}`, 80, 600)
      ) {
        return res.status(429).json({ detail: "Too many attempts. Please wait a little and try again." });
      }
      const input = parseBody(chatMessageSchema, req.body);
      const out = await supportRepo.addChatMessage(req.params.id, input);
      if (!out) return res.status(404).json({ detail: "Chat not found. Please start a new chat." });
      return res.json(out);
    } catch (err) {
      return next(err);
    }
  });

  router.get("/support/tickets/:number", async (req, res, next) => {
    try {
      const chatId = String(req.query.chat_id || "").trim();
      if (!chatId) return res.status(400).json({ detail: "chat_id is required." });
      const out = await supportRepo.getTicketForChat(req.params.number, chatId);
      if (out.error) return res.status(out.error).json({ detail: out.detail });
      return res.json({ ticket: out.ticket });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/config/maps", (_req, res) => {
    res.json({ key: supportRepo.mapsKey });
  });

  router.get("/site-integrations", async (_req, res, next) => {
    try {
      res.json(await supportRepo.getSiteIntegrations());
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/track/pageview",
    rateLimitMiddleware(rateLimiter, {
      max: 120,
      windowSeconds: 60,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `pv:${ip}`,
    }),
    async (req, res, next) => {
      try {
        const input = parseBody(pageviewSchema, req.body);
        await supportRepo.recordPageView(input);
        res.status(204).end();
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/content/faqs", async (_req, res, next) => {
    try {
      res.json({ items: await supportRepo.listFaqs() });
    } catch (err) {
      next(err);
    }
  });

  router.get("/content/legal/:slug", async (req, res, next) => {
    try {
      const page = await supportRepo.getLegalOverride(req.params.slug);
      if (!page) return res.status(404).json({ detail: "No published override" });
      return res.json(page);
    } catch (err) {
      return next(err);
    }
  });

  router.get("/content/trust-marks", async (req, res, next) => {
    try {
      const host = String(req.get("x-forwarded-host") || req.get("host") || "").split(":")[0].toLowerCase();
      const preview = !config.isProd && (host === "localhost" || host === "127.0.0.1");
      res.json(await supportRepo.getTrustMarks(preview));
    } catch (err) {
      next(err);
    }
  });

  router.get("/seo/product/:slug", async (req, res, next) => {
    try {
      const seo = await supportRepo.getProductSeo(req.params.slug, req.query.lang);
      if (!seo) return res.status(404).json({ detail: "Product not found" });
      return res.json(seo);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = {
  createSupportRouter,
};
