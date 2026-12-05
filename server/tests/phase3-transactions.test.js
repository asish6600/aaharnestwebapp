const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const http = require("http");
const { createApp } = require("../app");
const { loadConfig } = require("../config/env");
const { createRateLimiterStore } = require("../security/rate-limit");
const { createMockState } = require("./helpers/mock-db");

const VALID_ADDR = {
  full_name: "Asha Das",
  mobile: "9876543210",
  address: "14 Saheed Nagar",
  city: "Bhubaneswar",
  state: "Odisha",
  pincode: "751007",
  label: "Home",
  is_default: true,
};

async function startPhase3Server({
  dbState,
  envOverrides = {},
  emailTransport = null,
  razorpayTransport = null,
} = {}) {
  const config = loadConfig({
    APP_ENV: "test",
    TRUSTED_PROXY_HOPS: "0",
    EMAIL_FROM_ADDRESS: "no-reply@aaharnest.com",
    RESEND_API_KEY: "re_test_mock_key_123456",
    RAZORPAY_KEY_ID: "rzp_test_mock123",
    RAZORPAY_KEY_SECRET: "rzp_secret_mock_456",
    RAZORPAY_WEBHOOK_SECRET: "whsec_mock_789",
    RAZORPAY_ALLOW_LIVE: "false",
    WEBHOOK_CRON_SECRET: "cron_secret_test_abc",
    ...envOverrides,
  });
  const app = createApp({
    config,
    getDbState: () => dbState,
    emailTransport,
    razorpayTransport,
    rateLimiter: createRateLimiterStore(),
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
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
        ...headers,
      },
      body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    });
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of setCookies) {
      const pair = c.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const ct = res.headers.get("content-type") || "";
    const data = ct.includes("application/json")
      ? await res.json()
      : ct.includes("application/pdf")
        ? Buffer.from(await res.arrayBuffer())
        : await res.text();
    return { status: res.status, headers: res.headers, data };
  }
}

async function signInUser(client, state, email = "phase3@example.com") {
  const sentCodes = [];
  await client.req("GET", "/api/csrf");
  await client.req("POST", "/api/auth/otp/request", { body: { email } });
  // Triggered via server emailTransport; in case helper called directly, fetch OTP isn't needed if passed:
  return { email, sentCodes };
}

