const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { pathToFileURL } = require("url");
const { createApp } = require("../app");
const { loadConfig } = require("../config/env");
const { hashPassword } = require("../security/password");
const { computeTotp } = require("../security/studio-auth");
const { hashMobileOtp, verifyMobileOtpHash } = require("../security/otp");
const { createRateLimiterStore } = require("../security/rate-limit");
const { createMockState } = require("./helpers/mock-db");

async function startServer({ dbState, envOverrides = {}, emailTransport = null, smsTransport = null } = {}) {
  const config = loadConfig({
    APP_ENV: "test",
    TRUSTED_PROXY_HOPS: "0",
    MONGO_URL: "mongodb://127.0.0.1:27017/aaharnest_test",
    DB_NAME: "aaharnest_test",
    OTP_SECRET: "test_otp_secret_key_for_phase2_p1_tests_32b",
    STUDIO_SECRET_KEY: "test_studio_secret_key_for_phase2_p1_32b",
    WEBHOOK_CRON_SECRET: "test_cron_secret_key_for_phase2_p1_32b",
    REFUND_DUAL_APPROVAL_THRESHOLD: "0",
    EMAIL_FROM_ADDRESS: "no-reply@aaharnest.com",
    RESEND_API_KEY: "re_test_mock_key",
    RAZORPAY_KEY_ID: "rzp_test_mock123",
    RAZORPAY_KEY_SECRET: "rzp_secret_mock_456",
    RAZORPAY_WEBHOOK_SECRET: "whsec_mock_789",
    ...envOverrides,
  });
  const app = createApp({
    config,
    getDbState: () => dbState,
    emailTransport,
    smsTransport,
    rateLimiter: createRateLimiterStore(),
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    config,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

class Client {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
    this.studioCsrf = "";
  }

  async req(method, urlPath, { body, headers = {} } = {}) {
    const cookieStr = Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(cookieStr ? { Cookie: cookieStr } : {}),
        ...(this.cookies.has("an_csrf") && !["GET", "HEAD", "OPTIONS"].includes(method) && !("X-CSRF-Token" in headers)
          ? { "X-CSRF-Token": this.cookies.get("an_csrf") }
          : {}),
        ...(this.studioCsrf && !["GET", "HEAD", "OPTIONS"].includes(method) && !("X-Studio-CSRF" in headers)
          ? { "X-Studio-CSRF": this.studioCsrf }
          : {}),
        ...headers,
      },
      body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
      redirect: "manual",
    });
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const [pair] = sc.split(";");
      const eq = pair.indexOf("=");
      if (eq > 0) {
        const k = pair.slice(0, eq).trim();
        const v = pair.slice(eq + 1).trim();
        if (!v) this.cookies.delete(k);
        else this.cookies.set(k, v);
      }
    }
    const ct = res.headers.get("content-type") || "";
    const data = ct.includes("application/json") ? await res.json() : await res.text();
    if (data && typeof data === "object" && data.csrf) {
      this.studioCsrf = data.csrf;
    }
    return { status: res.status, headers: res.headers, data };
  }
}

async function seedAndLoginFullStaff(srv, db, { email, name, roles, password }) {
  const id = crypto.randomUUID();
  await db.collection("staff").insertOne({
    id,
    email,
    name,
    roles,
    status: "ACTIVE",
    password_hash: await hashPassword(password),
    must_change_password: false,
    mfa_enabled: false,
    mfa_secret_enc: null,
    recovery_codes: [],
    failed_logins: 0,
    created_at: new Date().toISOString(),
  });
  const c = new Client(srv.baseUrl);
  await c.req("GET", "/api/csrf");
  await c.req("POST", "/api/studio/auth/login", { body: { email, password } });
  const setup = await c.req("POST", "/api/studio/auth/mfa/setup", { body: {} });
  await c.req("POST", "/api/studio/auth/mfa/enable", { body: { code: computeTotp(setup.data.secret) } });
  return { client: c, id, secret: setup.data.secret };
}

