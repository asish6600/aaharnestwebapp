const express = require("express");
const { hashPassword, verifyPassword } = require("../security/password");
const {
  OTP_TTL_MS,
  OTP_COOLDOWN_MS,
  OTP_MAX_ATTEMPTS,
  generateOtp,
  hashOtp,
  verifyOtpHash,
} = require("../security/otp");
const {
  GUEST_COOKIE,
  LEGACY_GUEST_COOKIE,
  setAuthCookies,
  clearAuthCookies,
} = require("../security/csrf");
const { rateLimitMiddleware, clientIp } = require("../security/rate-limit");
const {
  authCheckSchema,
  otpRequestSchema,
  otpVerifySchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  parseBody,
} = require("../validators/schemas");

function createAuthRouter({
  db,
  config,
  userRepo,
  cartRepo,
  sessionService,
  emailService,
  authMiddleware,
  rateLimiter,
}) {
  const router = express.Router();
  const hops = config.trustedProxyHops;

  function guestCartKey(req) {
    const g = req.cookies?.[GUEST_COOKIE] || req.cookies?.[LEGACY_GUEST_COOKIE];
    return g ? `guest:${g}` : null;
  }

  router.post(
    "/check",
    rateLimitMiddleware(rateLimiter, {
      max: 30,
      windowSeconds: 60,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `authcheck:${ip}`,
    }),
    async (req, res, next) => {
      try {
        parseBody(authCheckSchema, req.body);
        res.json({ ok: true, mode: "otp", exists: false, has_password: false });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/otp/request",
    rateLimitMiddleware(rateLimiter, {
      max: 10,
      windowSeconds: 60,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `otpreq:${ip}`,
    }),
    async (req, res, next) => {
      try {
        const { email } = parseBody(otpRequestSchema, req.body);
        if (!rateLimiter.check(`otpreq-email:${email}`, 5, 300)) {
          return res.status(429).json({ detail: "Too many attempts. Please wait a little and try again." });
        }

        const existingOtp = await db
          .collection("auth_otps")
          .findOne({ email }, { sort: { created_at: -1 } });
        if (existingOtp?.created_at) {
          const ageMs = Date.now() - new Date(existingOtp.created_at).getTime();
          if (ageMs < OTP_COOLDOWN_MS) {
            return res.status(429).json({ detail: "Please wait a moment before requesting another code." });
          }
        }

        const code = generateOtp();
        const now = new Date();
        const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

        await db.collection("auth_otps").deleteMany({ email });
        await db.collection("auth_otps").insertOne({
          email,
          otp_hash: await hashOtp(code),
          attempts: 0,
          purpose: "login",
          created_at: now.toISOString(),
          expires_at: expiresAt,
        });

        try {
          await emailService.sendEmail({
            to: email,
            subject: "Your AaharNest verification code",
            html: emailService.otpEmailHtml(code, "login"),
            idempotencyKey: `otp:${email}:${Math.floor(now.getTime() / 1000)}`,
          });
        } catch (err) {
          await db.collection("auth_otps").deleteMany({ email });
          return res.status(err.statusCode || 503).json({
            detail:
              err.statusCode === 400
                ? err.message
                : "We couldn't send the code right now. Please try again shortly.",
          });
        }

        return res.json({
          status: "sent",
          message: "If this email can receive mail, a 6-digit code is on its way.",
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post(
    "/otp/verify",
    rateLimitMiddleware(rateLimiter, {
      max: 20,
      windowSeconds: 60,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `otpver:${ip}`,
    }),
    async (req, res, next) => {
      try {
        const { email, code, name } = parseBody(otpVerifySchema, req.body);
        if (!rateLimiter.check(`otpver-email:${email}`, 10, 300)) {
          return res.status(429).json({ detail: "Too many attempts. Please wait a little and try again." });
        }

        const rec = await db
          .collection("auth_otps")
          .findOne({ email }, { sort: { created_at: -1 } });
        if (!rec || new Date(rec.expires_at).getTime() <= Date.now()) {
          return res.status(400).json({ detail: "This code has expired. Please request a new one." });
        }
        if ((rec.attempts || 0) >= OTP_MAX_ATTEMPTS) {
          await db.collection("auth_otps").deleteMany({ email });
          return res.status(429).json({ detail: "Too many attempts. Please request a new code." });
        }

        const ok = await verifyOtpHash(rec.otp_hash, code);
        if (!ok) {
          await db.collection("auth_otps").findOneAndUpdate(
            { _id: rec._id, consumed: { $ne: true } },
            { $inc: { attempts: 1 } }
          );
          return res.status(400).json({ detail: "That code didn't match. Please check and try again." });
        }

        // Single-use atomic OTP consumption across concurrent requests
        const claimedOtp = await db.collection("auth_otps").findOneAndUpdate(
          { _id: rec._id, consumed: { $ne: true } },
          { $set: { consumed: true, consumed_at: new Date().toISOString() } },
          { returnDocument: "after" }
        );
        if (!claimedOtp) {
          return res.status(400).json({ detail: "This code has already been used. Please request a new one." });
        }
        await db.collection("auth_otps").deleteMany({ email });

        let user = await userRepo.findByEmail(email);
        if (user && user.account_status === "DELETED") {
          return res.status(403).json({ detail: "This account has been permanently deleted." });
        }
        if (!user) {
          user = await userRepo.createCustomer({ email, displayName: name || null });
        } else {
          user = await userRepo.markLoginVerified(user, name || null);
          await sessionService.revokeAllSessions(user.id);
        }

        const token = await sessionService.createSession(user.id, { userAgent: req.get("User-Agent") });
        setAuthCookies(req, res, config, token);
        await cartRepo.mergeGuestCart(guestCartKey(req), `user:${user.id}`);

        return res.json({ user: userRepo.publicUser(user) });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post("/login", async (req, res, next) => {
    try {
      const { email, password } = parseBody(loginSchema, req.body);
      const ip = clientIp(req, hops);
      if (
        !rateLimiter.check(`login:${ip}:${email}`, 8, 300) ||
        !rateLimiter.check(`login-acct:${email}`, 20, 900)
      ) {
        return res.status(429).json({ detail: "Too many attempts. Please wait a little and try again." });
      }

      const user = await userRepo.findByEmail(email);
      if (!user || !user.password_hash || !(await verifyPassword(user.password_hash, password))) {
        return res.status(401).json({ detail: "Incorrect email or password." });
      }
      if (user.account_status === "DELETED") {
        return res.status(403).json({ detail: "This account has been permanently deleted." });
      }

      const activeUser = await userRepo.reactivateIfPending(user);
      const token = await sessionService.createSession(activeUser.id, { userAgent: req.get("User-Agent") });
      setAuthCookies(req, res, config, token);
      await cartRepo.mergeGuestCart(guestCartKey(req), `user:${activeUser.id}`);

      return res.json({ user: userRepo.publicUser(activeUser) });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/logout", async (req, res, next) => {
    try {
      const authHeader = req.get("Authorization") || "";
      const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
      const token = req.cookies?.an_session || bearer;
      if (token) await sessionService.revokeSession(token);
      clearAuthCookies(req, res, config);
      res.json({ status: "ok" });
    } catch (err) {
      next(err);
    }
  });

  router.post("/logout-all", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      await sessionService.revokeAllSessions(req.user.id);
      clearAuthCookies(req, res, config);
      res.json({ status: "ok" });
    } catch (err) {
      next(err);
    }
  });

  router.get("/me", authMiddleware.requireAuth, (req, res) => {
    res.json({ user: userRepo.publicUser(req.user) });
  });

  router.post(
    "/password/forgot",
    rateLimitMiddleware(rateLimiter, {
      max: 10,
      windowSeconds: 300,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `forgot-ip:${ip}`,
    }),
    async (req, res, next) => {
      try {
        const { email } = parseBody(forgotPasswordSchema, req.body);
        if (!rateLimiter.check(`forgot:${email}`, 3, 600)) {
          return res.status(429).json({ detail: "Too many attempts. Please wait a little and try again." });
        }
        const user = await userRepo.findByEmail(email);
        if (user) {
          const code = generateOtp();
          const now = new Date();
          await db.collection("auth_otps").deleteMany({ email });
          await db.collection("auth_otps").insertOne({
            email,
            otp_hash: await hashOtp(code),
            attempts: 0,
            purpose: "reset",
            created_at: now.toISOString(),
            expires_at: new Date(now.getTime() + OTP_TTL_MS),
          });
          try {
            await emailService.sendEmail({
              to: email,
              subject: "Reset your AaharNest password",
              html: emailService.otpEmailHtml(code, "reset"),
              idempotencyKey: `reset:${email}:${Math.floor(now.getTime() / 1000)}`,
            });
          } catch (err) {
            await db.collection("auth_otps").deleteMany({ email });
            return res.status(err.statusCode || 503).json({
              detail: "We couldn't send the reset code right now. Please try again shortly.",
            });
          }
        }
        return res.json({
          status: "ok",
          message: "If an account exists for this email, we've sent a reset code.",
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post(
    "/password/reset",
    rateLimitMiddleware(rateLimiter, {
      max: 15,
      windowSeconds: 300,
      trustedProxyHops: hops,
      keyFn: (_req, ip) => `reset:${ip}`,
    }),
    async (req, res, next) => {
      try {
        const { email, code, new_password } = parseBody(resetPasswordSchema, req.body);
        const rec = await db
          .collection("auth_otps")
          .findOne({ email, purpose: "reset" }, { sort: { created_at: -1 } });

        if (!rec || new Date(rec.expires_at).getTime() <= Date.now()) {
          return res.status(400).json({ detail: "That reset code is invalid or has expired." });
        }
        if ((rec.attempts || 0) >= OTP_MAX_ATTEMPTS) {
          await db.collection("auth_otps").deleteMany({ email });
          return res.status(429).json({ detail: "Too many attempts. Please request a new code." });
        }
        if (!(await verifyOtpHash(rec.otp_hash, code))) {
          await db.collection("auth_otps").findOneAndUpdate(
            { _id: rec._id, consumed: { $ne: true } },
            { $inc: { attempts: 1 } }
          );
          return res.status(400).json({ detail: "That reset code is invalid or has expired." });
        }

        const claimedReset = await db.collection("auth_otps").findOneAndUpdate(
          { _id: rec._id, consumed: { $ne: true } },
          { $set: { consumed: true, consumed_at: new Date().toISOString() } },
          { returnDocument: "after" }
        );
        if (!claimedReset) {
          return res.status(400).json({ detail: "That reset code is invalid or has expired." });
        }
        await db.collection("auth_otps").deleteMany({ email });
        const user = await userRepo.findByEmail(email);
        if (user && user.account_status === "DELETED") {
          return res.status(403).json({ detail: "This account has been permanently deleted." });
        }
        if (user) {
          await userRepo.updatePassword(user.id, await hashPassword(new_password));
          await sessionService.revokeAllSessions(user.id);
        }
        return res.json({ status: "ok", message: "Password updated. Please sign in." });
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}

module.exports = {
  createAuthRouter,
};