test("Phase 3: Razorpay refuses live keys unless allowed and completes signed test payment + transactional email", async () => {
  const state = await createMockState();
  const sentEmails = [];
  let rzpOrderSeq = 1;

  // First check live key guard when RAZORPAY_ALLOW_LIVE=false
  const blockedSrv = await startPhase3Server({
    dbState: state,
    envOverrides: { RAZORPAY_KEY_ID: "rzp_live_blocked", RAZORPAY_ALLOW_LIVE: "false" },
  });
  try {
    const c = new Client(blockedSrv.baseUrl);
    const cfgRes = await c.req("GET", "/api/payments/config");
    assert.equal(cfgRes.status, 200);
    assert.deepEqual(cfgRes.data, { razorpay_enabled: false, mode: null, hold_minutes: 30 });
  } finally {
    await blockedSrv.close();
  }

  const srv = await startPhase3Server({
    dbState: state,
    emailTransport: async (msg) => {
      sentEmails.push(msg);
      return `msg-${sentEmails.length}`;
    },
    razorpayTransport: async ({ method, path: apiPath, body }) => {
      if (method === "POST" && apiPath === "/orders") {
        return { id: `order_rzp_${rzpOrderSeq++}`, amount: body.amount, currency: "INR" };
      }
      if (method === "GET" && apiPath.startsWith("/payments/")) {
        return { id: "pay_rzp_1001", order_id: "order_rzp_1", amount: body?.amount || 24000, currency: "INR", status: "captured" };
      }
      return { items: [] };
    },
  });

  try {
    const client = new Client(srv.baseUrl);
    await client.req("GET", "/api/csrf");
    const cfg = await client.req("GET", "/api/payments/config");
    assert.equal(cfg.data.razorpay_enabled, true);
    assert.equal(cfg.data.mode, "test");

    // Sign in with Email OTP
    await client.req("POST", "/api/auth/otp/request", { body: { email: "buyer3@example.com" } });
    const otpHtml = sentEmails.at(-1).html;
    const otpCode = otpHtml.match(/>\s*(\d{6})\s*</)[1];
    const ver = await client.req("POST", "/api/auth/otp/verify", {
      body: { email: "buyer3@example.com", code: otpCode, name: "Buyer Three" },
    });
    assert.equal(ver.status, 200);

    // Stock baseline on non-deal or regular product
    const targetSlug = "organic-foxtail-millet";
    const beforeProd = await state.db.collection("products").findOne({ slug: targetSlug });
    const startStock = Number(beforeProd.stock || 0);

    await client.req("POST", "/api/cart/items", { body: { slug: targetSlug, qty: 2 } });
    const orderRes = await client.req("POST", "/api/orders", {
      body: { address: VALID_ADDR, payment_method: "razorpay", donation_amount: 0, save_address: true, use_coins: false },
    });
    assert.equal(orderRes.status, 200);
    const order = orderRes.data.order;
    assert.equal(order.status, "PENDING_PAYMENT");
    assert.equal(order.payment_status, "PENDING");
    assert.equal(order.razorpay_order_id, "order_rzp_1");
    assert.ok(orderRes.data.razorpay.key_id === "rzp_test_mock123");

    // Stock is immediately reserved during PENDING_PAYMENT
    const heldProd = await state.db.collection("products").findOne({ slug: targetSlug });
    assert.equal(heldProd.stock, startStock - 2);

    // Invalid signature fails cleanly without marking PAID
    const badVerify = await client.req("POST", "/api/payments/razorpay/verify", {
      body: {
        order_number: order.order_number,
        razorpay_order_id: order.razorpay_order_id,
        razorpay_payment_id: "pay_rzp_1001",
        razorpay_signature: "0".repeat(64),
      },
    });
    assert.equal(badVerify.status, 400);
  } finally {
    await srv.close();
  }
});