test("H1: Content Security Policy enforces script safety, separates storefront/studio profiles, supports report-only & syncs Nginx", async () => {
  const state = await createMockState();
  const buildIndex = path.resolve(__dirname, "../../frontend/build/index.html");
  const buildExists = fs.existsSync(buildIndex);
  if (buildExists) {
    const html = fs.readFileSync(buildIndex, "utf8");
    const nonLdScripts = (html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || []).filter(
      (tag) => !/\bsrc\s*=/i.test(tag) && !/type=["']application\/ld\+json["']/i.test(tag)
    );
    assert.equal(nonLdScripts.length, 0, "Built index.html must not contain inline executable <script> tags");
  }

  // Enforced production CSP
  const prodSrv = await startServer({
    dbState: state,
    envOverrides: {
      APP_ENV: "production",
      APP_URL: "https://aaharnest.com",
      CSP_REPORT_ONLY: "false",
    },
  });
  try {
    const sfRes = await fetch(`${prodSrv.baseUrl}/en/shop`);
    const sfCsp = sfRes.headers.get("content-security-policy") || "";
    assert.ok(sfCsp, "Storefront must emit enforced Content-Security-Policy");
    assert.equal(sfRes.headers.get("content-security-policy-report-only"), null);
    assert.match(sfCsp, /script-src 'self' https:\/\/checkout\.razorpay\.com https:\/\/www\.googletagmanager\.com/);
    assert.ok(!sfCsp.includes("'unsafe-eval'"), "CSP must not allow unsafe-eval");
    const scriptDirective = sfCsp.split(";").find((d) => d.trim().startsWith("script-src "));
    assert.ok(scriptDirective && !scriptDirective.includes("'unsafe-inline'"), "script-src must not allow unsafe-inline");
    assert.ok(!/https:\/\/\*\./.test(sfCsp) && !/ \*/.test(sfCsp), "CSP must avoid broad wildcard origins");
    assert.match(sfCsp, /object-src 'none'/);
    assert.match(sfCsp, /base-uri 'self'/);
    assert.match(sfCsp, /upgrade-insecure-requests/);
    await sfRes.body?.cancel();

    // Strict Studio CSP on /studio and /api/studio/*
    const stRes = await fetch(`${prodSrv.baseUrl}/studio/login`);
    const stCsp = stRes.headers.get("content-security-policy") || "";
    assert.match(stCsp, /script-src 'self'(;|$)/);
    assert.match(stCsp, /frame-ancestors 'none'/);
    assert.match(stCsp, /frame-src 'none'/);
    assert.ok(!stCsp.includes("pagead2.googlesyndication.com"));
    await stRes.body?.cancel();

    // Admin subdomain host triggers strict Studio CSP too (using http.get because fetch strips Host header)
    const adminCsp = await new Promise((resolve, reject) => {
      const u = new URL(`${prodSrv.baseUrl}/api/health`);
      const req = http.get(
        { host: u.hostname, port: u.port, path: u.pathname, headers: { Host: "admin.aaharnest.com" } },
        (res) => {
          res.resume();
          resolve(res.headers["content-security-policy"] || "");
        }
      );
      req.on("error", reject);
    });
    assert.match(adminCsp, /frame-ancestors 'none'/);
  } finally {
    await prodSrv.close();
  }

  // Report-Only mode toggle
  const roSrv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "staging", CSP_REPORT_ONLY: "true" },
  });
  try {
    const r = await fetch(`${roSrv.baseUrl}/api/health`);
    assert.equal(r.headers.get("content-security-policy"), null);
    const roCsp = r.headers.get("content-security-policy-report-only") || "";
    assert.match(roCsp, /default-src 'self'/);
    assert.ok(!roCsp.includes("upgrade-insecure-requests"), "Non-prod staging/test must not force upgrade-insecure-requests");
    await r.body?.cancel();
  } finally {
    await roSrv.close();
  }

  // Nginx config alignment check
  const nginxConf = fs.readFileSync(path.resolve(__dirname, "../../deploy/nginx/cloudpanel-node-vhost.conf"), "utf8");
  assert.match(nginxConf, /add_header Content-Security-Policy "/);
  assert.ok(!nginxConf.includes("'unsafe-eval'"));
});

