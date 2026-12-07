const express = require("express");
const { CHAT_COOKIE, setChatCookie, clearChatCookie } = require("../security/csrf");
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

  function extractChatToken(req) {
    const fromCookie = req.cookies?.[CHAT_COOKIE];
    if (fromCookie) return fromCookie;
    const fromHdr = req.get("X-Chat-Token");
    return fromHdr ? String(fromHdr).trim() : null;
  }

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
        const { payload, capabilityToken } = await supportRepo.startChat(input, req.user);
        setChatCookie(req, res, config, capabilityToken);
        res.json(payload);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    "/support/chat/current",
    rateLimitMiddleware(rateLimiter, {
      max: 60,
      windowSeconds: 60,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `botcur:${ip}`,
    }),
    authMiddleware.attachOptionalUser,
    async (req, res, next) => {
      try {
        const out = await supportRepo.getCurrentChat({
          user: req.user,
          chatToken: extractChatToken(req),
        });
        if (out.clearCookie) clearChatCookie(req, res, config);
        return res.json({
          active: out.active,
          chat_id: out.chat_id || null,
          customer: out.customer || null,
          lang: out.lang || null,
          messages: out.messages || [],
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.get(
    "/support/chat/:id",
    rateLimitMiddleware(rateLimiter, {
      max: 60,
      windowSeconds: 60,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `botget:${ip}`,
    }),
    authMiddleware.attachOptionalUser,
    async (req, res, next) => {
      try {
        const out = await supportRepo.getChat(req.params.id, {
          user: req.user,
          chatToken: extractChatToken(req),
        });
        if (out.error) return res.status(out.error).json({ detail: out.detail });
        return res.json(out.chat);
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post(
    "/support/chat/:id/message",
    authMiddleware.attachOptionalUser,
    async (req, res, next) => {
      try {
        const ip = clientIp(req, hops);
        if (
          !rateLimiter.check(`botmsg:${req.params.id}`, 40, 600) ||
          !rateLimiter.check(`botmsg-ip:${ip}`, 80, 600)
        ) {
          return res.status(429).json({ detail: "Too many attempts. Please wait a little and try again." });
        }
        const input = parseBody(chatMessageSchema, req.body);
        const out = await supportRepo.addChatMessage(req.params.id, input, {
          user: req.user,
          chatToken: extractChatToken(req),
        });
        if (out.error) return res.status(out.error).json({ detail: out.detail });
        return res.json(out);
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post(
    "/support/chat/:id/close",
    rateLimitMiddleware(rateLimiter, {
      max: 30,
      windowSeconds: 600,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `botclose:${ip}`,
    }),
    authMiddleware.attachOptionalUser,
    async (req, res, next) => {
      try {
        const out = await supportRepo.revokeChat(req.params.id, {
          user: req.user,
          chatToken: extractChatToken(req),
        });
        clearChatCookie(req, res, config);
        if (out.error) return res.status(out.error).json({ detail: out.detail });
        return res.json(out);
      } catch (err) {
        return next(err);
      }
    }
  );

  router.get(
    "/support/tickets/:number",
    rateLimitMiddleware(rateLimiter, {
      max: 30,
      windowSeconds: 600,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `tktlook:${ip}`,
    }),
    authMiddleware.attachOptionalUser,
    async (req, res, next) => {
      try {
        const chatId = String(req.query.chat_id || "").trim();
        const out = await supportRepo.getTicketForChat(req.params.number, chatId, {
          user: req.user,
          chatToken: extractChatToken(req),
        });
        if (out.error) return res.status(out.error).json({ detail: out.detail });
        return res.json({ ticket: out.ticket });
      } catch (err) {
        return next(err);
      }
    }
  );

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
