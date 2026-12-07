const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { hashPassword, verifyPassword } = require("../security/password");
const {
  generateOtp,
  hashOtp,
  verifyOtpHash,
  hashMobileOtp,
  verifyMobileOtpHash,
} = require("../security/otp");
const { createSessionService, hashToken } = require("../security/session");
const { verifyCsrf, timingSafeMatch } = require("../security/csrf");
const { createRateLimiterStore, clientIp } = require("../security/rate-limit");
const { createEmailService, EmailDeliveryUnavailableError } = require("../services/email-service");
const { createMockState } = require("./helpers/mock-db");

test("Argon2id generates PHC hashes and verifies Python argon2-cffi compatible hashes", async () => {
  const pw = "AaharNest#2026!";
  const h = await hashPassword(pw);
  assert.match(h, /^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
  assert.equal(await verifyPassword(h, pw), true);
  assert.equal(await verifyPassword(h, "WrongPassword"), false);
  // Reject non-Argon2id legacy scrypt or plain hashes
  assert.equal(await verifyPassword("scrypt:abc:def", pw), false);
  assert.equal(await verifyPassword("plaintext", pw), false);
});

test("OTP generation is 6-digit random (not hardcoded 123456) and hashed securely", async () => {
  const codes = new Set(Array.from({ length: 15 }, () => generateOtp()));
  for (const c of codes) {
    assert.match(c, /^\d{6}$/);
  }
  assert.ok(codes.size > 5, "Generated OTPs should vary randomly");

  const code = "482910";
  const otpHash = await hashOtp(code);
  assert.ok(!otpHash.includes(code));
  assert.equal(await verifyOtpHash(otpHash, code), true);
  assert.equal(await verifyOtpHash(otpHash, "123456"), false);

  const cfg = { otpSecret: "test-otp-secret", isProd: false };
  const mobHash = hashMobileOtp(code, "user-123", cfg);
  assert.equal(verifyMobileOtpHash(mobHash, code, "user-123", cfg), true);
  assert.equal(verifyMobileOtpHash(mobHash, code, "other-user", cfg), false);
});

test("Session service stores SHA-256 token hashes and enforces idle/absolute expiration & revocation", async () => {
  const state = await createMockState();
  const user = { id: "u-sess-1", email: "sess@example.com", role: "customer", account_status: "ACTIVE" };
  await state.db.collection("users").insertOne(user);

  const svc = createSessionService({
    db: state.db,
    config: { session: { absoluteDays: 14, idleMinutes: 30 } },
  });

  const rawToken = await svc.createSession(user.id);
  const stored = await state.db.collection("sessions").findOne({ user_id: user.id });
  assert.ok(stored);
  assert.notEqual(stored.token_hash, rawToken);
  assert.equal(stored.token_hash, hashToken(rawToken));

  const resolved = await svc.resolveUserFromToken(rawToken);
  assert.equal(resolved.id, user.id);

  // Expired session rejected & cleaned up
  await state.db
    .collection("sessions")
    .updateOne({ token_hash: stored.token_hash }, { $set: { expires_at: new Date(Date.now() - 1000) } });
  assert.equal(await svc.resolveUserFromToken(rawToken), null);

  // Idle expired session rejected
  const t2 = await svc.createSession(user.id);
  await state.db
    .collection("sessions")
    .updateOne(
      { token_hash: hashToken(t2) },
      { $set: { last_active_at: new Date(Date.now() - 40 * 60 * 1000).toISOString() } }
    );
  assert.equal(await svc.resolveUserFromToken(t2), null);

  // Revoke all clears active sessions
  const t3 = await svc.createSession(user.id);
  assert.equal((await svc.resolveUserFromToken(t3)).id, user.id);
  await svc.revokeAllSessions(user.id);
  assert.equal(await svc.resolveUserFromToken(t3), null);
});

test("CSRF double-submit check uses timingSafeEqual and rejects missing or mismatched tokens", () => {
  assert.equal(timingSafeMatch("abc123456789012345", "abc123456789012345"), true);
  assert.equal(timingSafeMatch("abc123456789012345", "xyz123456789012345"), false);

  function invokeCsrf(method, cookieTok, headerTok) {
    let status = 200;
    let passed = false;
    const req = {
      method,
      cookies: cookieTok ? { an_csrf: cookieTok } : {},
      get: (h) => (h.toLowerCase() === "x-csrf-token" ? headerTok : undefined),
    };
    const res = {
      status(s) {
        status = s;
        return this;
      },
      json() {
        return this;
      },
    };
    verifyCsrf(req, res, () => {
      passed = true;
    });
    return { status, passed };
  }

  assert.equal(invokeCsrf("GET", null, null).passed, true);
  assert.equal(invokeCsrf("POST", null, null).status, 403);
  assert.equal(invokeCsrf("POST", "tok1234567890123456", null).status, 403);
  assert.equal(invokeCsrf("POST", "tok1234567890123456", "wrong67890123456789").status, 403);
  assert.equal(invokeCsrf("POST", "tok1234567890123456", "tok1234567890123456").passed, true);
});

test("Rate limiter enforces sliding window limits and clientIp prevents XFF spoofing across proxy hops", () => {
  const store = createRateLimiterStore();
  const base = 1_700_000_000_000;
  assert.equal(store.check("k1", 2, 60, base), true);
  assert.equal(store.check("k1", 2, 60, base + 1000), true);
  assert.equal(store.check("k1", 2, 60, base + 2000), false);
  assert.equal(store.check("k1", 2, 60, base + 61000), true);

  // 1. Direct connection (hops=0): always ignores X-Forwarded-For
  assert.equal(
    clientIp({ headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.5" }, socket: { remoteAddress: "198.51.100.10" } }, 0),
    "198.51.100.10"
  );

  // 2. Normal request through 1 trusted loopback Nginx proxy
  assert.equal(
    clientIp({ headers: { "x-forwarded-for": "203.0.113.5" }, socket: { remoteAddress: "127.0.0.1" } }, 1),
    "203.0.113.5"
  );

  // 3. Forged leftmost XFF header cannot spoof IP (picks right-most client IP seen by proxy)
  assert.equal(
    clientIp({ headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.5" }, socket: { remoteAddress: "127.0.0.1" } }, 1),
    "203.0.113.5"
  );

  // 4. Multiple hops (e.g. CDN -> Nginx -> Express with hops=2) picks 2nd hop from right, ignoring forged leftmost IP
  assert.equal(
    clientIp(
      { headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.5, 172.70.1.2" }, socket: { remoteAddress: "127.0.0.1" } },
      2
    ),
    "203.0.113.5"
  );

  // 5. Incorrect / malformed forwarded headers fall back safely to socket peer IP
  assert.equal(
    clientIp({ headers: { "x-forwarded-for": "1.1.1.1, not-an-ip" }, socket: { remoteAddress: "127.0.0.1" } }, 1),
    "127.0.0.1"
  );
  assert.equal(
    clientIp({ headers: { "x-forwarded-for": "203.0.113.5:8080" }, socket: { remoteAddress: "127.0.0.1" } }, 1),
    "127.0.0.1"
  );

  // 6. Untrusted direct connection cannot bypass proxy check with X-Forwarded-For
  assert.equal(
    clientIp(
      { headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.5" }, socket: { remoteAddress: "198.51.100.44" } },
      1
    ),
    "198.51.100.44"
  );
});

test("Email service fails closed with 503 when Resend credentials are missing", async () => {
  const emailSvc = createEmailService({
    config: { email: { provider: "resend", resendApiKey: "", fromAddress: "" } },
  });
  assert.equal(emailSvc.isConfigured(), false);
  await assert.rejects(
    () => emailSvc.sendEmail({ to: "u@example.com", subject: "Code", html: "<p>123456</p>" }),
    EmailDeliveryUnavailableError
  );
});