test("H2: RBAC masks customer PII on coins/customer, tickets & chats unless caller has customers.view while keeping support workflows functional", async () => {
  const state = await createMockState();
  const sentEmails = [];
  const srv = await startServer({
    dbState: state,
    emailTransport: async (msg) => {
      sentEmails.push(msg);
      return "em_ok";
    },
  });

  try {
    const sup = await seedAndLoginFullStaff(srv, state.db, {
      email: "sup2@aaharnest.com",
      name: "Care Agent",
      roles: ["customer_support"],
      password: "CareAgent!H2#2026",
    });
    const sa = await seedAndLoginFullStaff(srv, state.db, {
      email: "sa2@aaharnest.com",
      name: "Super Admin",
      roles: ["super_admin"],
      password: "SuperAdmin!H2#2026",
    });
    const pm = await seedAndLoginFullStaff(srv, state.db, {
      email: "pm2@aaharnest.com",
      name: "Product Manager",
      roles: ["product_manager"],
      password: "ProductMgr!H2#2026",
    });

    const custId = crypto.randomUUID();
    await state.db.collection("users").insertOne({
      id: custId,
      email: "priya.customer@example.com",
      display_name: "Priya Das",
      mobile: "9876543219",
      mobile_verified: true,
      account_status: "ACTIVE",
      addresses: [{ id: "a1", address: "House 99 Private Lane", city: "Cuttack" }],
    });

    // Seed ticket & chat session with full customer PII
    const cust = new Client(srv.baseUrl);
    await cust.req("GET", "/api/csrf");
    const chatStart = await cust.req("POST", "/api/support/chat/start", {
      body: { name: "Priya Das", email: "priya.customer@example.com", phone: "9876543219", lang: "en" },
    });
    assert.equal(chatStart.status, 200);
    const chatId = chatStart.data.chat_id;
    const msgRes = await cust.req("POST", `/api/support/chat/${chatId}/message`, {
      body: { text: "My payment was debited twice for my millet order." },
    });
    assert.equal(msgRes.status, 200);
    const ticketNumber = msgRes.data.ticket_number;

    // 1. Negative role check: product_manager denied 403 on tickets, chats & coins customer lookup
    assert.equal((await pm.client.req("GET", "/api/studio/tickets")).status, 403);
    assert.equal((await pm.client.req("GET", "/api/studio/chats")).status, 403);
    assert.equal((await pm.client.req("GET", "/api/studio/coins/customer?email=priya.customer@example.com")).status, 403);

    // 2. customer_support (has support.manage & chatbot.manage, NO customers.view) receives masked PII
    const supTickets = await sup.client.req("GET", "/api/studio/tickets");
    assert.equal(supTickets.status, 200);
    assert.equal(supTickets.data.pii_masked, true);
    const supTktRow = supTickets.data.items.find((t) => t.ticket_number === ticketNumber);
    assert.equal(supTktRow.pii_masked, true);
    assert.doesNotMatch(supTktRow.email, /priya\.customer@example\.com/);
    assert.match(supTktRow.email, /•••@example\.com/);
    // Cannot probe tickets by raw email when lacking customers.view
    const emailProbeTkt = await sup.client.req("GET", "/api/studio/tickets?q=priya.customer%40example.com");
    assert.equal(emailProbeTkt.data.items.length, 0);

    const supTktDetail = await sup.client.req("GET", `/api/studio/tickets/${ticketNumber}`);
    assert.equal(supTktDetail.status, 200);
    assert.equal(supTktDetail.data.ticket.pii_masked, true);
    assert.doesNotMatch(supTktDetail.data.ticket.email, /priya\.customer/);

    // Legitimate support workflow preserved: agent can reply & update ticket without raw email exposure
    const replyRes = await sup.client.req("POST", `/api/admin/tickets/${ticketNumber}/reply`, {
      body: { message: "We are investigating your duplicate debit now." },
    });
    assert.equal(replyRes.status, 200);
    assert.equal(sentEmails[sentEmails.length - 1].to, "priya.customer@example.com");

    const supChats = await sup.client.req("GET", "/api/studio/chats");
    assert.equal(supChats.status, 200);
    assert.equal(supChats.data.pii_masked, true);
    const supChatRow = supChats.data.items.find((c) => c.id === chatId);
    assert.equal(supChatRow.pii_masked, true);
    assert.match(supChatRow.customer.email, /•••@example\.com/);
    assert.equal(supChatRow.customer.phone, "••••••3219");
    // Email search oracle blocked for support role
    assert.equal((await sup.client.req("GET", "/api/studio/chats?q=priya.customer%40example.com")).data.items.length, 0);

    const supChatDetail = await sup.client.req("GET", `/api/studio/chats/${chatId}`);
    assert.equal(supChatDetail.status, 200);
    assert.equal(supChatDetail.data.chat.pii_masked, true);
    assert.match(supChatDetail.data.chat.customer.email, /•••@example\.com/);
    assert.equal(supChatDetail.data.chat.customer.phone, "••••••3219");

    // Coins lookup for support.manage exposes wallet balance with strictly masked/minimized customer fields
    const supCoinCust = await sup.client.req("GET", "/api/studio/coins/customer?email=priya.customer@example.com");
    assert.equal(supCoinCust.status, 200);
    assert.equal(supCoinCust.data.pii_masked, true);
    assert.equal(supCoinCust.data.user, undefined);
    assert.equal(supCoinCust.data.customer.addresses, undefined);
    assert.match(supCoinCust.data.customer.email, /•••@example\.com/);
    assert.equal(supCoinCust.data.customer.mobile, "••••••3219");

    // 3. super_admin (has customers.view) receives unmasked customer details
    const saTickets = await sa.client.req("GET", "/api/studio/tickets");
    assert.equal(saTickets.data.pii_masked, false);
    assert.equal(saTickets.data.items.find((t) => t.ticket_number === ticketNumber).email, "priya.customer@example.com");
    const saChatDetail = await sa.client.req("GET", `/api/studio/chats/${chatId}`);
    assert.equal(saChatDetail.data.chat.customer.email, "priya.customer@example.com");
    assert.equal(saChatDetail.data.chat.customer.phone, "9876543219");
    const saCoinCust = await sa.client.req("GET", "/api/studio/coins/customer?email=priya.customer@example.com");
    assert.equal(saCoinCust.data.pii_masked, false);
    assert.equal(saCoinCust.data.customer.email, "priya.customer@example.com");
    assert.equal(saCoinCust.data.customer.mobile, "9876543219");
  } finally {
    await srv.close();
  }
});

