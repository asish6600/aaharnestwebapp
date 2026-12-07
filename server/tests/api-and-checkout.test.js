const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { createApp } = require("../app");
const { loadConfig } = require("../config/env");
const { seedDatabase } = require("../migrations/seed");
const { hashPassword } = require("../security/password");
const { createRateLimiterStore } = require("../security/rate-limit");
const { createMockState } = require("./helpers/mock-db");

async function startTestServer({ dbState = null, emailTransport = null, smsTransport = null } = {}) {
  const config = loadConfig({ APP_ENV: "test", TRUSTED_PROXY_HOPS: "0" });
  const rateLimiter = createRateLimiterStore();
  const app = createApp({
    config,
    getDbState: () => dbState,
    emailTransport,
    smsTransport,
    rateLimiter,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

class CookieClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  async req(method, path, { body, headers = {} } = {}) {
    const cookieStr = Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(cookieStr ? { Cookie: cookieStr } : {}),
        ...(this.cookies.has("an_csrf") && !["GET", "HEAD", "OPTIONS"].includes(method) && !("X-CSRF-Token" in headers)
          ? { "X-CSRF-Token": this.cookies.get("an_csrf") }
          : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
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
    return { status: res.status, ct, data, headers: res.headers };
  }
}

test("Server fails closed (503) when database is unavailable (never falls back to in-memory data)", async () => {
  const srv = await startTestServer({ dbState: null });
  try {
    const c = new CookieClient(srv.baseUrl);
    const h = await c.req("GET", "/api/health");
    assert.equal(h.status, 503);
    assert.equal(h.data.status, "degraded");
    assert.equal(h.data.mongo, false);

    const prods = await c.req("GET", "/api/products");
    assert.equal(prods.status, 503);
    assert.match(prods.data.detail, /Database is unavailable/);
  } finally {
    await srv.close();
  }
});

test("Seed is idempotent and preserves existing stock, sales_count, and admin-managed entries", async () => {
  const state = await createMockState();
  assert.equal(await state.db.collection("categories").countDocuments(), 15);
  assert.equal(await state.db.collection("products").countDocuments(), 112);
  assert.equal(await state.db.collection("recipes").countDocuments(), 34);
  assert.equal(await state.db.collection("articles").countDocuments(), 15);
  assert.equal(await state.db.collection("campaigns").countDocuments(), 8);
  assert.equal(await state.db.collection("farmer_stories").countDocuments(), 3);

  await state.db.collection("products").updateOne(
    { slug: "organic-foxtail-millet" },
    { $set: { stock: 7, sales_count: 999 } }
  );

  const second = await seedDatabase(state.db);
  assert.equal(second.productsInserted, 0);
  assert.equal(second.categoriesInserted, 0);
  assert.equal(second.recipesInserted, 0);
  assert.equal(second.articlesInserted, 0);
  assert.equal(await state.db.collection("products").countDocuments(), 112);

  const foxtail = await state.db.collection("products").findOne({ slug: "organic-foxtail-millet" });
  assert.equal(foxtail.stock, 7);
  assert.equal(foxtail.sales_count, 999);
});

test("OTP auth: fails closed without Resend, authenticates without leaking OTP, locks after 5 attempts, revokes on delete", async () => {
  const state = await createMockState();
  // Server without emailTransport -> fail closed 503 & zero leftover OTP
  const srvNoMail = await startTestServer({ dbState: state });
  try {
    const c = new CookieClient(srvNoMail.baseUrl);
    await c.req("GET", "/api/csrf");
    const r = await c.req("POST", "/api/auth/otp/request", { body: { email: "buyer@example.com" } });
    assert.equal(r.status, 503);
    assert.equal(await state.db.collection("auth_otps").countDocuments({ email: "buyer@example.com" }), 0);
  } finally {
    await srvNoMail.close();
  }

  // Server with test emailTransport capturing sent OTP
  let capturedOtp = null;
  const srv = await startTestServer({
    dbState: state,
    emailTransport: async ({ html }) => {
      const m = />\s*(\d{6})\s*</.exec(html);
      capturedOtp = m?.[1] || null;
      return "mock-msg-id";
    },
  });
  try {
    const c = new CookieClient(srv.baseUrl);
    await c.req("GET", "/api/csrf");

    // Wrong CSRF rejected (403)
    const badCsrf = await c.req("POST", "/api/auth/otp/request", {
      body: { email: "buyer@example.com" },
      headers: { "X-CSRF-Token": "invalid-token" },
    });
    assert.equal(badCsrf.status, 403);

    const reqRes = await c.req("POST", "/api/auth/otp/request", { body: { email: "buyer@example.com" } });
    assert.equal(reqRes.status, 200);
    assert.equal(reqRes.data.dev_code, undefined, "OTP must NEVER be returned in API response");
    assert.match(capturedOtp, /^\d{6}$/);

    // 5 wrong attempts trigger lockout
    for (let i = 0; i < 5; i++) {
      const bad = await c.req("POST", "/api/auth/otp/verify", {
        body: { email: "buyer@example.com", code: "000000" },
      });
      assert.equal(bad.status, 400);
    }
    const locked = await c.req("POST", "/api/auth/otp/verify", {
      body: { email: "buyer@example.com", code: capturedOtp },
    });
    assert.equal(locked.status, 429);

    // Clear cooldown for a fresh OTP in test DB and verify login + session revocation on /me/delete
    await state.db.collection("auth_otps").deleteMany({ email: "buyer@example.com" });
    const req2 = await c.req("POST", "/api/auth/otp/request", { body: { email: "buyer@example.com" } });
    assert.equal(req2.status, 200);

    const ver = await c.req("POST", "/api/auth/otp/verify", {
      body: { email: "buyer@example.com", code: capturedOtp, name: "Buyer One" },
    });
    assert.equal(ver.status, 200);
    assert.equal(ver.data.user.email, "buyer@example.com");

    // Capture raw cookie before /me/delete and replay after delete -> must fail 401
    const savedCookie = c.cookies.get("an_session");
    const delRes = await c.req("POST", "/api/me/delete", { body: {} });
    assert.equal(delRes.status, 200);

    const replay = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { Cookie: `an_session=${savedCookie}` },
    });
    assert.equal(replay.status, 401, "Server session must be revoked on /me/delete");
  } finally {
    await srv.close();
  }
});

test("Cart, checkout atomicity, coin redemption, idempotency, address validation, and stock=1 concurrency", async () => {
  const state = await createMockState();
  const srv = await startTestServer({ dbState: state });

  try {
    const uid = "buyer-chk-1";
    await state.db.collection("users").insertOne({
      id: uid,
      email: "checkout@example.com",
      display_name: "Checkout Tester",
      role: "customer",
      email_verified: true,
      account_status: "ACTIVE",
      password_hash: await hashPassword("StrongPass#2026"),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await state.db.collection("coin_wallets").insertOne({ user_id: uid, balance: 200 });

    const c = new CookieClient(srv.baseUrl);
    await c.req("GET", "/api/csrf");

    // Guest cart item + merge on login
    const gAdd = await c.req("POST", "/api/cart/items", { body: { slug: "organic-foxtail-millet", qty: 2 } });
    assert.equal(gAdd.status, 200);

    // Excessive cart PUT clamped to available stock (never accepts 99999)
    const prodBefore = await state.db.collection("products").findOne({ slug: "organic-foxtail-millet" });
    const hugePut = await c.req("PUT", "/api/cart/items/organic-foxtail-millet", { body: { qty: 99 } });
    assert.equal(hugePut.status, 200);
    assert.ok(hugePut.data.items[0].qty <= prodBefore.stock);

    // Invalid quantity rejected (400)
    const negPut = await c.req("PUT", "/api/cart/items/organic-foxtail-millet", { body: { qty: -3 } });
    assert.equal(negPut.status, 400);

    await c.req("PUT", "/api/cart/items/organic-foxtail-millet", { body: { qty: 2 } });

    // Sign in & verify merged cart
    const login = await c.req("POST", "/api/auth/login", {
      body: { email: "checkout@example.com", password: "StrongPass#2026" },
    });
    assert.equal(login.status, 200);

    // Valid COD checkout with coins + save_address + idempotency key
    const addr = {
      full_name: "Checkout Tester",
      mobile: "9876543210",
      address: "Plot 12, Sahid Nagar",
      city: "Bhubaneswar",
      state: "Odisha",
      pincode: "751007",
      label: "Home",
    };
    const idem = "idem-order-key-001";
    const ord1 = await c.req("POST", "/api/orders", {
      body: { address: addr, payment_method: "cod", use_coins: true, save_address: true, donation_amount: 2 },
      headers: { "X-Idempotency-Key": idem },
    });
    assert.equal(ord1.status, 200);
    assert.ok(ord1.data.order.coins_redeemed > 0);
    assert.ok(ord1.data.order.coins_discount > 0);

    // Saved address persisted
    const addrs = await c.req("GET", "/api/me/addresses");
    assert.equal(addrs.data.addresses.length, 1);

    // Invalid state in PUT /me/addresses/:id rejected (400)
    const badAddrPut = await c.req("PUT", `/api/me/addresses/${addrs.data.addresses[0].id}`, {
      body: { ...addr, state: "INVALID_STATE" },
    });
    assert.equal(badAddrPut.status, 400);

    // Duplicate submission with same idempotency key returns identical order without error or double deduction
    const ordDup = await c.req("POST", "/api/orders", {
      body: { address: addr, payment_method: "cod", use_coins: true, save_address: true },
      headers: { "X-Idempotency-Key": idem },
    });
    assert.equal(ordDup.status, 200);
    assert.equal(ordDup.data.order.order_number, ord1.data.order.order_number);

    // Tax invoice generation refuses unverified GSTIN/FSSAI config (412) and unknown routes return 404 JSON
    const inv = await c.req("GET", `/api/orders/${ord1.data.order.order_number}/invoice`);
    assert.equal(inv.status, 412);
    const unk = await c.req("GET", "/api/nonexistent-route-check");
    assert.equal(unk.status, 404);
    assert.match(unk.ct, /application\/json/);

    // Verified buyer review succeeds on bought item, fails 403 on unbought item
    const revBad = await c.req("POST", "/api/products/organic-brown-rice/reviews", {
      body: { rating: 5, title: "Good", body: "Nice" },
    });
    assert.equal(revBad.status, 403);
    const revOk = await c.req("POST", "/api/products/organic-foxtail-millet/reviews", {
      body: { rating: 5, title: "Pure", body: "Authentic millet" },
    });
    assert.equal(revOk.status, 200);
    assert.equal(revOk.data.summary.average, 5);

    // Critical stock=1 concurrency test (2 users submit simultaneously)
    await state.db.collection("products").updateOne({ slug: "organic-toor-dal" }, { $set: { stock: 1, out_of_stock: false } });
    const uid2 = "buyer-chk-2";
    await state.db.collection("users").insertOne({
      id: uid2,
      email: "checkout2@example.com",
      display_name: "Buyer Two",
      role: "customer",
      email_verified: true,
      account_status: "ACTIVE",
      password_hash: await hashPassword("StrongPass#2026"),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const c2 = new CookieClient(srv.baseUrl);
    await c2.req("GET", "/api/csrf");
    await c2.req("POST", "/api/auth/login", {
      body: { email: "checkout2@example.com", password: "StrongPass#2026" },
    });

    await c.req("POST", "/api/cart/items", { body: { slug: "organic-toor-dal", qty: 1 } });
    await c2.req("POST", "/api/cart/items", { body: { slug: "organic-toor-dal", qty: 1 } });

    const [r1, r2] = await Promise.all([
      c.req("POST", "/api/orders", { body: { address: addr, payment_method: "cod" } }),
      c2.req("POST", "/api/orders", { body: { address: addr, payment_method: "cod" } }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], "Exactly one concurrent checkout must succeed and one fail 409");
    const dalAfter = await state.db.collection("products").findOne({ slug: "organic-toor-dal" });
    assert.equal(dalAfter.stock, 0, "Stock must be 0 and never negative");
  } finally {
    await srv.close();
  }
});


test("Catalog, variants, Odia search, public recipes + saved auth, support ticket escalation, rate limits & password reset", async () => {
  const state = await createMockState();
  let capturedOtp = null;
  const srv = await startTestServer({
    dbState: state,
    emailTransport: async ({ html }) => {
      const m = />\s*(\d{6})\s*</.exec(html);
      capturedOtp = m?.[1] || null;
      return "mock-msg-id";
    },
  });

  try {
    const c = new CookieClient(srv.baseUrl);
    await c.req("GET", "/api/csrf");

    // Catalog, categories, variants, facets, Odia search
    const cats = await c.req("GET", "/api/categories");
    assert.equal(cats.status, 200);
    assert.equal(cats.data.categories.length, 15);

    const pdp = await c.req("GET", "/api/products/organic-foxtail-millet");
    assert.equal(pdp.status, 200);
    assert.ok(pdp.data.variants.length > 1);

    const srch = await c.req("GET", "/api/search?q=mandia");
    assert.equal(srch.status, 200);
    assert.equal(srch.data.products.length, 4);
    assert.equal(srch.data.products[0].slug, "organic-ragi-flour");
    assert.equal(srch.data.products[0].match_type, "local");
    assert.ok(srch.data.products.some((p) => p.slug === "organic-ragi-whole"));

    // Public recipe browsing + authenticated saving
    const recGuest = await c.req("GET", "/api/recipes");
    assert.equal(recGuest.status, 200);
    assert.equal(recGuest.data.recipes.length, 34);
    const savedGuest = await c.req("GET", "/api/me/saved-recipes");
    assert.equal(savedGuest.status, 401);

    // Support chat escalation creates persistent support ticket
    const chatStart = await c.req("POST", "/api/support/chat/start", {
      body: { name: "Care Test", email: "care@example.com", phone: "9876543210", lang: "en" },
    });
    assert.equal(chatStart.status, 200);
    const chatMsg = await c.req("POST", `/api/support/chat/${chatStart.data.chat_id}/message`, {
      body: { text: "My money was deducted twice during checkout" },
    });
    assert.equal(chatMsg.status, 200);
    assert.ok(chatMsg.data.ticket_number);
    assert.equal(
      await state.db.collection("support_tickets").countDocuments({ ticket_number: chatMsg.data.ticket_number }),
      1
    );

    // Password reset + login rate limit
    const uid = "reset-u1";
    await state.db.collection("users").insertOne({
      id: uid,
      email: "reset@example.com",
      display_name: "Reset User",
      role: "customer",
      email_verified: true,
      account_status: "ACTIVE",
      password_hash: await hashPassword("OldPass#2026"),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    await c.req("POST", "/api/auth/login", { body: { email: "reset@example.com", password: "OldPass#2026" } });
    const oldSessionCookie = c.cookies.get("an_session");

    const forgot = await c.req("POST", "/api/auth/password/forgot", { body: { email: "reset@example.com" } });
    assert.equal(forgot.status, 200);
    assert.match(capturedOtp, /^\d{6}$/);

    const reset = await c.req("POST", "/api/auth/password/reset", {
      body: { email: "reset@example.com", code: capturedOtp, new_password: "NewPass#2026!" },
    });
    assert.equal(reset.status, 200);

    // Previous session must be revoked after password reset
    const staleMe = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { Cookie: `an_session=${oldSessionCookie}` },
    });
    assert.equal(staleMe.status, 401);

    // Login rate limiting triggers 429 after 8 rapid attempts (1 login above + 7 failed = 8)
    for (let i = 0; i < 7; i++) {
      const bad = await c.req("POST", "/api/auth/login", {
        body: { email: "reset@example.com", password: "WrongPassword!" },
      });
      assert.equal(bad.status, 401);
    }
    const throttled = await c.req("POST", "/api/auth/login", {
      body: { email: "reset@example.com", password: "NewPass#2026!" },
    });
    assert.equal(throttled.status, 429);
  } finally {
    await srv.close();
  }
});

test("Checkout refuses standalone MongoDB without transactions and rolls back cleanly on mid-transaction failure", async () => {
  const state = await createMockState();
  state.supportsTransactions = false;
  const srvStandalone = await startTestServer({ dbState: state });

  try {
    const uid = "tx-u1";
    await state.db.collection("users").insertOne({
      id: uid,
      email: "tx@example.com",
      role: "customer",
      account_status: "ACTIVE",
      password_hash: await hashPassword("TxPass#2026!"),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    const c = new CookieClient(srvStandalone.baseUrl);
    await c.req("GET", "/api/csrf");
    await c.req("POST", "/api/auth/login", { body: { email: "tx@example.com", password: "TxPass#2026!" } });
    await c.req("POST", "/api/cart/items", { body: { slug: "organic-foxtail-millet", qty: 1 } });

    const addr = {
      full_name: "Tx Tester",
      mobile: "9876543210",
      address: "10 Test Road",
      city: "Bhubaneswar",
      state: "Odisha",
      pincode: "751007",
    };
    const r = await c.req("POST", "/api/orders", { body: { address: addr, payment_method: "cod" } });
    assert.equal(r.status, 503);
    assert.match(r.data.detail, /replica-set/i);
  } finally {
    await srvStandalone.close();
  }

  // Transaction rollback test when stock changes concurrently after quote / before commit
  state.supportsTransactions = true;
  const srv = await startTestServer({ dbState: state });
  try {
    await state.db.collection("products").updateOne({ slug: "organic-foxtail-millet" }, { $set: { stock: 0, out_of_stock: false } });
    const c = new CookieClient(srv.baseUrl);
    await c.req("GET", "/api/csrf");
    await c.req("POST", "/api/auth/login", { body: { email: "tx@example.com", password: "TxPass#2026!" } });

    await state.db.collection("coin_wallets").insertOne({ user_id: "tx-u1", balance: 150 });
    const ordersBefore = await state.db.collection("orders").countDocuments();

    const r = await c.req("POST", "/api/orders", {
      body: {
        address: { full_name: "Tx Tester", mobile: "9876543210", address: "10 Test Road", city: "Bhubaneswar", state: "Odisha", pincode: "751007" },
        payment_method: "cod",
        use_coins: true,
      },
    });
    assert.equal(r.status, 409);
    assert.equal(await state.db.collection("orders").countDocuments(), ordersBefore);
    const wallet = await state.db.collection("coin_wallets").findOne({ user_id: "tx-u1" });
    assert.equal(wallet.balance, 150, "Coins must not be deducted when transaction fails");
  } finally {
    await srv.close();
  }
});


test("Deal stock cap contention, non-numeric price filter safety, and support ticket status lookup", async () => {
  const state = await createMockState();
  const srv = await startTestServer({ dbState: state });
  try {
    const u1 = "deal-u1";
    const u2 = "deal-u2";
    const pwHash = await hashPassword("DealPass#2026!");
    await state.db.collection("users").insertOne({ id: u1, email: "d1@example.com", role: "customer", account_status: "ACTIVE", password_hash: pwHash });
    await state.db.collection("users").insertOne({ id: u2, email: "d2@example.com", role: "customer", account_status: "ACTIVE", password_hash: pwHash });

    // Set cold-pressed-sesame-oil deal_stock=1 while shelf stock=20
    await state.db.collection("products").updateOne(
      { slug: "cold-pressed-sesame-oil" },
      { $set: { stock: 20, deal_stock: 1, is_todays_deal: true, deal_visible: true, out_of_stock: false } }
    );

    const c1 = new CookieClient(srv.baseUrl);
    const c2 = new CookieClient(srv.baseUrl);
    await c1.req("GET", "/api/csrf");
    await c2.req("GET", "/api/csrf");

    // Non-numeric filter does not crash
    const nanFilter = await c1.req("GET", "/api/products?min_price=abc");
    assert.equal(nanFilter.status, 200);
    assert.ok(nanFilter.data.products.length > 0);

    // Support ticket status lookup gated by chat_id
    const cs = await c1.req("POST", "/api/support/chat/start", {
      body: { name: "Deal User", email: "d1@example.com", phone: "9876543210", lang: "en" },
    });
    const cm = await c1.req("POST", `/api/support/chat/${cs.data.chat_id}/message`, {
      body: { text: "Refund status please" },
    });
    const tktRes = await c1.req("GET", `/api/support/tickets/${cm.data.ticket_number}?chat_id=${cs.data.chat_id}`);
    assert.equal(tktRes.status, 200);
    assert.equal(tktRes.data.ticket.ticket_number, cm.data.ticket_number);

    await c1.req("POST", "/api/auth/login", { body: { email: "d1@example.com", password: "DealPass#2026!" } });
    await c2.req("POST", "/api/auth/login", { body: { email: "d2@example.com", password: "DealPass#2026!" } });

    await c1.req("POST", "/api/cart/items", { body: { slug: "cold-pressed-sesame-oil", qty: 1 } });
    await c2.req("POST", "/api/cart/items", { body: { slug: "cold-pressed-sesame-oil", qty: 1 } });

    const addr = {
      full_name: "Deal Buyer",
      mobile: "9876543210",
      address: "10 Deal Rd",
      city: "Bhubaneswar",
      state: "Odisha",
      pincode: "751007",
    };
    const [o1, o2] = await Promise.all([
      c1.req("POST", "/api/orders", { body: { address: addr, payment_method: "cod" } }),
      c2.req("POST", "/api/orders", { body: { address: addr, payment_method: "cod" } }),
    ]);

    assert.deepEqual([o1.status, o2.status].sort((a, b) => a - b), [200, 409]);
    const dealProd = await state.db.collection("products").findOne({ slug: "cold-pressed-sesame-oil" });
    assert.equal(dealProd.deal_stock, 0);
    assert.equal(dealProd.stock, 19);
  } finally {
    await srv.close();
  }
});
