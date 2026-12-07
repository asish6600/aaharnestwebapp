const express = require("express");
const {
  OTP_TTL_MS,
  OTP_COOLDOWN_MS,
  OTP_MAX_ATTEMPTS,
  generateOtp,
  hashMobileOtp,
  verifyMobileOtpHash,
} = require("../security/otp");
const { clearAuthCookies } = require("../security/csrf");
const { normalizeIndianMobile } = require("../services/sms-service");
const {
  addressSchema,
  profileUpdateSchema,
  preferencesSchema,
  mobileRequestSchema,
  mobileVerifySchema,
  parseBody,
} = require("../validators/schemas");

function createAccountRouter({
  db,
  config,
  userRepo,
  cartRepo,
  loyaltyService,
  sessionService,
  smsService,
  authMiddleware,
}) {
  const router = express.Router();

  router.get("/coins/config", async (_req, res, next) => {
    try {
      const c = await loyaltyService.getConfig();
      res.json({
        enabled: c.enabled,
        earn_pct: c.earn_pct,
        coin_value: c.coin_value,
        max_redeem_pct: c.max_redeem_pct,
        min_redeem: c.min_redeem,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/me/coins", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      res.json(await loyaltyService.wallet(req.user.id));
    } catch (err) {
      next(err);
    }
  });

  router.get("/me/coins/quote", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const cart = await cartRepo.getOrCreateCart(`user:${req.user.id}`);
      const priced = await cartRepo.priceItems(cart.items || []);
      res.json(await loyaltyService.quote(req.user.id, priced.subtotal));
    } catch (err) {
      next(err);
    }
  });

  router.put("/me/profile", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const fields = parseBody(profileUpdateSchema, req.body);
      const updated = await userRepo.updateProfile(req.user.id, fields);
      res.json({ user: userRepo.publicUser(updated) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/me/preferences", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      res.json({ preferences: await userRepo.getPreferences(req.user.id) });
    } catch (err) {
      next(err);
    }
  });

  router.put("/me/preferences", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const fields = parseBody(preferencesSchema, req.body);
      res.json({ preferences: await userRepo.setPreferences(req.user.id, fields) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/me/addresses", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      res.json({ addresses: await userRepo.listAddresses(req.user.id) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/me/addresses", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const body = parseBody(addressSchema, req.body);
      res.json({ address: await userRepo.addAddress(req.user.id, body) });
    } catch (err) {
      next(err);
    }
  });

  router.put("/me/addresses/:id", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const body = parseBody(addressSchema, req.body);
      const updated = await userRepo.updateAddress(req.user.id, req.params.id, body);
      if (!updated) return res.status(404).json({ detail: "Address not found." });
      return res.json({ address: updated });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/me/addresses/:id/default", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const ok = await userRepo.setDefaultAddress(req.user.id, req.params.id);
      if (!ok) return res.status(404).json({ detail: "Address not found." });
      return res.json({ status: "ok" });
    } catch (err) {
      return next(err);
    }
  });

  router.delete("/me/addresses/:id", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      await userRepo.deleteAddress(req.user.id, req.params.id);
      res.json({ status: "ok" });
    } catch (err) {
      next(err);
    }
  });

  router.get("/me/wishlist", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      res.json({ wishlist: await userRepo.getWishlist(req.user.id) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/me/wishlist", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const slug = String(req.body?.product_slug || "").trim();
      if (!slug) return res.status(400).json({ detail: "Product slug is required." });
      const ok = await userRepo.addWishlist(req.user.id, slug);
      if (!ok) return res.status(404).json({ detail: "Product not found." });
      return res.json({ status: "ok" });
    } catch (err) {
      return next(err);
    }
  });

  router.delete("/me/wishlist/:slug", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      await userRepo.removeWishlist(req.user.id, req.params.slug);
      res.json({ status: "ok" });
    } catch (err) {
      next(err);
    }
  });

  router.get("/me/saved-recipes", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      res.json({ saved: await userRepo.getSavedRecipes(req.user.id) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/me/saved-recipes", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const slug = String(req.body?.recipe_slug || "").trim();
      if (!slug) return res.status(400).json({ detail: "Recipe slug is required." });
      const ok = await userRepo.addSavedRecipe(req.user.id, slug);
      if (!ok) return res.status(404).json({ detail: "Recipe not found." });
      return res.json({ status: "ok" });
    } catch (err) {
      return next(err);
    }
  });

  router.delete("/me/saved-recipes/:slug", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      await userRepo.removeSavedRecipe(req.user.id, req.params.slug);
      res.json({ status: "ok" });
    } catch (err) {
      next(err);
    }
  });

  router.post("/me/mobile/request", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      if (req.user.mobile_verified) {
        return res.status(409).json({
          detail: "Your verified mobile number can't be changed here. Please contact support to correct it.",
        });
      }
      const { mobile: rawMobile } = parseBody(mobileRequestSchema, req.body);
      const mobile = normalizeIndianMobile(rawMobile);
      if (!mobile) {
        return res.status(400).json({ detail: "Please enter a valid 10-digit Indian mobile number." });
      }
      const existingClaim = await db
        .collection("mobile_claims")
        .findOne({ mobile }, { projection: { _id: 0 } });
      if (existingClaim && existingClaim.user_id !== req.user.id) {
        return res.status(400).json({
          detail: "This mobile number is already linked to another AaharNest account.",
        });
      }

      const hourAgo = new Date(Date.now() - 3600 * 1000).toISOString();
      const recent = await db
        .collection("mobile_otps")
        .find({ user_id: req.user.id, created_at: { $gte: hourAgo } }, { projection: { _id: 0 } })
        .sort({ created_at: -1 })
        .limit(10)
        .toArray();
      if (recent.length && Date.now() - new Date(recent[0].created_at).getTime() < OTP_COOLDOWN_MS) {
        return res.status(400).json({ detail: "Please wait a minute before requesting another code." });
      }
      if (recent.length >= 5) {
        return res.status(400).json({ detail: "Too many codes requested. Please try again in an hour." });
      }

      const code = generateOtp();
      const now = new Date();
      await db.collection("mobile_otps").updateMany({ user_id: req.user.id, used: false }, { $set: { used: true } });
      const otpDoc = {
        user_id: req.user.id,
        mobile,
        hash: hashMobileOtp(code, req.user.id, config),
        attempts: 0,
        used: false,
        created_at: now.toISOString(),
        expires_at: new Date(now.getTime() + OTP_TTL_MS).toISOString(),
        provider: smsService.providerName,
      };
      await db.collection("mobile_otps").insertOne(otpDoc);

      try {
        await smsService.sendOtp(mobile, code);
      } catch (err) {
        await db.collection("mobile_otps").updateOne({ user_id: req.user.id, created_at: otpDoc.created_at }, { $set: { used: true } });
        return res.status(err.statusCode || 503).json({
          detail: "We couldn't send the code right now. Please try again shortly.",
        });
      }

      return res.json({
        sent: true,
        masked: `+91 •••••• ${mobile.slice(-4)}`,
        expires_in_min: 10,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/me/mobile/verify", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      if (req.user.mobile_verified) {
        return res.status(409).json({ detail: "Your mobile number is already verified." });
      }
      const { code } = parseBody(mobileVerifySchema, req.body);
      const otp = await db
        .collection("mobile_otps")
        .findOne({ user_id: req.user.id, used: false }, { sort: { created_at: -1 } });
      if (!otp || new Date(otp.expires_at).getTime() <= Date.now()) {
        return res.status(400).json({ detail: "This code has expired. Please request a new one." });
      }
      if ((otp.attempts || 0) >= OTP_MAX_ATTEMPTS) {
        return res.status(429).json({ detail: "Too many wrong attempts. Please request a new code." });
      }
      if (!verifyMobileOtpHash(otp.hash, code, req.user.id, config)) {
        await db.collection("mobile_otps").findOneAndUpdate(
          { _id: otp._id, used: false, attempts: { $lt: OTP_MAX_ATTEMPTS } },
          { $inc: { attempts: 1 } }
        );
        return res.status(400).json({ detail: "That code isn't right. Please check and try again." });
      }

      const claimedOtp = await db.collection("mobile_otps").findOneAndUpdate(
        { _id: otp._id, used: false, attempts: { $lt: OTP_MAX_ATTEMPTS } },
        { $set: { used: true, consumed_at: new Date().toISOString() } },
        { returnDocument: "after" }
      );
      if (!claimedOtp) {
        return res.status(400).json({ detail: "This code has already been used. Please request a new one." });
      }
      await db.collection("mobile_otps").updateMany({ user_id: req.user.id, used: false }, { $set: { used: true } });

      try {
        await db.collection("mobile_claims").insertOne({
          mobile: claimedOtp.mobile,
          user_id: req.user.id,
          at: new Date().toISOString(),
        });
      } catch (err) {
        if (err && err.code === 11000) {
          return res.status(400).json({
            detail: "This mobile number is already linked to another AaharNest account.",
          });
        }
        throw err;
      }

      await db.collection("users").updateOne(
        { id: req.user.id, mobile_verified: { $ne: true } },
        { $set: { mobile: claimedOtp.mobile, mobile_verified: true, mobile_verified_at: new Date().toISOString() } }
      );
      return res.json({ mobile: claimedOtp.mobile, mobile_verified: true });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/me/delete", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const deletionDate = await userRepo.scheduleDeletion(req.user.id);
      await sessionService.revokeAllSessions(req.user.id);
      clearAuthCookies(req, res, config);
      res.json({ status: "scheduled", deletion_date: deletionDate });
    } catch (err) {
      next(err);
    }
  });

  router.post("/me/delete/cancel", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      await userRepo.cancelDeletion(req.user.id);
      res.json({ status: "ok" });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createAccountRouter,
};
