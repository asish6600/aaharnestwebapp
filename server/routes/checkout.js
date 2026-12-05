const crypto = require("crypto");
const express = require("express");
const { rateLimitMiddleware, clientIp } = require("../security/rate-limit");
const {
  orderCreateSchema,
  orderRefSchema,
  orderCancelSchema,
  razorpayVerifySchema,
  razorpayFailSchema,
  pincodeSchema,
  parseBody,
} = require("../validators/schemas");

function createCheckoutRouter({
  db,
  config,
  checkoutService,
  razorpayService,
  invoiceService,
  authMiddleware,
  rateLimiter,
}) {
  const router = express.Router();
  const hops = config.trustedProxyHops;
  const pinCache = new Map();

  router.get("/payments/config", (_req, res) => {
    res.json(razorpayService.publicConfig());
  });

  router.post(
    "/payments/razorpay/order",
    authMiddleware.requireAuth,
    rateLimitMiddleware(rateLimiter, {
      max: 20,
      windowSeconds: 600,
      trustedProxyHops: hops,
      keyFn: (req, ip) => `rzp-order:${req.user?.id || ip}`,
    }),
    async (req, res, next) => {
      try {
        const { order_number } = parseBody(orderRefSchema, req.body);
        res.json(await checkoutService.createRetryGatewayOrder({ user: req.user, orderNumber: order_number }));
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/payments/razorpay/verify",
    authMiddleware.requireAuth,
    rateLimitMiddleware(rateLimiter, {
      max: 30,
      windowSeconds: 600,
      trustedProxyHops: hops,
      keyFn: (req, ip) => `rzp-verify:${req.user?.id || ip}`,
    }),
    async (req, res, next) => {
      try {
        const body = parseBody(razorpayVerifySchema, req.body);
        res.json(
          await checkoutService.verifyRazorpayPayment({
            user: req.user,
            orderNumber: body.order_number,
            razorpayOrderId: body.razorpay_order_id,
            razorpayPaymentId: body.razorpay_payment_id,
            razorpaySignature: body.razorpay_signature,
          })
        );
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/payments/razorpay/failed",
    authMiddleware.requireAuth,
    rateLimitMiddleware(rateLimiter, {
      max: 30,
      windowSeconds: 600,
      trustedProxyHops: hops,
      keyFn: (req, ip) => `rzp-fail:${req.user?.id || ip}`,
    }),
    async (req, res, next) => {
      try {
        const body = parseBody(razorpayFailSchema, req.body);
        res.json(
          await checkoutService.recordPaymentFailure({
            user: req.user,
            orderNumber: body.order_number,
            reason: body.reason,
            code: body.code,
            paymentId: body.payment_id,
            dismissed: body.dismissed,
          })
        );
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/payments/razorpay/cancel",
    authMiddleware.requireAuth,
    async (req, res, next) => {
      try {
        const { order_number } = parseBody(orderRefSchema, req.body);
        const order = await checkoutService.cancelUnpaidOrder({ user: req.user, orderNumber: order_number });
        res.json({ order });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/payments/switch-to-cod",
    authMiddleware.requireAuth,
    rateLimitMiddleware(rateLimiter, {
      max: 10,
      windowSeconds: 600,
      trustedProxyHops: hops,
      keyFn: (req, ip) => `rzp-cod:${req.user?.id || ip}`,
    }),
    async (req, res, next) => {
      try {
        const { order_number } = parseBody(orderRefSchema, req.body);
        res.json(await checkoutService.switchUnpaidToCod({ user: req.user, orderNumber: order_number }));
      } catch (err) {
        next(err);
      }
    }
  );

  async function handleRazorpayWebhook(req, res, next) {
    try {
      const sig = req.get("X-Razorpay-Signature") || "";
      const raw = req.rawBody !== undefined ? req.rawBody : JSON.stringify(req.body || {});
      if (!razorpayService.verifyWebhookSignature(raw, sig)) {
        return res.status(400).json({ detail: "Invalid webhook signature." });
      }
      const eventId = req.get("X-Razorpay-Event-Id") || null;
      const result = await checkoutService.handleWebhookEvent(req.body, eventId);
      return res.json({ ok: true, ...result });
    } catch (err) {
      return next(err);
    }
  }

  router.post("/studio/webhooks/razorpay", handleRazorpayWebhook);
  router.post("/webhooks/razorpay", handleRazorpayWebhook);

  router.post("/cron/payments-expire", async (req, res, next) => {
    try {
      const secret = String(config.webhookCronSecret || "").trim();
      const authHeader = String(req.get("Authorization") || "");
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const ok =
        secret &&
        token &&
        Buffer.byteLength(secret) === Buffer.byteLength(token) &&
        crypto.timingSafeEqual(Buffer.from(secret), Buffer.from(token));
      if (!ok) {
        return res.status(401).json({ detail: "Invalid cron authorization." });
      }
      const result = await checkoutService.expireStalePendingOrders({ sendReminders: true });
      return res.json({ accepted: true, ...result });
    } catch (err) {
      return next(err);
    }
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
        const result = await checkoutService.placeOrder({
          user: req.user,
          input,
          idempotencyKey,
        });
        return res.json(result);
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

  router.post("/orders/:orderNumber/cancel", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const { reason } = parseBody(orderCancelSchema, req.body);
      const out = await checkoutService.cancelOrderByCustomer({
        user: req.user,
        orderNumber: req.params.orderNumber,
        reason,
      });
      return res.json(out);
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
          { projection: { _id: 0 } }
        );
      if (!order) return res.status(404).json({ detail: "Order not found" });
      if (!invoiceService.isOrderInvoiceable(order)) {
        return res.status(409).json({ detail: "The invoice is issued once the payment is received." });
      }
      const { invoiceNo, pdfBuffer } = await invoiceService.generateInvoicePdf(order, req.user);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${invoiceNo}.pdf"`);
      return res.send(pdfBuffer);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = {
  createCheckoutRouter,
};