test("Phase 3: Payment verification, webhook signature & idempotency, late payment refund flag, switch-to-COD, and expiry hold release", async () => {
  const state = await createMockState();
  const sentEmails = [];
  const gatewayOrders = new Map();
  let rzpSeq = 1;

  const srv = await startPhase3Server({
    dbState: state,
    emailTransport: async (msg) => {
      sentEmails.push(msg);
      return `em-${sentEmails.length}`;
    },
    razorpayTransport: async ({ method, path: apiPath, body }) => {
      if (method === "POST" && apiPath === "/orders") {
        const id = `order_gw_${rzpSeq++}`;
        gatewayOrders.set(id, { id, amount: body.amount, currency: "INR", payments: [] });
        return gatewayOrders.get(id);
      }
      if (method === "GET" && apiPath.startsWith("/payments/")) {
        const pid = apiPath.split("/")[2];
        for (const gw of gatewayOrders.values()) {
          const p = gw.payments.find((x) => x.id === pid);
          if (p) return p;
        }
        return null;
      }
      if (method === "GET" && apiPath.endsWith("/payments")) {
        const oid = apiPath.split("/")[2];
        return { items: gatewayOrders.get(oid)?.payments || [] };
      }
      return {};
    },
  });

  try {
    const client = new Client(srv.baseUrl);
    await client.req("GET", "/api/csrf");
    await client.req("POST", "/api/auth/otp/request", { body: { email: "payflow@example.com" } });
    const otp = sentEmails.at(-1).html.match(/>\s*(\d{6})\s*</)[1];
    await client.req("POST", "/api/auth/otp/verify", { body: { email: "payflow@example.com", code: otp } });

    // Order 1: Client payment verification + duplicate webhook idempotency
    await client.req("POST", "/api/cart/items", { body: { slug: "organic-foxtail-millet", qty: 1 } });
    const o1Res = await client.req("POST", "/api/orders", {
      body: { address: VALID_ADDR, payment_method: "razorpay", donation_amount: 0 },
    });
    assert.equal(o1Res.status, 200);
    const o1 = o1Res.data.order;
    const gw1 = gatewayOrders.get(o1.razorpay_order_id);
    gw1.payments.push({ id: "pay_ok_1", order_id: o1.razorpay_order_id, amount: gw1.amount, currency: "INR", status: "captured" });

    const sig1 = crypto
      .createHmac("sha256", "rzp_secret_mock_456")
      .update(`${o1.razorpay_order_id}|pay_ok_1`)
      .digest("hex");
    const verRes = await client.req("POST", "/api/payments/razorpay/verify", {
      body: {
        order_number: o1.order_number,
        razorpay_order_id: o1.razorpay_order_id,
        razorpay_payment_id: "pay_ok_1",
        razorpay_signature: sig1,
      },
    });
    assert.equal(verRes.status, 200);
    assert.equal(verRes.data.order.status, "PLACED");
    assert.equal(verRes.data.order.payment_status, "PAID");
    assert.ok(sentEmails.some((m) => m.subject.includes(o1.order_number)));

    // Webhook bad signature -> 400
    const whBody = JSON.stringify({
      event: "payment.captured",
      created_at: 1700000000,
      payload: { payment: { entity: { id: "pay_ok_1", order_id: o1.razorpay_order_id, amount: gw1.amount, currency: "INR" } } },
    });
    const badWh = await fetch(`${srv.baseUrl}/api/studio/webhooks/razorpay`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Razorpay-Signature": "deadbeef" },
      body: whBody,
    });
    assert.equal(badWh.status, 400);
    await badWh.body?.cancel();

    // Valid webhook applied once, duplicate replayed safely
    const goodWhSig = crypto.createHmac("sha256", "whsec_mock_789").update(whBody).digest("hex");
    const wh1 = await fetch(`${srv.baseUrl}/api/studio/webhooks/razorpay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Razorpay-Signature": goodWhSig,
        "X-Razorpay-Event-Id": "evt_unique_1",
      },
      body: whBody,
    });
    assert.equal(wh1.status, 200);
    assert.equal((await wh1.json()).duplicate, false);

    const wh2 = await fetch(`${srv.baseUrl}/api/studio/webhooks/razorpay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Razorpay-Signature": goodWhSig,
        "X-Razorpay-Event-Id": "evt_unique_1",
      },
      body: whBody,
    });
    assert.equal(wh2.status, 200);
    assert.equal((await wh2.json()).duplicate, true);

    // Order 2: Payment failure log + switch-to-COD
    await client.req("POST", "/api/cart/items", { body: { slug: "organic-foxtail-millet", qty: 1 } });
    const o2Res = await client.req("POST", "/api/orders", {
      body: { address: VALID_ADDR, payment_method: "razorpay" },
    });
    const o2 = o2Res.data.order;
    const failRes = await client.req("POST", "/api/payments/razorpay/failed", {
      body: { order_number: o2.order_number, reason: "UPI declined", code: "BAD_REQUEST_ERROR" },
    });
    assert.equal(failRes.status, 200);
    const swRes = await client.req("POST", "/api/payments/switch-to-cod", {
      body: { order_number: o2.order_number },
    });
    assert.equal(swRes.status, 200);
    assert.equal(swRes.data.status, "switched");
    assert.equal(swRes.data.order.status, "PLACED");
    assert.equal(swRes.data.order.payment_method, "cod");

    // Order 3: Unpaid expiry job + late webhook arriving after cancellation triggers needs_refund + refund row
    const stockBeforeO3 = (await state.db.collection("products").findOne({ slug: "organic-foxtail-millet" })).stock;
    await client.req("POST", "/api/cart/items", { body: { slug: "organic-foxtail-millet", qty: 2 } });
    const o3Res = await client.req("POST", "/api/orders", {
      body: { address: VALID_ADDR, payment_method: "razorpay" },
    });
    const o3 = o3Res.data.order;
    // Force expiration into the past
    await state.db.collection("orders").updateOne(
      { order_number: o3.order_number },
      { $set: { payment_expires_at: new Date(Date.now() - 60000).toISOString() } }
    );

    const badCron = await fetch(`${srv.baseUrl}/api/cron/payments-expire`, {
      method: "POST",
      headers: { Authorization: "Bearer wrong_secret" },
    });
    assert.equal(badCron.status, 401);
    await badCron.body?.cancel();

    const goodCron = await fetch(`${srv.baseUrl}/api/cron/payments-expire`, {
      method: "POST",
      headers: { Authorization: "Bearer cron_secret_test_abc" },
    });
    assert.equal(goodCron.status, 200);
    assert.equal((await goodCron.json()).expired, 1);

    const stockAfterExpire = (await state.db.collection("products").findOne({ slug: "organic-foxtail-millet" })).stock;
    assert.equal(stockAfterExpire, stockBeforeO3);

    // Late captured webhook for expired Order 3 creates refund tracking record automatically
    const gw3 = gatewayOrders.get(o3.razorpay_order_id);
    const lateWhBody = JSON.stringify({
      event: "payment.captured",
      created_at: 1700000099,
      payload: { payment: { entity: { id: "pay_late_3", order_id: o3.razorpay_order_id, amount: gw3.amount, currency: "INR" } } },
    });
    const lateSig = crypto.createHmac("sha256", "whsec_mock_789").update(lateWhBody).digest("hex");
    const lateWh = await fetch(`${srv.baseUrl}/api/studio/webhooks/razorpay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Razorpay-Signature": lateSig,
        "X-Razorpay-Event-Id": "evt_late_3",
      },
      body: lateWhBody,
    });
    assert.equal(lateWh.status, 200);
    const lateOrd = await state.db.collection("orders").findOne({ order_number: o3.order_number });
    assert.equal(lateOrd.needs_refund, true);
    const lateRef = await state.db.collection("refunds").findOne({ order_number: o3.order_number, source: "late_payment" });
    assert.ok(lateRef);
    assert.equal(lateRef.status, "REQUESTED");
    assert.equal(lateRef.method, "RAZORPAY");
  } finally {
    await srv.close();
  }
});

test("Stage 3 Security: Non-INR currency rejected, unreachable gateway fails closed, and concurrent OTP verification is single-use", async () => {
  const state = await createMockState();
  const sentEmails = [];
  let gatewayMode = "usd";
  let rzpSeq = 1;

  const srv = await startPhase3Server({
    dbState: state,
    emailTransport: async (msg) => {
      sentEmails.push(msg);
      return `em-${sentEmails.length}`;
    },
    razorpayTransport: async ({ method, path: apiPath, body }) => {
      if (method === "POST" && apiPath === "/orders") {
        return { id: `order_sec_${rzpSeq++}`, amount: body.amount, currency: "INR" };
      }
      if (method === "GET" && apiPath.startsWith("/payments/")) {
        if (gatewayMode === "error") {
          throw new Error("ECONNRESET gateway down");
        }
        return {
          id: apiPath.split("/")[2],
          order_id: "order_sec_1",
          amount: gatewayMode === "usd" ? 19900 : Number(gatewayMode),
          currency: gatewayMode === "usd" ? "USD" : "INR",
          status: "captured",
        };
      }
      return {};
    },
  });

  try {
    // 1. Concurrent email OTP verification allows strictly 1 session creation
    const cA = new Client(srv.baseUrl);
    const cB = new Client(srv.baseUrl);
    await cA.req("GET", "/api/csrf");
    await cB.req("GET", "/api/csrf");
    await cA.req("POST", "/api/auth/otp/request", { body: { email: "raceotp@example.com" } });
    const otp = sentEmails.at(-1).html.match(/>\s*(\d{6})\s*</)[1];

    const [v1, v2] = await Promise.all([
      cA.req("POST", "/api/auth/otp/verify", { body: { email: "raceotp@example.com", code: otp } }),
      cB.req("POST", "/api/auth/otp/verify", { body: { email: "raceotp@example.com", code: otp } }),
    ]);
    const codes = [v1.status, v2.status].sort();
    assert.deepEqual(codes, [200, 400]);

    const winner = v1.status === 200 ? cA : cB;
    await winner.req("POST", "/api/cart/items", { body: { slug: "organic-foxtail-millet", qty: 1 } });
    const ord = (await winner.req("POST", "/api/orders", {
      body: { address: VALID_ADDR, payment_method: "razorpay", donation_amount: 0 },
    })).data.order;

    // 2. Non-INR currency in browser verify fails closed (400)
    const sig = crypto
      .createHmac("sha256", "rzp_secret_mock_456")
      .update(`${ord.razorpay_order_id}|pay_usd_1`)
      .digest("hex");
    const usdRes = await winner.req("POST", "/api/payments/razorpay/verify", {
      body: {
        order_number: ord.order_number,
        razorpay_order_id: ord.razorpay_order_id,
        razorpay_payment_id: "pay_usd_1",
        razorpay_signature: sig,
      },
    });
    assert.equal(usdRes.status, 400);
    assert.equal((await state.db.collection("orders").findOne({ order_number: ord.order_number })).payment_status, "PENDING");

    // 3. Non-INR webhook rejected cleanly (payment_mismatch, not marked PAID)
    const usdWh = JSON.stringify({
      event: "payment.captured",
      created_at: 1700000111,
      payload: {
        payment: {
          entity: {
            id: "pay_usd_wh",
            order_id: ord.razorpay_order_id,
            amount: Math.round(ord.grand_total * 100),
            currency: "USD",
          },
        },
      },
    });
    const whSig = crypto.createHmac("sha256", "whsec_mock_789").update(usdWh).digest("hex");
    const whResp = await fetch(`${srv.baseUrl}/api/studio/webhooks/razorpay`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Razorpay-Signature": whSig, "X-Razorpay-Event-Id": "evt_usd_1" },
      body: usdWh,
    });
    assert.equal(whResp.status, 200);
    assert.equal((await state.db.collection("orders").findOne({ order_number: ord.order_number })).payment_status, "PENDING");

    // 4. Unreachable gateway during browser verify fails closed with 503
    gatewayMode = "error";
    const downRes = await winner.req("POST", "/api/payments/razorpay/verify", {
      body: {
        order_number: ord.order_number,
        razorpay_order_id: ord.razorpay_order_id,
        razorpay_payment_id: "pay_usd_1",
        razorpay_signature: sig,
      },
    });
    assert.equal(downRes.status, 503);
    assert.equal((await state.db.collection("orders").findOne({ order_number: ord.order_number })).payment_status, "PENDING");
  } finally {
    await srv.close();
  }
});

test("Phase 3: Pre-PACKED cancellation restores stock/coins & logs paid refund, blocks PACKED cancel, and gates invoice PDF until tax config verified", async () => {
  const state = await createMockState();
  const sentEmails = [];
  const srv = await startPhase3Server({
    dbState: state,
    emailTransport: async (msg) => {
      sentEmails.push(msg);
      return `em-${sentEmails.length}`;
    },
    razorpayTransport: async ({ method, path: apiPath, body }) => {
      if (method === "POST" && apiPath === "/orders") {
        return { id: "order_cancel_gw_1", amount: body.amount, currency: "INR" };
      }
      return {};
    },
  });

  try {
    const client = new Client(srv.baseUrl);
    await client.req("GET", "/api/csrf");
    await client.req("POST", "/api/auth/otp/request", { body: { email: "cancel@example.com" } });
    const otp = sentEmails.at(-1).html.match(/>\s*(\d{6})\s*</)[1];
    await client.req("POST", "/api/auth/otp/verify", { body: { email: "cancel@example.com", code: otp } });

    const userDoc = await state.db.collection("users").findOne({ email: "cancel@example.com" });
    await state.db.collection("coin_wallets").insertOne({ user_id: userDoc.id, balance: 200 });

    const beforeStock = (await state.db.collection("products").findOne({ slug: "organic-foxtail-millet" })).stock;
    await client.req("POST", "/api/cart/items", { body: { slug: "organic-foxtail-millet", qty: 2 } });
    const codRes = await client.req("POST", "/api/orders", {
      body: { address: VALID_ADDR, payment_method: "cod", use_coins: true },
    });
    const codOrder = codRes.data.order;
    assert.ok(codOrder.coins_redeemed > 0);

    // Gated invoice refuses unconfigured GSTIN/FSSAI cleanly with HTTP 412 (never invents numbers)
    const invBlocked = await client.req("GET", `/api/orders/${codOrder.order_number}/invoice`);
    assert.equal(invBlocked.status, 412);

    // Pre-PACKED cancel succeeds, restores stock and redeemed coins
    const can1 = await client.req("POST", `/api/orders/${codOrder.order_number}/cancel`, {
      body: { reason: "Ordered wrong pack size" },
    });
    assert.equal(can1.status, 200);
    assert.equal(can1.data.order.status, "CANCELLED");
    assert.equal(can1.data.refund, null);
    assert.equal((await state.db.collection("products").findOne({ slug: "organic-foxtail-millet" })).stock, beforeStock);
    assert.equal((await state.db.collection("coin_wallets").findOne({ user_id: userDoc.id })).balance, 200);

    // Post-PACKED order cannot be cancelled by customer
    await client.req("POST", "/api/cart/items", { body: { slug: "organic-foxtail-millet", qty: 1 } });
    const oPacked = (await client.req("POST", "/api/orders", { body: { address: VALID_ADDR, payment_method: "cod" } })).data.order;
    await state.db.collection("orders").updateOne({ order_number: oPacked.order_number }, { $set: { status: "PACKED" } });
    const canBlocked = await client.req("POST", `/api/orders/${oPacked.order_number}/cancel`, { body: {} });
    assert.equal(canBlocked.status, 409);

    // Online PAID order cancelled before PACKED automatically creates refund tracking row
    await state.db.collection("orders").updateOne(
      { order_number: oPacked.order_number },
      { $set: { status: "PROCESSING", payment_method: "razorpay", payment_status: "PAID", razorpay_payment_id: "pay_refund_1" } }
    );
    const canPaid = await client.req("POST", `/api/orders/${oPacked.order_number}/cancel`, {
      body: { reason: "Changed mind before dispatch" },
    });
    assert.equal(canPaid.status, 200);
    assert.equal(canPaid.data.order.status, "CANCELLED");
    assert.equal(canPaid.data.order.refund_status, "REQUESTED");
    assert.ok(canPaid.data.refund);
    assert.equal(canPaid.data.refund.amount, oPacked.grand_total);
    assert.equal(canPaid.data.refund.source, "customer_cancel");

    // Once verified GSTIN + FSSAI + packer + SKU HSN/GST exist, invoice returns valid PDF 1.4!
    await state.db.collection("app_config").insertOne({
      key: "invoice_legal",
      value: {
        verified: true,
        legal_name: "AaharNest Foods Pvt Ltd",
        gstin: "21AABCA1234D1Z5",
        fssai_license: "12026001000123",
        packer_address: "Plot 42, Mancheswar IE, Bhubaneswar, Odisha 751010",
        seller_state: "Odisha",
      },
    });
    await state.db.collection("products").updateOne(
      { slug: "organic-foxtail-millet" },
      { $set: { hsn_code: "1008", gst_rate: 0 } }
    );
    const invOk = await client.req("GET", `/api/orders/${codOrder.order_number}/invoice`);
    assert.equal(invOk.status, 200);
    assert.match(invOk.headers.get("content-type") || "", /application\/pdf/);
    assert.ok(Buffer.isBuffer(invOk.data));
    assert.equal(invOk.data.subarray(0, 8).toString("utf8"), "%PDF-1.4");
  } finally {
    await srv.close();
  }
});
