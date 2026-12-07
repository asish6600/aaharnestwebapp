const crypto = require("crypto");
const express = require("express");
const { hashPassword, verifyPassword } = require("../security/password");
const { clientIp } = require("../security/rate-limit");
const {
  STUDIO_COOKIE,
  ROLES,
  PERMISSIONS,
  publicStaff,
  passwordProblems,
  generateBase32Secret,
  verifyTotpCode,
  qrSvgDataUrl,
  hashToken,
} = require("../security/studio-auth");

function createStudioAuthRouter({ db, config, studioSec, rateLimiter, razorpayService = null, emailService = null }) {
  const router = express.Router();
  const hops = config.trustedProxyHops;

  function isRazorpayConfigured() {
    if (razorpayService && typeof razorpayService.isEnabled === "function") {
      return Boolean(razorpayService.isEnabled());
    }
    const keyId = String(config?.payments?.razorpayKeyId || "").trim();
    const keySecret = String(config?.payments?.razorpayKeySecret || "").trim();
    if (!keyId || !keySecret) return false;
    return keyId.startsWith("rzp_test_") || Boolean(config?.payments?.allowLive);
  }

  function sessionPayload(sess, staff) {
    return {
      stage: sess.stage,
      csrf: sess.csrf,
      staff: publicStaff(staff),
      idle_minutes: config?.studio?.idleMinutes || 30,
      expires_at: new Date(sess.expires_at).toISOString(),
    };
  }

  function nextStage(staff, pwOk = true) {
    if (staff.must_change_password || !pwOk) return "password_change";
    if (!staff.mfa_enabled) return "mfa_setup";
    return "mfa";
  }

  router.post("/studio/auth/login", async (req, res, next) => {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const password = String(req.body?.password || "");
      if (!email || !password) {
        return res.status(400).json({ detail: "Email and password are required." });
      }
      const ip = clientIp(req, hops);
      if (!rateLimiter.check(`studio-login-ip:${ip}`, 20, 900) || !rateLimiter.check(`studio-login:${ip}:${email}`, 4, 900)) {
        return res.status(429).json({ detail: "Too many login attempts. Please wait and try again." });
      }

      const staff = await db.collection("staff").findOne({ email }, { projection: { _id: 0 } });
      if (staff?.locked_until && new Date(staff.locked_until).getTime() > Date.now()) {
        await studioSec.audit("auth.login_blocked", { actor: staff, req, outcome: "denied", meta: { reason: "locked" } });
        return res.status(423).json({
          detail: `Too many failed attempts. This account is locked for up to ${studioSec.LOCKOUT_MINUTES} minutes.`,
        });
      }

      const dummyHash = await hashPassword("dummy-timing-equalizer-2026!");
      if (!staff) {
        await verifyPassword(dummyHash, password);
        await studioSec.audit("auth.login_failed", { req, outcome: "failure", meta: { email, reason: "unknown" } });
        return res.status(401).json({ detail: "Incorrect email or password." });
      }

      if (!staff.password_hash || !(await verifyPassword(staff.password_hash, password))) {
        const fails = Number(staff.failed_logins || 0) + 1;
        const upd = fails >= studioSec.MAX_FAILED_LOGINS
          ? { failed_logins: 0, locked_until: new Date(Date.now() + studioSec.LOCKOUT_MINUTES * 60 * 1000).toISOString() }
          : { failed_logins: fails };
        await db.collection("staff").updateOne({ id: staff.id }, { $set: upd });
        await studioSec.audit("auth.login_failed", {
          actor: staff,
          req,
          outcome: "failure",
          meta: { reason: "bad_password", attempt: fails },
        });
        return res.status(401).json({ detail: "Incorrect email or password." });
      }

      if (staff.status !== "ACTIVE") {
        await studioSec.audit("auth.login_failed", { actor: staff, req, outcome: "denied", meta: { reason: "disabled" } });
        return res.status(401).json({ detail: "Incorrect email or password." });
      }

      await db.collection("staff").updateOne({ id: staff.id }, { $set: { failed_logins: 0, locked_until: null } });
      const stage = nextStage(staff, passwordProblems(password, email).length === 0);
      const { token, sess } = await studioSec.createStaffSession(staff, stage, req);
      res.cookie(STUDIO_COOKIE, token, studioSec.studioCookieOpts(req));
      await studioSec.audit("auth.password_ok", { actor: staff, req, meta: { next_stage: stage } });
      return res.json(sessionPayload(sess, staff));
    } catch (err) {
      return next(err);
    }
  });

  router.post(
    "/studio/auth/mfa/setup",
    studioSec.requireStage("mfa_setup"),
    async (req, res, next) => {
      try {
        const secret = generateBase32Secret(20);
        const enc = studioSec.encryptSecret(secret);
        await db.collection("staff_sessions").updateOne(
          { id: req.studioSession.id },
          { $set: { pending_mfa_enc: enc } }
        );
        const issuer = encodeURIComponent("AaharNest Admin Studio");
        const label = encodeURIComponent(`AaharNest Admin Studio:${req.staff.email}`);
        const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}`;
        return res.json({ secret, otpauth_uri: uri, qr_data_url: await qrSvgDataUrl(uri) });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post(
    "/studio/auth/mfa/enable",
    studioSec.requireStage("mfa_setup"),
    async (req, res, next) => {
      try {
        const code = String(req.body?.code || "").replace(/\s+/g, "");
        if (!req.studioSession.pending_mfa_enc) {
          return res.status(400).json({ detail: "Start MFA setup first." });
        }
        const secret = studioSec.decryptSecret(req.studioSession.pending_mfa_enc);
        if (!verifyTotpCode(secret, code, { window: 1 })) {
          return res.status(400).json({ detail: "That code is not valid. Check your authenticator clock and retry." });
        }
        const { plain, hashes } = await studioSec.generateRecoveryCodes(10);
        const nowIso = new Date().toISOString();
        await db.collection("staff").updateOne(
          { id: req.staff.id },
          {
            $set: {
              mfa_enabled: true,
              mfa_secret_enc: req.studioSession.pending_mfa_enc,
              recovery_codes: hashes,
              last_login_at: nowIso,
            },
          }
        );
        await db.collection("staff_sessions").updateOne(
          { id: req.studioSession.id },
          { $set: { stage: "full", mfa_at: nowIso }, $unset: { pending_mfa_enc: "" } }
        );
        const freshStaff = await db.collection("staff").findOne({ id: req.staff.id }, { projection: { _id: 0 } });
        req.studioSession.stage = "full";
        await studioSec.audit("auth.mfa_enabled", { actor: freshStaff, req });
        return res.json({ ...sessionPayload(req.studioSession, freshStaff), recovery_codes: plain });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post(
    "/studio/auth/mfa/verify",
    studioSec.requireStage("mfa"),
    async (req, res, next) => {
      try {
        if (!rateLimiter.check(`studio-mfa:${req.studioSession.id}`, 6, 300)) {
          return res.status(429).json({ detail: "Too many invalid codes. Please wait and retry." });
        }
        const code = String(req.body?.code || "").trim();
        const recovery = String(req.body?.recovery_code || "").trim();
        let ok = false;
        if (code) ok = await studioSec.consumeTotp(req.staff, code);
        else if (recovery) ok = await studioSec.consumeRecoveryCode(req.staff, recovery);

        if (!ok) {
          const attempts = Number(req.studioSession.mfa_attempts || 0) + 1;
          await studioSec.audit("auth.mfa_failed", { actor: req.staff, req, outcome: "failure", meta: { attempt: attempts } });
          if (attempts >= 5) {
            await db.collection("staff_sessions").deleteOne({ id: req.studioSession.id });
            return res.status(401).json({ detail: "Too many invalid codes. Please sign in again." });
          }
          await db.collection("staff_sessions").updateOne({ id: req.studioSession.id }, { $set: { mfa_attempts: attempts } });
          return res.status(400).json({ detail: "That code is not valid. Try the current code from your authenticator app." });
        }

        const nowIso = new Date().toISOString();
        await db.collection("staff_sessions").updateOne(
          { id: req.studioSession.id },
          { $set: { stage: "full", mfa_at: nowIso } }
        );
        await db.collection("staff").updateOne({ id: req.staff.id }, { $set: { last_login_at: nowIso } });
        req.studioSession.stage = "full";
        const freshStaff = await db.collection("staff").findOne({ id: req.staff.id }, { projection: { _id: 0 } });
        await studioSec.audit("auth.login", { actor: freshStaff, req, meta: { method: recovery ? "recovery_code" : "totp" } });
        return res.json(sessionPayload(req.studioSession, freshStaff));
      } catch (err) {
        return next(err);
      }
    }
  );

  router.post(
    "/studio/auth/password/change",
    studioSec.requireStage("password_change", "full"),
    async (req, res, next) => {
      try {
        const curPw = String(req.body?.current_password || "");
        const newPw = String(req.body?.new_password || "");
        if (!(await verifyPassword(req.staff.password_hash || "", curPw))) {
          return res.status(400).json({ detail: "Current password is incorrect." });
        }
        const probs = passwordProblems(newPw, req.staff.email);
        if (probs.length) {
          return res.status(400).json({ detail: `Password must have ${probs.join(", ")}.` });
        }
        const newHash = await hashPassword(newPw);
        await db.collection("staff").updateOne(
          { id: req.staff.id },
          { $set: { password_hash: newHash, must_change_password: false, password_changed_at: new Date().toISOString() } }
        );
        await db.collection("staff_sessions").deleteMany({
          staff_id: req.staff.id,
          id: { $ne: req.studioSession.id },
        });
        const nextSt = req.staff.mfa_enabled ? (req.studioSession.stage === "full" ? "full" : "mfa") : "mfa_setup";
        await db.collection("staff_sessions").updateOne({ id: req.studioSession.id }, { $set: { stage: nextSt } });
        req.studioSession.stage = nextSt;
        const freshStaff = await db.collection("staff").findOne({ id: req.staff.id }, { projection: { _id: 0 } });
        await studioSec.audit("auth.password_changed", { actor: freshStaff, req });
        return res.json(sessionPayload(req.studioSession, freshStaff));
      } catch (err) {
        return next(err);
      }
    }
  );

  // ---------------- PASSWORD RECOVERY & RESET ----------------
  router.post("/studio/auth/password/forgot", async (req, res, next) => {
    try {
      const ip = clientIp(req, hops);
      if (!rateLimiter.check(`studio-forgot:${ip}`, 5, 900)) {
        return res.status(429).json({ detail: "Too many password reset requests. Please try again later." });
      }
      const email = String(req.body?.email || "").trim().toLowerCase();
      if (!email || !email.includes("@")) {
        return res.status(400).json({ detail: "Enter a valid staff email address." });
      }
      const staff = await db.collection("staff").findOne({ email, status: "ACTIVE" }, { projection: { _id: 0 } });
      if (staff) {
        const token = crypto.randomBytes(32).toString("base64url");
        const nowDate = new Date();
        await db.collection("staff_reset_tokens").deleteMany({ staff_id: staff.id });
        await db.collection("staff_reset_tokens").insertOne({
          token_hash: hashToken(token),
          staff_id: staff.id,
          created_at: nowDate.toISOString(),
          expires_at: new Date(nowDate.getTime() + 30 * 60 * 1000),
        });
        const reqOrigin = config.publicOrigin || `${req.protocol}://${req.get("host") || "127.0.0.1:3000"}`;
        const base = String(process.env.ADMIN_APP_URL || `${reqOrigin}/studio`).replace(/\/+$/, "");
        const link = `${base}/reset-password?token=${encodeURIComponent(token)}`;
        if (emailService && typeof emailService.sendEmail === "function") {
          await emailService
            .sendEmail({
              to: email,
              subject: "Reset your AaharNest Admin Studio password",
              html:
                `<p>A password reset was requested for your AaharNest Admin Studio account.</p>` +
                `<p><a href="${link}">Reset password</a> (valid for 30 minutes). You will also need your authenticator or recovery code.</p>` +
                `<p>If you did not request this, ignore this email and contact your Super Admin.</p>`,
            })
            .catch(() => {});
        }
        await studioSec.audit("auth.password_reset_requested", { actor: staff, req });
      }
      return res.json({ status: "ok", message: "If that staff account exists, a reset link has been emailed." });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/auth/password/reset", async (req, res, next) => {
    try {
      const ip = clientIp(req, hops);
      if (!rateLimiter.check(`studio-reset:${ip}`, 8, 900)) {
        return res.status(429).json({ detail: "Too many reset attempts. Please try again later." });
      }
      const token = String(req.body?.token || "").trim();
      const newPassword = String(req.body?.new_password || "");
      const code = String(req.body?.code || "").trim();
      const recoveryCode = String(req.body?.recovery_code || "").trim();

      if (token.length < 20 || token.length > 200) {
        return res.status(400).json({ detail: "This reset link is invalid or has expired." });
      }
      const rec = await db.collection("staff_reset_tokens").findOne({ token_hash: hashToken(token) }, { projection: { _id: 0 } });
      if (!rec || new Date(rec.expires_at).getTime() <= Date.now()) {
        return res.status(400).json({ detail: "This reset link is invalid or has expired." });
      }
      const staff = await db.collection("staff").findOne({ id: rec.staff_id, status: "ACTIVE" }, { projection: { _id: 0 } });
      if (!staff) {
        return res.status(400).json({ detail: "This reset link is invalid or has expired." });
      }
      if (staff.mfa_enabled) {
        const mfaOk =
          (code && (await studioSec.consumeTotp(staff, code))) ||
          (recoveryCode && (await studioSec.consumeRecoveryCode(staff, recoveryCode)));
        if (!mfaOk) {
          await studioSec.audit("auth.password_reset_failed", { actor: staff, req, outcome: "failure" });
          return res.status(400).json({ detail: "Enter a valid authenticator or recovery code." });
        }
      }
      const probs = passwordProblems(newPassword, staff.email);
      if (probs.length) {
        return res.status(400).json({ detail: `Password must have ${probs.join(", ")}.` });
      }
      const nowIso = new Date().toISOString();
      await db.collection("staff").updateOne(
        { id: staff.id },
        {
          $set: {
            password_hash: await hashPassword(newPassword),
            must_change_password: false,
            failed_logins: 0,
            locked_until: null,
            password_changed_at: nowIso,
            updated_at: nowIso,
          },
        }
      );
      await db.collection("staff_reset_tokens").deleteMany({ staff_id: staff.id });
      await db.collection("staff_sessions").deleteMany({ staff_id: staff.id });
      await studioSec.audit("auth.password_reset", { actor: staff, req, targetType: "staff", targetId: staff.id });
      return res.json({ status: "ok", message: "Password updated. Please sign in." });
    } catch (err) {
      return next(err);
    }
  });

  router.get(
    "/studio/auth/me",
    studioSec.requireStage("password_change", "mfa_setup", "mfa", "full"),
    (req, res) => {
      res.json(sessionPayload(req.studioSession, req.staff));
    }
  );

  router.post("/studio/auth/logout", async (req, res, next) => {
    try {
      const loaded = await studioSec.loadSessionAndStaff(req, ["password_change", "mfa_setup", "mfa", "full"]).catch(() => null);
      if (loaded) {
        await db.collection("staff_sessions").deleteOne({ id: loaded.sess.id });
        await studioSec.audit("auth.logout", { actor: loaded.staff, req });
      }
      res.clearCookie(STUDIO_COOKIE, { ...studioSec.studioCookieOpts(req) });
      res.json({ status: "ok" });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/auth/sessions", studioSec.requireStage("full"), async (req, res, next) => {
    try {
      const rows = await db
        .collection("staff_sessions")
        .find({ staff_id: req.staff.id }, { projection: { _id: 0, token_hash: 0, csrf: 0, pending_mfa_enc: 0 } })
        .sort({ last_seen_at: -1 })
        .limit(30)
        .toArray();
      res.json({
        sessions: rows.map((s) => ({ ...s, current: s.id === req.studioSession.id })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/studio/auth/sessions/:id", studioSec.requireStage("full"), async (req, res, next) => {
    try {
      await db.collection("staff_sessions").deleteOne({ id: req.params.id, staff_id: req.staff.id });
      await studioSec.audit("auth.session_revoked", { actor: req.staff, req, targetId: req.params.id });
      res.json({ status: "ok" });
    } catch (err) {
      next(err);
    }
  });

  router.post("/studio/auth/recovery-codes", studioSec.requireStage("full"), async (req, res, next) => {
    try {
      await studioSec.requireStepUpMfa(req.staff, req.body?.code, req, "recovery_codes.regen");
      const { plain, hashes } = await studioSec.generateRecoveryCodes(10);
      await db.collection("staff").updateOne({ id: req.staff.id }, { $set: { recovery_codes: hashes } });
      await studioSec.audit("auth.recovery_codes_regenerated", { actor: req.staff, req });
      res.json({ recovery_codes: plain });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/roles", studioSec.requirePerm("staff.manage"), (_req, res) => {
    res.json({
      roles: Object.entries(ROLES).map(([id, v]) => ({
        id,
        key: id,
        label: v.label,
        perms: v.perms,
        permissions: v.perms,
      })),
      permissions: PERMISSIONS,
    });
  });

  router.get("/studio/staff", studioSec.requirePerm("staff.manage"), async (_req, res, next) => {
    try {
      const now = new Date();
      const rows = await db.collection("staff").find({}, { projection: { _id: 0 } }).sort({ created_at: -1 }).toArray();
      const activeSessions = await db
        .collection("staff_sessions")
        .find({ stage: "full" }, { projection: { _id: 0, staff_id: 1, expires_at: 1 } })
        .toArray();
      const sessCounts = new Map();
      for (const s of activeSessions) {
        if (s.expires_at && new Date(s.expires_at).getTime() <= now.getTime()) continue;
        sessCounts.set(s.staff_id, (sessCounts.get(s.staff_id) || 0) + 1);
      }
      res.json({
        staff: rows.map((s) => ({
          ...publicStaff(s),
          active_sessions: sessCounts.get(s.id) || 0,
          locked: Boolean(s.locked_until && new Date(s.locked_until).getTime() > now.getTime()),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/studio/staff", studioSec.requirePerm("staff.manage"), async (req, res, next) => {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const name = String(req.body?.name || "").trim();
      const roles = Array.isArray(req.body?.roles) ? Array.from(new Set(req.body.roles.filter((r) => ROLES[r]))) : [];
      if (!email || !name || roles.length === 0) {
        return res.status(400).json({ detail: "Valid name, email, and at least one role are required." });
      }
      const callerIsSuper = (req.staff.roles || []).includes("super_admin") && req.staff.status === "ACTIVE";
      if (roles.includes("super_admin") && !callerIsSuper) {
        await studioSec.audit("staff.escalation_denied", {
          actor: req.staff,
          req,
          outcome: "denied",
          targetType: "staff",
          targetId: email,
          after: { roles },
        });
        return res.status(403).json({ detail: "Only an active Super Admin can grant Super Admin privileges." });
      }
      if (await db.collection("staff").findOne({ email })) {
        return res.status(409).json({ detail: "A staff account with this email already exists." });
      }
      const tempPw = `An#${crypto.randomBytes(8).toString("base64url")}9!`;
      const nowIso = new Date().toISOString();
      const doc = {
        id: crypto.randomUUID(),
        email,
        name,
        roles,
        status: "ACTIVE",
        password_hash: await hashPassword(tempPw),
        must_change_password: true,
        mfa_enabled: false,
        mfa_secret_enc: null,
        recovery_codes: [],
        failed_logins: 0,
        created_at: nowIso,
        created_by: req.staff.email,
      };
      await db.collection("staff").insertOne(doc);
      await studioSec.audit("staff.created", { actor: req.staff, req, targetType: "staff", targetId: email, after: { roles } });
      return res.json({ staff: { ...publicStaff(doc), active_sessions: 0, locked: false }, temporary_password: tempPw });
    } catch (err) {
      return next(err);
    }
  });

  router.patch("/studio/staff/:id", studioSec.requirePerm("staff.manage"), async (req, res, next) => {
    try {
      const target = await db.collection("staff").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!target) return res.status(404).json({ detail: "Staff account not found." });
      const callerIsSuper = (req.staff.roles || []).includes("super_admin") && req.staff.status === "ACTIVE";
      const targetWasSuper = (target.roles || []).includes("super_admin");
      const upd = {};

      if (req.body?.roles !== undefined) {
        if (target.id === req.staff.id) {
          await studioSec.audit("staff.self_role_denied", { actor: req.staff, req, outcome: "denied", targetType: "staff", targetId: target.email });
          return res.status(400).json({ detail: "You cannot change your own roles." });
        }
        const roles = Array.isArray(req.body.roles) ? Array.from(new Set(req.body.roles.filter((r) => ROLES[r]))) : [];
        if (roles.length === 0) {
          return res.status(400).json({ detail: "At least one valid role is required." });
        }
        const nextIsSuper = roles.includes("super_admin");
        if (nextIsSuper !== targetWasSuper && !callerIsSuper) {
          await studioSec.audit("staff.escalation_denied", {
            actor: req.staff,
            req,
            outcome: "denied",
            targetType: "staff",
            targetId: target.email,
            after: { roles },
          });
          return res.status(403).json({ detail: "Only an active Super Admin can grant or remove Super Admin privileges." });
        }
        if (targetWasSuper && !nextIsSuper && target.status === "ACTIVE") {
          const otherSupers = await db.collection("staff").countDocuments({
            id: { $ne: target.id },
            status: "ACTIVE",
            roles: "super_admin",
          });
          if (otherSupers < 1) {
            return res.status(400).json({ detail: "The last active Super Admin cannot be removed." });
          }
        }
        upd.roles = roles;
      }

      if (typeof req.body?.name === "string" && req.body.name.trim()) upd.name = req.body.name.trim();
      if (["ACTIVE", "DISABLED"].includes(req.body?.status)) {
        if (target.id === req.staff.id && req.body.status === "DISABLED") {
          return res.status(400).json({ detail: "You cannot disable your own account." });
        }
        if (req.body.status === "DISABLED" && targetWasSuper && target.status === "ACTIVE") {
          const otherSupers = await db.collection("staff").countDocuments({
            id: { $ne: target.id },
            status: "ACTIVE",
            roles: "super_admin",
          });
          if (otherSupers < 1) {
            return res.status(400).json({ detail: "The last active Super Admin cannot be disabled." });
          }
        }
        upd.status = req.body.status;
      }
      if (Object.keys(upd).length === 0) {
        return res.status(400).json({ detail: "No valid staff changes supplied." });
      }
      await db.collection("staff").updateOne({ id: target.id }, { $set: upd });
      await db.collection("staff_sessions").deleteMany({ staff_id: target.id });
      const fresh = await db.collection("staff").findOne({ id: target.id }, { projection: { _id: 0 } });
      await studioSec.audit("staff.updated", { actor: req.staff, req, targetType: "staff", targetId: target.email, after: upd });
      return res.json({ staff: { ...publicStaff(fresh), active_sessions: 0, locked: false } });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/staff/:id/revoke-sessions", studioSec.requirePerm("staff.manage"), async (req, res, next) => {
    try {
      await db.collection("staff_sessions").deleteMany({ staff_id: req.params.id });
      await studioSec.audit("staff.sessions_revoked", { actor: req.staff, req, targetType: "staff", targetId: req.params.id });
      res.json({ status: "ok" });
    } catch (err) {
      next(err);
    }
  });

  router.post("/studio/staff/:id/reset-access", studioSec.requirePerm("staff.manage"), async (req, res, next) => {
    try {
      const target = await db.collection("staff").findOne({ id: req.params.id });
      if (!target) return res.status(404).json({ detail: "Staff account not found." });
      const tempPw = `An#${crypto.randomBytes(8).toString("base64url")}9!`;
      await db.collection("staff").updateOne(
        { id: target.id },
        {
          $set: {
            password_hash: await hashPassword(tempPw),
            must_change_password: true,
            mfa_enabled: false,
            mfa_secret_enc: null,
            recovery_codes: [],
            failed_logins: 0,
            locked_until: null,
          },
        }
      );
      await db.collection("staff_sessions").deleteMany({ staff_id: target.id });
      await studioSec.audit("staff.access_reset", { actor: req.staff, req, targetType: "staff", targetId: target.email });
      return res.json({ status: "ok", temporary_password: tempPw });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/studio/audit", studioSec.requirePerm("audit.view"), async (req, res, next) => {
    try {
      const q = {};
      if (req.query.outcome) q.outcome = String(req.query.outcome);
      if (req.query.q) {
        const rx = { $regex: String(req.query.q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
        q.$or = [{ action: rx }, { actor_email: rx }, { target_id: rx }];
      }
      const page = Math.max(1, Number(req.query.page || 1));
      const size = Math.min(100, Math.max(5, Number(req.query.page_size || 25)));
      const total = await db.collection("audit_logs").countDocuments(q);
      const items = await db
        .collection("audit_logs")
        .find(q, { projection: { _id: 0 } })
        .sort({ seq: -1 })
        .skip((page - 1) * size)
        .limit(size)
        .toArray();
      res.json({ items, total });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/audit/verify", studioSec.requirePerm("audit.view"), async (_req, res, next) => {
    try {
      res.json(await studioSec.verifyAuditChain());
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/settings/security", studioSec.requirePerm("settings.manage"), (_req, res) => {
    const idleMinutes = config?.studio?.idleMinutes || 30;
    const absoluteHours = config?.studio?.absoluteHours || 12;
    const dualApproval = config?.studio?.refundDualApprovalThreshold || 0;
    res.json({
      session_idle_minutes: idleMinutes,
      idle_minutes: idleMinutes,
      session_absolute_hours: absoluteHours,
      absolute_hours: absoluteHours,
      max_failed_logins: studioSec.MAX_FAILED_LOGINS,
      lockout_minutes: studioSec.LOCKOUT_MINUTES,
      refund_dual_approval_threshold: dualApproval,
      dual_approval_threshold: dualApproval,
      mfa_required: true,
      razorpay_configured: isRazorpayConfigured(),
      razorpay_webhook_configured: Boolean(config?.payments?.razorpayWebhookSecret),
      cors_origins: Array.isArray(config?.corsOrigins) ? config.corsOrigins : [],
      note: "All timeouts, lockouts, and gateway checks are enforced server-side.",
    });
  });

  return router;
}

module.exports = {
  createStudioAuthRouter,
};