test("H3: Rejects unsafe XSS URLs server/client side, enforces strict Studio Zod schemas, and requires Step-Up MFA for Coins & Mobile Reset", async () => {
  const { safeExternalHref } = await import(pathToFileURL(path.resolve(__dirname, "../../frontend/src/lib/url.js")).href);
  assert.equal(safeExternalHref("javascript:alert(1)"), null);
  assert.equal(safeExternalHref("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(safeExternalHref("vbscript:msgbox(1)"), null);
  assert.equal(safeExternalHref("//evil.example/path"), null);
  assert.equal(safeExternalHref("https://user:pass@evil.example/"), null);
  assert.equal(safeExternalHref("https://track.delhivery.com/waybill/123"), "https://track.delhivery.com/waybill/123");

  const state = await createMockState();
  const srv = await startServer({ dbState: state });

  try {
    const sa = await seedAndLoginFullStaff(srv, state.db, {
      email: "sa3@aaharnest.com",
      name: "Super H3",
      roles: ["super_admin"],
      password: "SuperH3!Strong#2026",
    });

    await state.db.collection("orders").insertOne({
      id: crypto.randomUUID(),
      order_number: "AN261207000111",
      user_id: "cust-h3",
      status: "PACKED",
      payment_method: "cod",
      payment_status: "PENDING",
      grand_total: 250,
      created_at: new Date().toISOString(),
    });
    await state.db.collection("users").insertOne({
      id: "cust-h3",
      email: "h3buyer@example.com",
      display_name: "H3 Buyer",
      mobile: "9876501122",
      mobile_verified: true,
      account_status: "ACTIVE",
    });

    // Shipment tracking_url blocks XSS & rejects strict unknown fields
    for (const badUrl of ["javascript:alert(document.cookie)", "data:text/html,<svg>", "//evil.com/track"]) {
      const badShip = await sa.client.req("PUT", "/api/studio/orders/AN261207000111/shipment", {
        body: { carrier: "Delhivery", tracking_number: "DLV123", tracking_url: badUrl },
      });
      assert.equal(badShip.status, 400);
    }
    const extraShip = await sa.client.req("PUT", "/api/studio/orders/AN261207000111/shipment", {
      body: { carrier: "Delhivery", unexpected_field: true },
    });
    assert.equal(extraShip.status, 400);

    const okShip = await sa.client.req("PUT", "/api/studio/orders/AN261207000111/shipment", {
      body: { carrier: "Delhivery", tracking_number: "DLV123", tracking_url: "https://track.delhivery.com/DLV123" },
    });
    assert.equal(okShip.status, 200);
    assert.equal(okShip.data.shipment.tracking_url, "https://track.delhivery.com/DLV123");

    // Product / Campaign image URLs reject javascript:/data:
    const badProd = await sa.client.req("POST", "/api/admin/products", {
      body: { name: "Unsafe Millet", slug: "unsafe-millet", price: 100, image: "javascript:alert(1)" },
    });
    assert.equal(badProd.status, 400);
    const badCamp = await sa.client.req("POST", "/api/admin/campaigns", {
      body: { campaign_name: "Unsafe Banner", discount_value: 10, banner_image: "javascript:alert(1)" },
    });
    assert.equal(badCamp.status, 400);

    // Step-Up MFA enforcement on Coins Config, Coins Adjust, and Mobile Reset
    assert.equal((await sa.client.req("PUT", "/api/studio/coins/config", { body: { earn_pct: 5 } })).status, 403);
    assert.equal((await sa.client.req("PUT", "/api/studio/coins/config", { body: { earn_pct: 5, mfa_code: "000000" } })).status, 403);
    assert.equal((await sa.client.req("POST", "/api/studio/coins/adjust", { body: { email: "h3buyer@example.com", coins: 20, reason: "Support gesture" } })).status, 403);
    assert.equal((await sa.client.req("POST", "/api/studio/customers/mobile-reset", { body: { email: "h3buyer@example.com", reason: "Customer lost phone SIM card" } })).status, 403);

    // Valid TOTP succeeds; replay of exact same TOTP code blocked
    await state.db.collection("staff").updateOne({ email: "sa3@aaharnest.com" }, { $set: { mfa_used_codes: [] } });
    const totp1 = computeTotp(sa.secret, { stepOffset: -1 });
    assert.equal((await sa.client.req("PUT", "/api/studio/coins/config", { body: { earn_pct: 3, mfa_code: totp1 } })).status, 200);
    assert.equal((await sa.client.req("PUT", "/api/studio/coins/config", { body: { earn_pct: 4, mfa_code: totp1 } })).status, 403);

    const totp2 = computeTotp(sa.secret, { stepOffset: 0 });
    assert.equal((await sa.client.req("POST", "/api/studio/coins/adjust", { body: { email: "h3buyer@example.com", coins: 25, reason: "Festival bonus credit", mfa_code: totp2 } })).status, 200);

    const totp3 = computeTotp(sa.secret, { stepOffset: 1 });
    assert.equal((await sa.client.req("POST", "/api/studio/customers/mobile-reset", { body: { email: "h3buyer@example.com", reason: "Customer replaced registered mobile number", mfa_code: totp3 } })).status, 200);

    // Strict Zod rejection of extra keys on Coins & Staff
    assert.equal((await sa.client.req("POST", "/api/studio/coins/adjust", { body: { email: "h3buyer@example.com", coins: 10, reason: "test reason", injected: true } })).status, 400);
    assert.equal((await sa.client.req("POST", "/api/studio/staff", { body: { email: "s@aaharnest.com", name: "Staff", roles: ["order_manager"], is_super: true } })).status, 400);
  } finally {
    await srv.close();
  }
});

test("H4: Non-enumerating /auth/check, DELETED rejection everywhere, OTP session rotation, Bearer logout & simultaneous sessions", async () => {
  const state = await createMockState();
  let lastOtp = null;
  const srv = await startServer({
    dbState: state,
    emailTransport: async ({ html }) => {
      const m = />\s*(\d{6})\s*</.exec(html);
      if (m) lastOtp = m[1];
      return "em_h4";
    },
  });

  try {
    const pwHash = await hashPassword("PassH4!Strong#2026");
    for (const u of [
      {
        id: "u-pw",
        email: "haspw@example.com",
        display_name: "Has Pw",
        role: "customer",
        password_hash: pwHash,
        account_status: "ACTIVE",
        created_at: new Date().toISOString(),
      },
      {
        id: "u-otp",
        email: "otponly@example.com",
        display_name: "Otp Only",
        role: "customer",
        account_status: "ACTIVE",
        created_at: new Date().toISOString(),
      },
      {
        id: "u-del",
        email: "deleteduser@example.com",
        display_name: "Deleted",
        role: "customer",
        password_hash: pwHash,
        account_status: "DELETED",
        created_at: new Date().toISOString(),
      },
    ]) {
      await state.db.collection("users").insertOne(u);
    }

    const c = new Client(srv.baseUrl);
    await c.req("GET", "/api/csrf");

    // 1. /api/auth/check yields identical response regardless of account existence or password state
    const chkNone = await c.req("POST", "/api/auth/check", { body: { email: "nonexistent@example.com" } });
    const chkPw = await c.req("POST", "/api/auth/check", { body: { email: "haspw@example.com" } });
    const chkOtp = await c.req("POST", "/api/auth/check", { body: { email: "otponly@example.com" } });
    const chkDel = await c.req("POST", "/api/auth/check", { body: { email: "deleteduser@example.com" } });
    for (const r of [chkNone, chkPw, chkOtp, chkDel]) {
      assert.equal(r.status, 200);
      assert.deepEqual(r.data, { ok: true, mode: "otp", exists: false, has_password: false });
    }

    // 2. DELETED account rejected across /login, /otp/verify & /password/reset without issuing sessions/cookies
    const delLogin = await c.req("POST", "/api/auth/login", { body: { email: "deleteduser@example.com", password: "PassH4!Strong#2026" } });
    assert.equal(delLogin.status, 403);
    assert.equal(c.cookies.get("an_session"), undefined);
    assert.equal(await state.db.collection("sessions").countDocuments({ user_id: "u-del" }), 0);

    await c.req("POST", "/api/auth/otp/request", { body: { email: "deleteduser@example.com" } });
    const delOtpVerify = await c.req("POST", "/api/auth/otp/verify", { body: { email: "deleteduser@example.com", code: lastOtp } });
    assert.equal(delOtpVerify.status, 403);
    assert.equal(await state.db.collection("sessions").countDocuments({ user_id: "u-del" }), 0);

    await state.db.collection("auth_otps").deleteMany({ email: "deleteduser@example.com" });
    await c.req("POST", "/api/auth/password/forgot", { body: { email: "deleteduser@example.com" } });
    const delPwReset = await c.req("POST", "/api/auth/password/reset", {
      body: { email: "deleteduser@example.com", code: lastOtp, new_password: "NewPass#H4!2026" },
    });
    assert.equal(delPwReset.status, 403);
    assert.equal((await state.db.collection("users").findOne({ id: "u-del" })).password_hash, pwHash);

    // 3. Simultaneous sessions + single Bearer logout leaves peer session valid
    const d1 = new Client(srv.baseUrl);
    const d2 = new Client(srv.baseUrl);
    await d1.req("GET", "/api/csrf");
    await d2.req("GET", "/api/csrf");
    await d1.req("POST", "/api/auth/login", { body: { email: "haspw@example.com", password: "PassH4!Strong#2026" } });
    await d2.req("POST", "/api/auth/login", { body: { email: "haspw@example.com", password: "PassH4!Strong#2026" } });
    const tok1 = d1.cookies.get("an_session");
    const tok2 = d2.cookies.get("an_session");
    assert.notEqual(tok1, tok2);

    // Bearer logout (without Cookie header!) revokes tok1 while tok2 remains active
    const bearerClient = new Client(srv.baseUrl);
    await bearerClient.req("GET", "/api/csrf");
    const out1 = await bearerClient.req("POST", "/api/auth/logout", {
      body: {},
      headers: { Authorization: `Bearer ${tok1}` },
    });
    assert.equal(out1.status, 200);
    assert.equal((await fetch(`${srv.baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${tok1}` } })).status, 401);
    assert.equal((await fetch(`${srv.baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${tok2}` } })).status, 200);

    // 4. OTP verify rotates/revokes prior sessions (tok2 becomes invalid once OTP login succeeds)
    await state.db.collection("auth_otps").deleteMany({ email: "haspw@example.com" });
    await d1.req("POST", "/api/auth/otp/request", { body: { email: "haspw@example.com" } });
    const verOk = await d1.req("POST", "/api/auth/otp/verify", { body: { email: "haspw@example.com", code: lastOtp } });
    assert.equal(verOk.status, 200);
    assert.equal((await fetch(`${srv.baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${tok2}` } })).status, 401);
  } finally {
    await srv.close();
  }
});

