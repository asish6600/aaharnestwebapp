const express = require("express");
const path = require("path");
const fs = require("fs");
const { ensureCsrfCookie } = require("../security/csrf");
const { ROOT_DIR } = require("../config/env");

const MEDIA_DIRS = [
  path.join(ROOT_DIR, "server", "assets", "media-webp"),
  path.join(ROOT_DIR, "server", "assets", "media"),
  path.join(ROOT_DIR, "backend", "assets", "media"),
];
const MEDIA_NAME_RE = /^[0-9a-f]{64}(?:-(?:400|800))?\.(?:jpe?g|png|webp)$/;
const MIME_TYPES = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function createHealthRouter({ config, getDbState }) {
  const router = express.Router();

  router.get("/health", async (_req, res) => {
    const state = getDbState();
    let mongoOk = false;
    if (state && state.connected) {
      try {
        await state.ping();
        mongoOk = true;
      } catch {
        mongoOk = false;
      }
    }
    const statusCode = mongoOk ? 200 : 503;
    res.status(statusCode).json({
      status: mongoOk ? "ok" : "degraded",
      env: config.appEnv,
      runtime: "node",
      mongo: mongoOk,
      db: config.dbName,
      transactions_supported: Boolean(state?.supportsTransactions),
      email: {
        provider: config.email.provider,
        configured: Boolean(config.email.resendApiKey && config.email.fromAddress),
      },
      payments: {
        razorpay_configured: Boolean(config.payments.razorpayKeyId && config.payments.razorpayKeySecret),
        live_allowed: config.payments.allowLive,
      },
    });
  });

  router.get("/csrf", (req, res) => {
    ensureCsrfCookie(req, res, config);
    res.json({ ok: true });
  });

  router.get("/media/:name", (req, res) => {
    const name = req.params.name || "";
    if (!MEDIA_NAME_RE.test(name)) {
      return res.status(404).json({ detail: "File not found" });
    }
    const dir = MEDIA_DIRS.find((d) => fs.existsSync(path.join(d, name)));
    if (!dir) {
      return res.status(404).json({ detail: "File not found" });
    }
    const ext = name.split(".").pop().toLowerCase();
    res.setHeader("Content-Type", MIME_TYPES[ext] || "application/octet-stream");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    return res.sendFile(path.join(dir, name));
  });

  router.get("/robots.txt", (_req, res) => {
    if (!config.isProd) {
      return res.type("text/plain").send("User-agent: *\nDisallow: /\n");
    }
    return res
      .type("text/plain")
      .send("User-agent: *\nAllow: /\nDisallow: /studio\nDisallow: /*/account\nDisallow: /*/checkout\nDisallow: /*/cart\n");
  });

  return router;
}

module.exports = {
  createHealthRouter,
};
