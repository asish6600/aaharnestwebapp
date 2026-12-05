const express = require("express");
const crypto = require("crypto");
const {
  GUEST_COOKIE,
  LEGACY_GUEST_COOKIE,
  cookieOptions,
  ensureCsrfCookie,
} = require("../security/csrf");
const { rateLimitMiddleware } = require("../security/rate-limit");
const { cartAddSchema, cartUpdateSchema, comboAddSchema, parseBody } = require("../validators/schemas");

function createCartRouter({ config, cartRepo, authMiddleware, rateLimiter }) {
  const router = express.Router();
  const cartMutationLimit = rateLimitMiddleware(rateLimiter, {
    max: 60,
    windowSeconds: 60,
    trustedProxyHops: config.trustedProxyHops,
    keyFn: (_req, ip) => `cart:${ip}`,
  });

  function resolveCartKey(req, res) {
    if (req.user) {
      return `user:${req.user.id}`;
    }
    let guestId = req.cookies?.[GUEST_COOKIE] || req.cookies?.[LEGACY_GUEST_COOKIE];
    if (!guestId) {
      guestId = crypto.randomUUID();
      res.cookie(
        GUEST_COOKIE,
        guestId,
        cookieOptions(req, config, { httpOnly: true, maxAge: 60 * 86400 * 1000 })
      );
    }
    return `guest:${guestId}`;
  }

  router.get("/", authMiddleware.attachOptionalUser, async (req, res, next) => {
    try {
      ensureCsrfCookie(req, res, config);
      const key = resolveCartKey(req, res);
      const cart = await cartRepo.getOrCreateCart(key);
      res.json(await cartRepo.priceItems(cart.items || []));
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/items",
    cartMutationLimit,
    authMiddleware.attachOptionalUser,
    async (req, res, next) => {
      try {
        const { slug, qty } = parseBody(cartAddSchema, req.body);
        const key = resolveCartKey(req, res);
        res.json(await cartRepo.addItem(key, slug, qty));
      } catch (err) {
        next(err);
      }
    }
  );

  router.put(
    "/items/:slug",
    cartMutationLimit,
    authMiddleware.attachOptionalUser,
    async (req, res, next) => {
      try {
        const { qty } = parseBody(cartUpdateSchema, req.body);
        const key = resolveCartKey(req, res);
        res.json(await cartRepo.updateItem(key, req.params.slug, qty));
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/items/:slug",
    cartMutationLimit,
    authMiddleware.attachOptionalUser,
    async (req, res, next) => {
      try {
        const key = resolveCartKey(req, res);
        res.json(await cartRepo.deleteItem(key, req.params.slug));
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/combo",
    cartMutationLimit,
    authMiddleware.attachOptionalUser,
    async (req, res, next) => {
      try {
        const { items } = parseBody(comboAddSchema, req.body);
        const key = resolveCartKey(req, res);
        res.json(await cartRepo.addCustomCombo(key, items));
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}

module.exports = {
  createCartRouter,
};
