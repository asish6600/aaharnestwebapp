const crypto = require("crypto");
const { hashPassword, verifyPassword } = require("./password");
const { isHttpsRequest, timingSafeMatch } = require("./csrf");
const { clientIp } = require("./rate-limit");

const STUDIO_COOKIE = "an_studio";
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MINUTES = 15;
const STAGES = new Set(["password_change", "mfa_setup", "mfa", "full"]);

const PERMISSIONS = Object.freeze({
  "dashboard.view": "View the overview dashboard",
  "finance.view": "View revenue and sales figures",
  "products.manage": "Products, categories, pricing and product images",
  "inventory.manage": "Stock counts, SKUs and out-of-stock overrides",
  "deals.manage": "Today's Deals and Combo Boxes",
  "orders.view": "Look up orders",
  "orders.manage": "Change order, fulfilment and delivery status",
  "customers.view": "See full customer contact details",
  "refunds.view": "View refund and return requests",
  "refunds.manage": "Create, verify and initiate refunds",
  "refunds.approve": "Approve refunds as second authoriser",
  "support.manage": "Support tickets, replies and notes",
  "chatbot.manage": "Review AI chatbot conversations and escalate",
  "reviews.manage": "Moderate customer reviews",
  "content.manage": "Homepage banners, recipes, articles, FAQs, promotions",
  "documents.manage": "Organic certifications and supplier documents",
  "grievances.manage": "Grievance redressal records",
  "legal.manage": "Legal and policy pages",
  "staff.manage": "Create staff and assign roles",
  "audit.view": "Read the audit log",
  "settings.manage": "Integrations and studio settings",
  "seo.manage": "Google Growth & SEO Studio: Google integrations, SEO metadata, feeds and audits",
});

const ROLES = Object.freeze({
  super_admin: { label: "Super Admin", perms: Object.keys(PERMISSIONS) },
  product_manager: {
    label: "Product Manager",
    perms: ["dashboard.view", "products.manage", "inventory.manage", "deals.manage", "documents.manage"],
  },
  order_manager: {
    label: "Order Manager",
    perms: ["dashboard.view", "orders.view", "orders.manage", "customers.view"],
  },
  customer_support: {
    label: "Customer Support",
    perms: ["dashboard.view", "support.manage", "chatbot.manage", "orders.view", "reviews.manage", "refunds.view"],
  },
  refund_manager: {
    label: "Refund Manager",
    perms: ["dashboard.view", "refunds.view", "refunds.manage", "refunds.approve", "orders.view", "finance.view"],
  },
  content_manager: {
    label: "Content Manager",
    perms: ["dashboard.view", "content.manage", "deals.manage", "reviews.manage", "seo.manage"],
  },
  compliance_manager: {
    label: "Compliance Manager",
    perms: ["dashboard.view", "documents.manage", "grievances.manage", "legal.manage", "audit.view"],
  },
});

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const SENSITIVE_KEY_RE = /pass|token|otp|secret|code|card|cvv|csrf|session|recovery/i;

function permsFor(roles = []) {
  const out = new Set();
  for (const r of roles || []) {
    for (const p of ROLES[r]?.perms || []) out.add(p);
  }
  return out;
}

function staffHasPerm(staff, perm) {
  return permsFor(staff?.roles || []).has(perm);
}

function publicStaff(s) {
  return {
    id: s.id,
    email: s.email,
    name: s.name || "",
    roles: s.roles || [],
    role_labels: (s.roles || []).filter((r) => ROLES[r]).map((r) => ROLES[r].label),
    permissions: Array.from(permsFor(s.roles || [])).sort(),
    status: s.status || "ACTIVE",
    mfa_enabled: Boolean(s.mfa_enabled),
    last_login_at: s.last_login_at || null,
    created_at: s.created_at || null,
    recovery_codes_left: Array.isArray(s.recovery_codes) ? s.recovery_codes.length : 0,
  };
}