test("H5 & H6: Atomic single-use mobile OTP race, non-disclosure of SMS provider, prod secret checks & Zod >= 4.6.6", async () => {
  // H6: Verified patched Zod version & bounded collection check
  const zodPkg = require("zod/package.json");
  const [maj, min, pat] = zodPkg.version.split(".").map(Number);
  assert.ok(maj > 4 || (maj === 4 && (min > 6 || (min === 6 && pat >= 6))), `Expected zod >= 4.6.6, got ${zodPkg.version}`);

  // H5: Production config fails closed if OTP_SECRET, STUDIO_SECRET_KEY, or WEBHOOK_CRON_SECRET are missing
  assert.throws(
    () =>
      loadConfig({
        APP_ENV: "production",
        MONGO_URL: "mongodb://127.0.0.1:27017/prod",
        DB_NAME: "prod",
        STUDIO_SECRET_KEY: "s",
        WEBHOOK_CRON_SECRET: "w",
      }),
    /OTP_SECRET is required/
  );
  assert.throws(
    () =>
      loadConfig({
        APP_ENV: "production",
        MONGO_URL: "mongodb://127.0.0.1:27017/prod",
        DB_NAME: "prod",
        OTP_SECRET: "o",
        WEBHOOK_CRON_SECRET: "w",
      }),
    /STUDIO_SECRET_KEY is required/
  );
  assert.throws(
    () =>
      loadConfig({
        APP_ENV: "production",
        MONGO_URL: "mongodb://127.0.0.1:27017/prod",
        DB_NAME: "prod",
        OTP_SECRET: "o",
        STUDIO_SECRET_KEY: "s",
      }),
    /WEBHOOK_CRON_SECRET is required/
  );

  // H5: Ensure weak hardcoded static OTP fallback was removed and CSPRNG non-prod hash works
  const otpSrc = fs.readFileSync(path.resolve(__dirname, "../security/otp.js"), "utf8");
  assert.ok(!otpSrc.includes("aaharnest-dev-otp-ephemeral"), "Weak static OTP fallback string must not exist");
  const devHash = hashMobileOtp("654321", "user-x", { isProd: false, otpSecret: "", studioSecretKey: "" });
  assert.equal(verifyMobileOtpHash(devHash, "654321", "user-x", { isProd: false, otpSecret: "", studioSecretKey: "" }), true);

  // H5: Mobile OTP provider non-disclosure + concurrent verification atomicity
  const state = await createMockState();
  let smsCode = null;
  const srv = await startServer({
    dbState: state,
    smsTransport: async ({ code }) => {
      smsCode = code;
      return "sms_mock_1";
    },
  });

  try {
    await state.db.collection("users").insertOne({
      id: "mob-u1",
      email: "mobuser@example.com",
      display_name: "Mob User",
      role: "customer",
      password_hash: await hashPassword("MobPass#H5!2026"),
      mobile_verified: false,
      account_status: "ACTIVE",
    });

    const c = new Client(srv.baseUrl);
    await c.req("GET", "/api/csrf");
    await c.req("POST", "/api/auth/login", { body: { email: "mobuser@example.com", password: "MobPass#H5!2026" } });

    const reqRes = await c.req("POST", "/api/me/mobile/request", { body: { mobile: "9876509988" } });
    assert.equal(reqRes.status, 200);
    assert.equal(reqRes.data.provider, undefined, "SMS provider name must not be disclosed");
    assert.equal(reqRes.data.live, undefined, "SMS live configuration status must not be disclosed");
    assert.equal(reqRes.data.dev_code, undefined);
    assert.match(smsCode, /^\d{6}$/);

    // Fire 5 concurrent verification requests with exact valid OTP -> strictly 1 wins (200)
    const race = await Promise.all(
      Array.from({ length: 5 }, () => c.req("POST", "/api/me/mobile/verify", { body: { code: smsCode } }))
    );
    const statuses = race.map((r) => r.status).sort();
    assert.equal(statuses.filter((s) => s === 200).length, 1, `Expected 1 winner, got ${JSON.stringify(statuses)}`);
    assert.equal(statuses.filter((s) => s !== 200).length, 4);
    assert.equal(await state.db.collection("mobile_claims").countDocuments({ mobile: "9876509988" }), 1);
  } finally {
    await srv.close();
  }
});
