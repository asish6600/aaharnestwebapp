const express = require("express");
const { rateLimitMiddleware, clientIp } = require("../security/rate-limit");
const { orderCreateSchema, pincodeSchema, parseBody } = require("../validators/schemas");

function createCheckoutRouter({ db, config, checkoutService, authMiddleware, rateLimiter }) {
  const router = express.Router();
  const hops = config.trustedProxyHops;
  const pinCache = new Map();

  router.get("/payments/config", (_req, res) => {
    res.json({
      razorpay_enabled: false,
      mode: null,
      hold_minutes: 30,
    });
  });

  router.all("/payments/razorpay/{*path}", (_req, res) => {
    res.status(501).json({ detail: "Razorpay online payment integration is scheduled for Phase 3." });
  });

  router.post("/payments/switch-to-cod", (_req, res) => {
    res.status(501).json({ detail: "Online payment switching is scheduled for Phase 3." });
  });

  router.post(
    "/serviceability",
    rateLimitMiddleware(rateLimiter, {
      max: 60,
      windowSeconds: 60,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `srv:${ip}`,
    }),
    async (req, res, next) => {
      try {
        const { pin } = parseBody(pincodeSchema, req.body);
        const cfg = await db
          .collection("app_config")
          .findOne({ key: "serviceability" }, { projection: { _id: 0 } });
        const blocked = Array.isArray(cfg?.blocked_prefixes) ? cfg.blocked_prefixes : [];
        if (blocked.some((b) => pin.startsWith(b))) {
          return res.json({
            serviceable: false,
            cod: false,
            message: `We're not delivering to ${pin} yet.`,
          });
        }
        return res.json({
          serviceable: true,
          cod: true,
          message: `Delivery available to ${pin}.`,
          eta_days: "3–6",
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.get("/pincode/:pin", async (req, res) => {
    const pin = String(req.params.pin || "").trim();
    if (!/^[1-9][0-9]{5}$/.test(pin)) {
      return res.status(400).json({ detail: "Enter a valid 6-digit PIN code." });
    }
    const ip = clientIp(req, hops);
    if (!rateLimiter.check(`pin:${ip}`, 60, 60)) {
      return res.status(429).json({ detail: "Too many attempts. Please wait a little and try again." });
    }
    if (pinCache.has(pin)) {
      return res.json(pinCache.get(pin));
    }

    let out = { pin, found: false };
    try {
      const resp = await fetch(`https://api.postalpincode.in/pincode/${pin}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (resp.ok) {
        const data = await resp.json();
        const offices = data?.[0]?.PostOffice || [];
        if (offices.length) {
          const o = offices.find((x) => x.DeliveryStatus === "Delivery") || offices[0];
          const block = String(o.Block || "").trim();
          out = {
            pin,
            found: true,
            district: o.District || "",
            city: block && block.toUpperCase() !== "NA" ? block : o.District || "",
            state: String(o.State || "").replace(/\band\b/g, "&"),
          };
        }
      }
    } catch {
      return res.json({ pin, found: false });
    }

    if (pinCache.size > 5000) pinCache.clear();
    pinCache.set(pin, out);
    return res.json(out);
  });

  router.post(
    "/orders",
    authMiddleware.requireAuth,
    rateLimitMiddleware(rateLimiter, {
      max: 15,
      windowSeconds: 300,
      trustedProxyHops: hops,
      keyFn: (req, ip) => `order:${req.user?.id || ip}`,
    }),
    async (req, res, next) => {
      try {
        const input = parseBody(orderCreateSchema, req.body);
        const idemHeader = req.get("X-Idempotency-Key");
        const idempotencyKey =
          idemHeader && /^[A-Za-z0-9_.:-]{8,128}$/.test(idemHeader.trim())
            ? idemHeader.trim()
            : undefined;
        const { order } = await checkoutService.placeOrder({
          user: req.user,
          input,
          idempotencyKey,
        });
        return res.json({ order });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.get("/orders", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const orders = await db
        .collection("orders")
        .find({ user_id: req.user.id }, { projection: { _id: 0 } })
        .sort({ created_at: -1 })
        .limit(100)
        .toArray();
      res.json({ orders });
    } catch (err) {
      next(err);
    }
  });

  router.get("/orders/:orderNumber", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const order = await db
        .collection("orders")
        .findOne(
          { order_number: req.params.orderNumber, user_id: req.user.id },
          { projection: { _id: 0 } }
        );
      if (!order) return res.status(404).json({ detail: "Order not found" });
      return res.json({ order });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/orders/:orderNumber/invoice", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const order = await db
        .collection("orders")
        .findOne(
          { order_number: req.params.orderNumber, user_id: req.user.id },
          { projection: { _id: 1 } }
        );
      if (!order) return res.status(404).json({ detail: "Order not found" });
      return res.status(501).json({ detail: "PDF tax invoice generation is scheduled for Phase 3." });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = {
  createCheckoutRouter,
};