function passwordProblems(pw, email = "") {
  const s = String(pw || "");
  const probs = [];
  if (s.length < 12) probs.push("at least 12 characters");
  if (!/[a-z]/.test(s)) probs.push("a lowercase letter");
  if (!/[A-Z]/.test(s)) probs.push("an uppercase letter");
  if (!/[0-9]/.test(s)) probs.push("a number");
  if (!/[^A-Za-z0-9]/.test(s)) probs.push("a symbol");
  const local = String(email || "").split("@")[0].toLowerCase();
  if (local.length >= 4 && s.toLowerCase().includes(local)) probs.push("not contain your email name");
  if (["password123!", "aaharnest@123", "admin@12345678"].includes(s.toLowerCase())) {
    probs.push("not be a common password");
  }
  return probs;
}

function generateBase32Secret(byteLen = 20) {
  const bytes = crypto.randomBytes(byteLen);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32ToBuffer(b32) {
  const clean = String(b32 || "")
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/**
 * RFC 6238 TOTP (HMAC-SHA1, 30s step, 6 digits). Exported for unit tests & MFA enrollment.
 */
function computeTotp(secret, { timestampMs = Date.now(), stepOffset = 0, periodSeconds = 30, digits = 6 } = {}) {
  const key = base32ToBuffer(secret);
  const counter = Math.floor(timestampMs / 1000 / periodSeconds) + stepOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 10 ** digits).padStart(digits, "0");
}

function verifyTotpCode(secret, code, { window = 1, timestampMs = Date.now() } = {}) {
  const clean = String(code || "").replace(/\s+/g, "");
  if (!secret || !/^\d{6}$/.test(clean)) return false;
  for (let offset = -window; offset <= window; offset++) {
    const expected = computeTotp(secret, { timestampMs, stepOffset: offset });
    if (timingSafeMatch(expected, clean)) return true;
  }
  return false;
}

function qrSvgDataUrl(otpauthUri) {
  const safe = String(otpauthUri || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160" role="img" aria-label="Authenticator Setup"><rect width="160" height="160" rx="10" fill="#FAF6EE" stroke="#174B36" stroke-width="2"/><rect x="18" y="18" width="34" height="34" fill="#174B36" rx="4"/><rect x="25" y="25" width="20" height="20" fill="#FAF6EE"/><rect x="30" y="30" width="10" height="10" fill="#174B36"/><rect x="108" y="18" width="34" height="34" fill="#174B36" rx="4"/><rect x="115" y="25" width="20" height="20" fill="#FAF6EE"/><rect x="120" y="30" width="10" height="10" fill="#174B36"/><rect x="18" y="108" width="34" height="34" fill="#174B36" rx="4"/><rect x="25" y="115" width="20" height="20" fill="#FAF6EE"/><rect x="30" y="120" width="10" height="10" fill="#174B36"/><text x="80" y="84" text-anchor="middle" font-family="Arial,sans-serif" font-size="11" font-weight="700" fill="#174B36">TOTP SETUP</text><title>${safe}</title></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

function hashToken(raw) {
  return crypto.createHash("sha256").update(String(raw || "")).digest("hex");
}

function sanitizeAuditValue(v, depth = 0) {
  if (depth > 4) return "…";
  if (v === null || v === undefined) return v;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => sanitizeAuditValue(x, depth + 1));
  if (typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (k === "_id") continue;
      out[k] = SENSITIVE_KEY_RE.test(k) ? "[redacted]" : sanitizeAuditValue(val, depth + 1);
    }
    return out;
  }
  if (typeof v === "string" && v.length > 500) return `${v.slice(0, 500)}…`;
  return v;
}

function computeAuditHash(prevHash, recWithoutHash) {
  const pairs = Object.keys(recWithoutHash)
    .sort()
    .map((k) => [k, String(recWithoutHash[k])]);
  return crypto.createHash("sha256").update(prevHash + JSON.stringify(pairs)).digest("hex");
}

function createStudioSecurity({ db, config, client = null }) {
  let localAuditQueue = Promise.resolve();
  function studioAesKey() {
    const raw = String(config?.studioSecretKey || "").trim();
    if (!raw) {
      const err = new Error("STUDIO_SECRET_KEY is required for Admin Studio MFA.");
      err.statusCode = 503;
      throw err;
    }
    return crypto.createHash("sha256").update(raw).digest();
  }

  function encryptSecret(plain) {
    const key = studioAesKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const enc = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `gcm1:${iv.toString("base64url")}.${tag.toString("base64url")}.${enc.toString("base64url")}`;
  }

  function decryptSecret(encoded) {
    const s = String(encoded || "");
    if (!s.startsWith("gcm1:")) {
      const err = new Error("MFA secret format is unsupported.");
      err.statusCode = 500;
      throw err;
    }
    const [ivB64, tagB64, dataB64] = s.slice(5).split(".");
    const key = studioAesKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64url")), decipher.final()]).toString("utf8");
  }

  async function generateRecoveryCodes(count = 10) {
    const plain = [];
    const hashes = [];
    for (let i = 0; i < count; i++) {
      const code = `${crypto.randomBytes(2).toString("hex").toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
      plain.push(code);
      hashes.push(await hashPassword(code));
    }
    return { plain, hashes };
  }

  async function consumeTotp(staff, code) {
    const clean = String(code || "").replace(/\s+/g, "");
    if (!staff?.mfa_secret_enc || !clean) return false;
    const secret = decryptSecret(staff.mfa_secret_enc);
    if (!verifyTotpCode(secret, clean, { window: 1 })) return false;
    const h = hashToken(`${staff.id}:${clean}`);
    const existingUsed = Array.isArray(staff.mfa_used_codes) ? staff.mfa_used_codes : [];
    if (existingUsed.includes(h)) return false;
    const nextUsed = [...existingUsed, h].slice(-10);
    await db.collection("staff").updateOne({ id: staff.id }, { $set: { mfa_used_codes: nextUsed } });
    return true;
  }

  async function consumeRecoveryCode(staff, code) {
    const norm = String(code || "").trim().toUpperCase();
    if (!norm || !Array.isArray(staff?.recovery_codes)) return false;
    for (let i = 0; i < staff.recovery_codes.length; i++) {
      const h = staff.recovery_codes[i];
      if (await verifyPassword(h, norm)) {
        const remaining = staff.recovery_codes.filter((_, idx) => idx !== i);
        await db.collection("staff").updateOne({ id: staff.id }, { $set: { recovery_codes: remaining } });
        return true;
      }
    }
    return false;
  }

  async function writeAuditWithSession(action, opts, session) {
    const {
      actor = null,
      req = null,
      targetType = "",
      targetId = "",
      before = null,
      after = null,
      meta = null,
      outcome = "success",
    } = opts;
    const findOpts = session ? { session } : {};
    let head = await db.collection("app_config").findOne({ key: "audit_head" }, findOpts);
    if (!head) {
      const last = await db
        .collection("audit_logs")
        .find({}, { projection: { _id: 0, hash: 1, seq: 1 }, ...(session ? { session } : {}) })
        .sort({ seq: -1 })
        .limit(1)
        .toArray();
      const seedSeq = Number(last[0]?.seq || 0);
      const seedHash = String(last[0]?.hash || "");
      await db.collection("app_config").updateOne(
        { key: "audit_head" },
        { $setOnInsert: { key: "audit_head", seq: seedSeq, hash: seedHash } },
        { upsert: true, ...(session ? { session } : {}) }
      );
      head = await db.collection("app_config").findOne({ key: "audit_head" }, findOpts);
    }

    const headSeq = Number(head?.seq || 0);
    const prev = String(head?.hash || "");
    const nextSeq = headSeq + 1;
    const rec = {
      id: crypto.randomBytes(12).toString("hex"),
      seq: nextSeq,
      at: new Date().toISOString(),
      action,
      outcome,
      actor_id: actor?.id || null,
      actor_email: actor?.email || null,
      actor_roles: actor?.roles || [],
      target_type: targetType,
      target_id: String(targetId || ""),
      before: before !== null ? sanitizeAuditValue(before) : null,
      after: after !== null ? sanitizeAuditValue(after) : null,
      meta: meta !== null ? sanitizeAuditValue(meta) : null,
      ip: req ? clientIp(req, config?.trustedProxyHops || 1) : null,
      user_agent: req ? String(req.get("user-agent") || "").slice(0, 200) : null,
      prev_hash: prev,
    };
    rec.hash = computeAuditHash(prev, rec);

    const cas = await db.collection("app_config").findOneAndUpdate(
      { key: "audit_head", seq: headSeq, hash: prev },
      { $set: { seq: nextSeq, hash: rec.hash, updated_at: rec.at } },
      { returnDocument: "after", ...(session ? { session } : {}) }
    );
    if (!cas) {
      const err = new Error("Audit head compare-and-set conflict");
      err.code = "AUDIT_CAS_CONFLICT";
      throw err;
    }
    await db.collection("audit_logs").insertOne(rec, session ? { session } : {});
  }

  async function audit(
    action,
    { actor = null, req = null, targetType = "", targetId = "", before = null, after = null, meta = null, outcome = "success" } = {}
  ) {
    const run = async () => {
      const maxAttempts = 12;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        let session = null;
        try {
          if (client && typeof client.startSession === "function") {
            session = client.startSession();
            await session.withTransaction(async () => {
              await writeAuditWithSession(
                action,
                { actor, req, targetType, targetId, before, after, meta, outcome },
                session
              );
            });
          } else {
            await writeAuditWithSession(
              action,
              { actor, req, targetType, targetId, before, after, meta, outcome },
              null
            );
          }
          return;
        } catch (err) {
          const transient =
            err?.code === "AUDIT_CAS_CONFLICT" ||
            err?.code === 11000 ||
            err?.code === 112 ||
            (typeof err?.hasErrorLabel === "function" && err.hasErrorLabel("TransientTransactionError"));
          if (!transient || attempt === maxAttempts - 1) {
            throw err;
          }
        } finally {
          if (session) {
            await session.endSession().catch(() => {});
          }
        }
      }
    };

    try {
      const queued = localAuditQueue.then(run, run);
      localAuditQueue = queued.catch(() => {});
      await queued;
    } catch (err) {
      console.error(`[studio] Audit write failed for ${action}: ${err.message}`);
    }
  }

  async function verifyAuditChain() {
    const rows = await db
      .collection("audit_logs")
      .find({}, { projection: { _id: 0 } })
      .sort({ seq: 1 })
      .toArray();
    let prev = "";
    let expectedSeq = 1;
    const broken = [];
    for (const row of rows) {
      const storedHash = row.hash;
      const body = { ...row };
      delete body.hash;
      if (row.seq !== expectedSeq || row.prev_hash !== prev || computeAuditHash(prev, body) !== storedHash) {
        broken.push(row.seq);
      }
      prev = storedHash;
      expectedSeq = Number(row.seq || expectedSeq) + 1;
    }
    if (broken.length > 0) {
      return {
        intact: false,
        checked: rows.length,
        records: rows.length,
        broken_at_seq: broken[0],
        broken_at: broken,
      };
    }
    return {
      intact: true,
      checked: rows.length,
      records: rows.length,
      broken_at: [],
    };
  }

  function studioCookieOpts(req) {
    const secure = isHttpsRequest(req) || Boolean(config?.isProd);
    return {
      httpOnly: true,
      secure,
      sameSite: "strict",
      path: "/api",
    };
  }

  async function createStaffSession(staff, stage, req) {
    const token = crypto.randomBytes(32).toString("base64url");
    const csrf = crypto.randomBytes(24).toString("base64url");
    const nowMs = Date.now();
    const absMs = (config?.studio?.absoluteHours || 12) * 3600 * 1000;
    const sess = {
      id: crypto.randomUUID(),
      token_hash: hashToken(token),
      staff_id: staff.id,
      stage: STAGES.has(stage) ? stage : "mfa",
      csrf,
      mfa_attempts: 0,
      created_at: new Date(nowMs).toISOString(),
      last_seen_at: new Date(nowMs).toISOString(),
      expires_at: new Date(nowMs + absMs),
      ip: req ? clientIp(req, config?.trustedProxyHops || 1) : null,
      user_agent: req ? String(req.get("user-agent") || "").slice(0, 200) : null,
    };
    await db.collection("staff_sessions").insertOne(sess);
    return { token, sess };
  }

  async function loadSessionAndStaff(req, allowedStages = ["full"]) {
    const raw = req.cookies?.[STUDIO_COOKIE];
    if (!raw) return null;
    const sess = await db.collection("staff_sessions").findOne({ token_hash: hashToken(raw) });
    if (!sess) return null;

    const nowMs = Date.now();
    if (new Date(sess.expires_at).getTime() <= nowMs) {
      await db.collection("staff_sessions").deleteOne({ id: sess.id });
      return null;
    }
    const idleMs = (config?.studio?.idleMinutes || 30) * 60 * 1000;
    if (nowMs - new Date(sess.last_seen_at).getTime() > idleMs) {
      await db.collection("staff_sessions").deleteOne({ id: sess.id });
      return null;
    }
    if (!allowedStages.includes(sess.stage)) return null;

    const staff = await db.collection("staff").findOne({ id: sess.staff_id, status: "ACTIVE" });
    if (!staff) return null;

    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const hdr = req.get("X-Studio-CSRF") || "";
      if (!timingSafeMatch(sess.csrf, hdr)) {
        const err = new Error("Invalid studio request token.");
        err.statusCode = 403;
        throw err;
      }
    }

    await db
      .collection("staff_sessions")
      .updateOne({ id: sess.id }, { $set: { last_seen_at: new Date(nowMs).toISOString() } });
    return { sess, staff };
  }

  function requireStage(...stages) {
    return async (req, res, next) => {
      try {
        const loaded = await loadSessionAndStaff(req, stages);
        if (!loaded) {
          return res.status(401).json({ detail: "Not signed in to Admin Studio." });
        }
        req.studioSession = loaded.sess;
        req.staff = loaded.staff;
        return next();
      } catch (err) {
        return next(err);
      }
    };
  }

  function requirePerm(...perms) {
    return async (req, res, next) => {
      try {
        const loaded = await loadSessionAndStaff(req, ["full"]);
        if (!loaded) {
          return res.status(401).json({ detail: "Not signed in to Admin Studio." });
        }
        const { sess, staff } = loaded;
        if (perms.length > 0 && !perms.some((p) => staffHasPerm(staff, p))) {
          await audit("auth.forbidden", {
            actor: staff,
            req,
            outcome: "denied",
            meta: { required: perms, path: req.originalUrl },
          });
          return res.status(403).json({ detail: "You don't have permission for this action." });
        }
        req.studioSession = sess;
        req.staff = staff;
        return next();
      } catch (err) {
        return next(err);
      }
    };
  }

  async function requireStepUpMfa(staff, mfaCode, req, actionLabel) {
    if (!staff?.mfa_enabled) return true;
    const ok = await consumeTotp(staff, mfaCode);
    if (!ok) {
      await audit("auth.stepup_failed", { actor: staff, req, outcome: "failure", meta: { action: actionLabel } });
      const err = new Error("Confirm with your 6-digit authenticator code.");
      err.statusCode = 403;
      throw err;
    }
    return true;
  }

  return {
    STUDIO_COOKIE,
    MAX_FAILED_LOGINS,
    LOCKOUT_MINUTES,
    encryptSecret,
    decryptSecret,
    generateRecoveryCodes,
    consumeTotp,
    consumeRecoveryCode,
    audit,
    verifyAuditChain,
    studioCookieOpts,
    createStaffSession,
    loadSessionAndStaff,
    requireStage,
    requirePerm,
    requireStepUpMfa,
  };
}

module.exports = {
  STUDIO_COOKIE,
  PERMISSIONS,
  ROLES,
  permsFor,
  staffHasPerm,
  publicStaff,
  passwordProblems,
  generateBase32Secret,
  computeTotp,
  verifyTotpCode,
  qrSvgDataUrl,
  sanitizeAuditValue,
  createStudioSecurity,
};
