const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { createApp } = require("../app");
const { loadConfig } = require("../config/env");
const { hashPassword } = require("../security/password");
const { computeTotp } = require("../security/studio-auth");
const { createRateLimiterStore } = require("../security/rate-limit");
const { createMockState } = require("./helpers/mock-db");

async function startStudioServer({ dbState, envOverrides = {}, emailTransport = null, razorpayTransport = null } = {}) {
  const config = loadConfig({
    APP_ENV: "test",
    TRUSTED_PROXY_HOPS: "0",
    STUDIO_SECRET_KEY: "test_studio_secret_key_for_aes_gcm_32bytes",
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

class StudioClient {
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
        ...(this.studioCsrf && !["GET", "HEAD", "OPTIONS"].includes(method) ? { "X-Studio-CSRF": this.studioCsrf } : {}),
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
    const data = ct.includes("application/json") ? await res.json() : await res.text();
    if (data && typeof data === "object" && data.csrf) {
      this.studioCsrf = data.csrf;
    }
    return { status: res.status, headers: res.headers, data };
  }
}

async function seedStaff(db, { id = crypto.randomUUID(), email, name, roles, password, mustChange = false }) {
  await db.collection("staff").insertOne({
    id,
    email,
    name,
    roles,
    status: "ACTIVE",
    password_hash: await hashPassword(password),
    must_change_password: mustChange,
    mfa_enabled: false,
    mfa_secret_enc: null,
    recovery_codes: [],
    failed_logins: 0,
    created_at: new Date().toISOString(),
  });
  return id;
}

test("Phase 4: Admin Studio auth, password change, TOTP MFA enrollment, RBAC enforcement & tamper-evident audit chain", async () => {
  const state = await createMockState();
  await seedStaff(state.db, {
    email: "founder@aaharnest.com",
    name: "Asish Founder",
    roles: ["super_admin"],
    password: "TempPassword#2026!",
    mustChange: true,
  });
  await seedStaff(state.db, {
    email: "catalog@aaharnest.com",
    name: "Catalog Lead",
    roles: ["product_manager"],
    password: "Inventory#Strong!2026",
    mustChange: false,
  });

  const srv = await startStudioServer({ dbState: state });
  try {
    const admin = new StudioClient(srv.baseUrl);
    await admin.req("GET", "/api/csrf");

    // Unauthenticated call returns 401
    assert.equal((await admin.req("GET", "/api/studio/dashboard")).status, 401);

    // Login -> stage = password_change
    const login1 = await admin.req("POST", "/api/studio/auth/login", {
      body: { email: "founder@aaharnest.com", password: "TempPassword#2026!" },
    });
    assert.equal(login1.status, 200);
    assert.equal(login1.data.stage, "password_change");

    // Change password -> stage = mfa_setup
    const chg = await admin.req("POST", "/api/studio/auth/password/change", {
      body: { current_password: "TempPassword#2026!", new_password: "Stronger!Nest#2026A" },
    });
    assert.equal(chg.status, 200);
    assert.equal(chg.data.stage, "mfa_setup");

    // Setup MFA & enable with live TOTP code
    const setup = await admin.req("POST", "/api/studio/auth/mfa/setup", { body: {} });
    assert.equal(setup.status, 200);
    assert.ok(setup.data.secret);
    assert.match(setup.data.qr_data_url, /^data:image\/svg\+xml;base64,/);

    const code = computeTotp(setup.data.secret);
    const enabled = await admin.req("POST", "/api/studio/auth/mfa/enable", { body: { code } });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.data.stage, "full");
    assert.equal(enabled.data.recovery_codes.length, 10);

    // Super admin verifies audit log chain intact
    const verifyChain = await admin.req("GET", "/api/studio/audit/verify");
    assert.equal(verifyChain.status, 200);
    assert.equal(verifyChain.data.intact, true);
    assert.ok(verifyChain.data.checked >= 3);

    // Product manager signs in and completes MFA setup, then verifies RBAC denial on orders & staff
    const pm = new StudioClient(srv.baseUrl);
    await pm.req("GET", "/api/csrf");
    const pmLog = await pm.req("POST", "/api/studio/auth/login", {
      body: { email: "catalog@aaharnest.com", password: "Inventory#Strong!2026" },
    });
    assert.equal(pmLog.data.stage, "mfa_setup");
    const pmSetup = await pm.req("POST", "/api/studio/auth/mfa/setup", { body: {} });
    await pm.req("POST", "/api/studio/auth/mfa/enable", { body: { code: computeTotp(pmSetup.data.secret) } });

    assert.equal((await pm.req("GET", "/api/studio/orders")).status, 403);
    assert.equal((await pm.req("GET", "/api/studio/staff")).status, 403);

    // Product manager CAN create product, update inventory & publish deals
    const createdProd = await pm.req("POST", "/api/admin/products", {
      body: {
        name: "Kodo Millet Flour",
        slug: "kodo-millet-flour-500g",
        price: 145,
        mrp: 170,
        pack_size: "500 g",
        stock: 25,
        category: "flours",
      },
    });
    assert.equal(createdProd.status, 200);
    assert.equal(createdProd.data.product.stock, 25);

    const invUpd = await pm.req("PATCH", "/api/admin/inventory/kodo-millet-flour-500g", {
      body: { stock: 4, low_stock_threshold: 10 },
    });
    assert.equal(invUpd.status, 200);
    assert.equal(invUpd.data.product.stock, 4);

    // Audit chain remains intact even after RBAC denials + catalog mutations
    const chain2 = await admin.req("GET", "/api/studio/audit/verify");
    assert.equal(chain2.data.intact, true);
  } finally {
    await srv.close();
  }
});

test("Phase 4: Order fulfilment, manual AWB tracking, DELIVERED loyalty release, dual-approval refunds, and dashboard analytics", async () => {
  const state = await createMockState();
  const sentEmails = [];
  const srv = await startStudioServer({
    dbState: state,
    emailTransport: async (msg) => {
      sentEmails.push(msg);
      return `em-${sentEmails.length}`;
    },
    razorpayTransport: async ({ method, path: apiPath, body }) => {
      if (method === "POST" && apiPath.endsWith("/refund")) {
        return { id: "rfnd_gw_9001", amount: body.amount, status: "processed" };
      }
      return {};
    },
  });

  try {
    // Seed customer + orders + two refund/order managers (second-person approval)
    const custId = crypto.randomUUID();
    await state.db.collection("users").insertOne({
      id: custId,
      email: "customer@example.com",
      display_name: "Priya",
      account_status: "ACTIVE",
    });

    await seedStaff(state.db, {
      email: "ops1@aaharnest.com",
      name: "Ops Manager",
      roles: ["order_manager", "refund_manager", "finance.view"],
      password: "OpsOne!Strong#2026",
    });
    await seedStaff(state.db, {
      email: "refund2@aaharnest.com",
      name: "Finance Approver",
      roles: ["refund_manager", "super_admin"],
      password: "RefundTwo!Strong#2026",
    });

    const loginFull = async (email, password) => {
      const c = new StudioClient(srv.baseUrl);
      await c.req("GET", "/api/csrf");
      await c.req("POST", "/api/studio/auth/login", { body: { email, password } });
      const s = await c.req("POST", "/api/studio/auth/mfa/setup", { body: {} });
      await c.req("POST", "/api/studio/auth/mfa/enable", { body: { code: computeTotp(s.data.secret) } });
      return { client: c, secret: s.data.secret };
    };

    const ops1 = await loginFull("ops1@aaharnest.com", "OpsOne!Strong#2026");
    const approver2 = await loginFull("refund2@aaharnest.com", "RefundTwo!Strong#2026");

    // Seed COD placed order + pending coins
    const ts = new Date().toISOString();
    await state.db.collection("orders").insertOne({
      id: crypto.randomUUID(),
      order_number: "AN261205999111",
      user_id: custId,
      items: [{ slug: "organic-foxtail-millet", name: "Organic Foxtail Millet", pack_size: "500 g", qty: 1, price: 250, line_total: 250 }],
      product_subtotal: 250,
      shipping: 49,
      grand_total: 299,
      payment_method: "cod",
      payment_status: "PENDING",
      status: "PLACED",
      address: { full_name: "Priya", mobile: "9876543210", address: "12 MG Rd", city: "Cuttack", state: "Odisha", pincode: "753001" },
      status_history: [{ status: "PLACED", at: ts }],
      created_at: ts,
      updated_at: ts,
    });
    await state.db.collection("coin_ledger").insertOne({
      id: crypto.randomUUID().replace(/-/g, ""),
      user_id: custId,
      type: "EARN_PENDING",
      coins: 50,
      status: "PENDING",
      order_number: "AN261205999111",
      idem: "pending:AN261205999111:0",
      at: ts,
    });

    // Seed online paid order for Razorpay refund verification
    await state.db.collection("orders").insertOne({
      id: crypto.randomUUID(),
      order_number: "AN261205999222",
      user_id: custId,
      items: [{ slug: "organic-foxtail-millet", name: "Organic Foxtail Millet", pack_size: "500 g", qty: 2, price: 250, line_total: 500 }],
      product_subtotal: 500,
      shipping: 0,
      grand_total: 500,
      payment_method: "razorpay",
      payment_status: "PAID",
      razorpay_payment_id: "pay_live_sandbox_123",
      status: "DELIVERED",
      address: { full_name: "Priya", mobile: "9876543210", address: "12 MG Rd", city: "Cuttack", state: "Odisha", pincode: "753001" },
      status_history: [{ status: "PLACED", at: ts }, { status: "DELIVERED", at: ts }],
      created_at: ts,
      updated_at: ts,
    });

    // Ops enters Manual Courier AWB & transitions status -> SHIPPED -> DELIVERED (credits 50 coins!)
    const shipRes = await ops1.client.req("PUT", "/api/studio/orders/AN261205999111/shipment", {
      body: { carrier: "Delhivery", tracking_number: "DLV77889900", note: "Bhubaneswar hub" },
    });
    assert.equal(shipRes.status, 200);
    assert.equal(shipRes.data.shipment.provider, "manual");
    assert.equal(shipRes.data.shipment.tracking_number, "DLV77889900");

    const shipStatus = await ops1.client.req("PUT", "/api/admin/orders/AN261205999111/status", {
      body: { status: "SHIPPED" },
    });
    assert.equal(shipStatus.status, 200);
    assert.ok(sentEmails.some((e) => e.subject.includes("SHIPPED") && e.html.includes("DLV77889900")));

    const delivStatus = await ops1.client.req("PUT", "/api/admin/orders/AN261205999111/status", {
      body: { status: "DELIVERED" },
    });
    assert.equal(delivStatus.status, 200);
    const wallet = await state.db.collection("coin_wallets").findOne({ user_id: custId });
    assert.equal(wallet.balance, 50);

    // Order CSV export succeeds & is audit-logged
    const csvRes = await ops1.client.req("GET", "/api/studio/orders/export.csv");
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.data, /AN261205999111/);
    assert.match(csvRes.data, /DLV77889900/);

    // Refund lifecycle: ops1 creates & verifies -> ops1 blocked from self-approving (403) -> approver2 approves -> ops1 initiates Razorpay refund
    const refCreate = await ops1.client.req("POST", "/api/studio/refunds", {
      body: {
        order_number: "AN261205999222",
        type: "REFUND",
        reason: "DAMAGED",
        amount: 250,
        description: "Outer jar leaked during transit",
      },
    });
    assert.equal(refCreate.status, 200);
    const rid = refCreate.data.refund.id;

    const refVer = await ops1.client.req("POST", `/api/studio/refunds/${rid}/action`, {
      body: { action: "verify", note: "Photo evidence verified" },
    });
    assert.equal(refVer.status, 200);
    assert.equal(refVer.data.refund.status, "VERIFIED");

    const selfApprove = await ops1.client.req("POST", `/api/studio/refunds/${rid}/action`, {
      body: { action: "approve", mfa_code: computeTotp(ops1.secret) },
    });
    assert.equal(selfApprove.status, 403);

    const secApprove = await approver2.client.req("POST", `/api/studio/refunds/${rid}/action`, {
      body: { action: "approve", mfa_code: computeTotp(approver2.secret, { stepOffset: 1 }) },
    });
    assert.equal(secApprove.status, 200);
    assert.equal(secApprove.data.refund.status, "APPROVED");

    const refInit = await ops1.client.req("POST", `/api/studio/refunds/${rid}/action`, {
      body: { action: "initiate", mfa_code: computeTotp(ops1.secret, { stepOffset: 1 }) },
    });
    assert.equal(refInit.status, 200);
    assert.equal(refInit.data.refund.status, "PROCESSING");
    assert.equal(refInit.data.refund.razorpay_refund_id, "rfnd_gw_9001");

    // Dashboard metrics for super_admin include orders, revenue & pending refunds
    const dash = await approver2.client.req("GET", "/api/studio/dashboard");
    assert.equal(dash.status, 200);
    assert.equal(dash.data.orders.total, 2);
    assert.equal(dash.data.revenue.gross_total, 799);
    assert.equal(dash.data.refunds.pending, 1);

    // Grievance creation & resolution
    const grCreate = await approver2.client.req("POST", "/api/studio/grievances", {
      body: {
        complainant_name: "Ravi Rout",
        complainant_email: "ravi@example.com",
        category: "DELIVERY",
        description: "Parcel delayed at regional sorting hub for 4 days",
        order_number: "AN261205999111",
      },
    });
    assert.equal(grCreate.status, 200);
    const gid = grCreate.data.grievance.id;
    const grRes = await approver2.client.req("PATCH", `/api/studio/grievances/${gid}`, {
      body: { status: "RESOLVED", resolution: "Delivered and verified with customer" },
    });
    assert.equal(grRes.status, 200);
    assert.equal(grRes.data.grievance.status, "RESOLVED");
  } finally {
    await srv.close();
  }
});

test("Stage 4 Security: Refund concurrency, timeout/retry idempotency, reconciliation, manual payout race & audit-chain concurrency", async () => {
  const state = await createMockState();
  const rzpCalls = [];
  let rzpRefundBehavior = "ok";
  let reconcileRefundList = [];
  let reconcileSingle = null;
  const { PaymentGatewayError } = require("../services/razorpay-service");

  const srv = await startStudioServer({
    dbState: state,
    emailTransport: async () => "em_mock",
    razorpayTransport: async ({ method, path: apiPath, body, headers }) => {
      rzpCalls.push({ method, path: apiPath, body, headers });
      if (method === "POST" && apiPath.endsWith("/refund")) {
        if (rzpRefundBehavior === "timeout") {
          throw new PaymentGatewayError(504, "Simulated Razorpay timeout", {
            ambiguous: true,
            retryable: true,
            gatewayCode: "TIMEOUT",
          });
        }
        await new Promise((r) => setTimeout(r, 25));
        return { id: "rfnd_conc_1001", amount: body.amount, status: "created", notes: body.notes, receipt: body.receipt };
      }
      if (method === "GET" && apiPath.endsWith("/refunds")) {
        return { items: reconcileRefundList };
      }
      if (method === "GET" && apiPath.startsWith("/refunds/")) {
        return reconcileSingle;
      }
      return {};
    },
  });

  try {
    const custId = crypto.randomUUID();
    await state.db.collection("users").insertOne({ id: custId, email: "racebuyer@example.com", display_name: "Race Buyer", account_status: "ACTIVE" });
    const ts = new Date().toISOString();
    await state.db.collection("orders").insertOne({
      id: crypto.randomUUID(),
      order_number: "AN261205777001",
      user_id: custId,
      items: [{ slug: "organic-foxtail-millet", name: "Organic Foxtail Millet", qty: 1, price: 250, line_total: 250 }],
      grand_total: 250,
      payment_method: "razorpay",
      payment_status: "PAID",
      razorpay_payment_id: "pay_race_1",
      status: "PLACED",
      address: { full_name: "Race Buyer", mobile: "9876543210", address: "1 Lane", city: "Cuttack", state: "Odisha", pincode: "753001" },
      created_at: ts,
      updated_at: ts,
    });
    await state.db.collection("orders").insertOne({
      id: crypto.randomUUID(),
      order_number: "AN261205777002",
      user_id: custId,
      items: [{ slug: "organic-foxtail-millet", name: "Organic Foxtail Millet", qty: 1, price: 250, line_total: 250 }],
      grand_total: 250,
      payment_method: "cod",
      payment_status: "PAID",
      status: "DELIVERED",
      address: { full_name: "Race Buyer", mobile: "9876543210", address: "1 Lane", city: "Cuttack", state: "Odisha", pincode: "753001" },
      created_at: ts,
      updated_at: ts,
    });

    await seedStaff(state.db, { email: "mgr1@aaharnest.com", name: "Mgr One", roles: ["refund_manager"], password: "MgrOne!Strong#2026" });
    await seedStaff(state.db, { email: "mgr2@aaharnest.com", name: "Mgr Two", roles: ["refund_manager"], password: "MgrTwo!Strong#2026" });

    const loginFull = async (email, password) => {
      const c = new StudioClient(srv.baseUrl);
      await c.req("GET", "/api/csrf");
      await c.req("POST", "/api/studio/auth/login", { body: { email, password } });
      const s = await c.req("POST", "/api/studio/auth/mfa/setup", { body: {} });
      await c.req("POST", "/api/studio/auth/mfa/enable", { body: { code: computeTotp(s.data.secret) } });
      return { client: c, secret: s.data.secret };
    };
    const m1 = await loginFull("mgr1@aaharnest.com", "MgrOne!Strong#2026");
    const m2 = await loginFull("mgr2@aaharnest.com", "MgrTwo!Strong#2026");

    // 1. Auto-created refund missing `method` (simulated legacy/customer-cancel doc) still renders method cleanly
    const legacyRefId = crypto.randomUUID();
    await state.db.collection("refunds").insertOne({
      id: legacyRefId,
      refund_number: "REF-261205-CANC",
      order_number: "AN261205777001",
      user_id: custId,
      type: "CANCELLATION",
      reason: "CANCELLED",
      amount: 250,
      payment_method: "razorpay",
      razorpay_payment_id: "pay_race_1",
      source: "customer_cancel",
      status: "REQUESTED",
      history: [{ status: "REQUESTED", at: ts, by: "customer_cancel" }],
      created_at: ts,
      updated_at: ts,
    });
    const listCheck = await m1.client.req("GET", "/api/studio/refunds");
    assert.equal(listCheck.status, 200);
    assert.equal(listCheck.data.items.find((x) => x.id === legacyRefId).method, "RAZORPAY");

    // Verify & concurrent dual approve (two simultaneous approves -> one 200, one 409)
    await m1.client.req("POST", `/api/studio/refunds/${legacyRefId}/action`, { body: { action: "verify" } });
    const [appA, appB] = await Promise.all([
      m2.client.req("POST", `/api/studio/refunds/${legacyRefId}/action`, { body: { action: "approve", mfa_code: computeTotp(m2.secret, { stepOffset: -1 }) } }),
      m2.client.req("POST", `/api/studio/refunds/${legacyRefId}/action`, { body: { action: "approve", mfa_code: computeTotp(m2.secret, { stepOffset: 1 }) } }),
    ]);
    assert.deepEqual([appA.status, appB.status].sort(), [200, 409]);

    // 2. Concurrent initiate -> strictly ONE Razorpay refund POST, with X-Refund-Idempotency header; loser gets 409
    const [initA, initB] = await Promise.all([
      m1.client.req("POST", `/api/studio/refunds/${legacyRefId}/action`, { body: { action: "initiate", mfa_code: computeTotp(m1.secret, { stepOffset: -1 }) } }),
      m2.client.req("POST", `/api/studio/refunds/${legacyRefId}/action`, { body: { action: "initiate", mfa_code: computeTotp(m2.secret, { stepOffset: 0 }) } }),
    ]);
    assert.deepEqual([initA.status, initB.status].sort(), [200, 409]);
    assert.equal(rzpCalls.length, 1);
    assert.ok(rzpCalls[0].headers["X-Refund-Idempotency"]);

    // 3. Reconcile PROCESSING Razorpay refund -> COMPLETED + order REFUNDED
    reconcileSingle = { id: "rfnd_conc_1001", status: "processed" };
    const recOk = await m1.client.req("POST", `/api/studio/refunds/${legacyRefId}/action`, { body: { action: "reconcile" } });
    assert.equal(recOk.status, 200);
    assert.equal(recOk.data.refund.status, "COMPLETED");
    const ordAfter = await state.db.collection("orders").findOne({ order_number: "AN261205777001" });
    assert.equal(ordAfter.payment_status, "REFUNDED");

    // 4. Gateway timeout leaves INITIATING (RETRYABLE), retry reuses exact X-Refund-Idempotency & body, reconcile resolves ambiguous outcome
    const ambRef = (await m1.client.req("POST", "/api/studio/refunds", {
      body: { order_number: "AN261205777001", type: "REFUND", reason: "PAYMENT_ISSUE", amount: 50, description: "Extra charge adjustment" },
    }));
    // Wait: order grand_total was 250 and 250 already committed, so let's seed a fresh paid order for timeout + reconcile test!
    await state.db.collection("orders").insertOne({
      id: crypto.randomUUID(),
      order_number: "AN261205777003",
      user_id: custId,
      items: [{ slug: "organic-foxtail-millet", name: "Organic Foxtail Millet", qty: 1, price: 300, line_total: 300 }],
      grand_total: 300,
      payment_method: "razorpay",
      payment_status: "PAID",
      razorpay_payment_id: "pay_timeout_3",
      status: "DELIVERED",
      address: { full_name: "Race Buyer", mobile: "9876543210", address: "1 Lane", city: "Cuttack", state: "Odisha", pincode: "753001" },
      created_at: ts,
      updated_at: ts,
    });
    assert.equal(ambRef.status, 400);
    const refT = (await m1.client.req("POST", "/api/studio/refunds", {
      body: { order_number: "AN261205777003", type: "REFUND", reason: "DAMAGED", amount: 120, description: "Damaged pouch refund" },
    })).data.refund;
    await m1.client.req("POST", `/api/studio/refunds/${refT.id}/action`, { body: { action: "verify" } });
    await m2.client.req("POST", `/api/studio/refunds/${refT.id}/action`, { body: { action: "approve", mfa_code: computeTotp(m2.secret) } });

    rzpRefundBehavior = "timeout";
    const tOut = await m1.client.req("POST", `/api/studio/refunds/${refT.id}/action`, {
      body: { action: "initiate", mfa_code: computeTotp(m1.secret, { stepOffset: 1 }) },
    });
    assert.equal(tOut.status, 504);
    const stuckDoc = await state.db.collection("refunds").findOne({ id: refT.id });
    assert.equal(stuckDoc.status, "INITIATING");
    assert.equal(stuckDoc.initiation_state, "RETRYABLE");
    assert.ok(stuckDoc.history.some((h) => h.note.includes("uncertain")));

    // First retry fails on timeout, second attempt succeeds -> ensure identical key & body sent on retry!
    rzpRefundBehavior = "ok";
    await state.db.collection("staff").updateOne({ email: "mgr1@aaharnest.com" }, { $set: { mfa_used_codes: [] } });
    const retryRes = await m1.client.req("POST", `/api/studio/refunds/${refT.id}/action`, {
      body: { action: "initiate", mfa_code: computeTotp(m1.secret, { stepOffset: -1 }) },
    });
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.data.refund.status, "PROCESSING");
    const refundPostCalls = rzpCalls.filter((c) => c.method === "POST" && c.path.endsWith("/refund"));
    const call1 = refundPostCalls[1];
    const call2 = refundPostCalls[2];
    assert.ok(call1?.headers["X-Refund-Idempotency"]);
    assert.equal(call1.headers["X-Refund-Idempotency"], call2.headers["X-Refund-Idempotency"]);
    assert.deepEqual(call1.body, call2.body);

    // Reconcile an INITIATING refund directly via /payments/:id/refunds when no razorpay_refund_id was saved
    const refT2 = (await m1.client.req("POST", "/api/studio/refunds", {
      body: { order_number: "AN261205777003", type: "REFUND", reason: "DAMAGED", amount: 80, description: "Second partial refund" },
    })).data.refund;
    assert.equal((await m1.client.req("POST", `/api/studio/refunds/${refT2.id}/action`, { body: { action: "verify" } })).status, 200);
    await state.db.collection("staff").updateOne({ email: "mgr2@aaharnest.com" }, { $set: { mfa_used_codes: [] } });
    assert.equal((await m2.client.req("POST", `/api/studio/refunds/${refT2.id}/action`, { body: { action: "approve", mfa_code: computeTotp(m2.secret, { stepOffset: -1 }) } })).status, 200);
    rzpRefundBehavior = "timeout";
    await state.db.collection("staff").updateOne({ email: "mgr1@aaharnest.com" }, { $set: { mfa_used_codes: [] } });
    assert.equal((await m1.client.req("POST", `/api/studio/refunds/${refT2.id}/action`, { body: { action: "initiate", mfa_code: computeTotp(m1.secret) } })).status, 504);
    const stuckDoc2 = await state.db.collection("refunds").findOne({ id: refT2.id });
    reconcileRefundList = [
      { id: "rfnd_found_after_timeout", status: "processed", notes: { idempotency_key: stuckDoc2.refund_idempotency_key } },
    ];
    const recInit = await m1.client.req("POST", `/api/studio/refunds/${refT2.id}/action`, { body: { action: "reconcile" } });
    assert.equal(recInit.status, 200);
    assert.equal(recInit.data.refund.status, "COMPLETED");
    assert.equal(recInit.data.refund.provider_refund_id, "rfnd_found_after_timeout");

    // 5. Concurrent manual COD payout recording (record_payout) allows only one writer
    const manRef = (await m1.client.req("POST", "/api/studio/refunds", {
      body: { order_number: "AN261205777002", type: "REFUND", reason: "MISSING_ITEM", amount: 100, description: "Missing millet pack COD" },
    })).data.refund;
    assert.equal((await m1.client.req("POST", `/api/studio/refunds/${manRef.id}/action`, { body: { action: "verify" } })).status, 200);
    await state.db.collection("staff").updateOne({ email: "mgr2@aaharnest.com" }, { $set: { mfa_used_codes: [] } });
    assert.equal((await m2.client.req("POST", `/api/studio/refunds/${manRef.id}/action`, { body: { action: "approve", mfa_code: computeTotp(m2.secret, { stepOffset: 1 }) } })).status, 200);
    await state.db.collection("staff").updateOne({ email: "mgr1@aaharnest.com" }, { $set: { mfa_used_codes: [] } });
    assert.equal((await m1.client.req("POST", `/api/studio/refunds/${manRef.id}/action`, { body: { action: "initiate", mfa_code: computeTotp(m1.secret) } })).status, 200);

    await state.db.collection("staff").updateOne({ email: "mgr2@aaharnest.com" }, { $set: { mfa_used_codes: [] } });
    const [payA, payB] = await Promise.all([
      m2.client.req("POST", `/api/studio/refunds/${manRef.id}/action`, {
        body: { action: "record_payout", payout_reference: "UTR99887766A", mfa_code: computeTotp(m2.secret, { stepOffset: -1 }) },
      }),
      m2.client.req("POST", `/api/studio/refunds/${manRef.id}/action`, {
        body: { action: "record_payout", payout_reference: "UTR99887766B", mfa_code: computeTotp(m2.secret, { stepOffset: 1 }) },
      }),
    ]);
    assert.deepEqual([payA.status, payB.status].sort(), [200, 409]);

    // 6. Concurrent audit log writes produce strict linear chain without forks
    const { createStudioSecurity } = require("../security/studio-auth");
    const sec = createStudioSecurity({ db: state.db, config: { trustedProxyHops: 0 }, client: state.client });
    await Promise.all(
      Array.from({ length: 15 }, (_, i) => sec.audit(`conc.test.${i}`, { targetType: "test", targetId: `item-${i}` }))
    );
    const verify = await sec.verifyAuditChain();
    assert.equal(verify.intact, true);
    assert.deepEqual(verify.broken_at, []);
    assert.equal(verify.checked, verify.records);
    assert.ok(verify.checked >= 15);
  } finally {
    await srv.close();
  }
});

test("Stage 4 Studio Contracts, RBAC Escalation Guards, PII Masking & Secure File Uploads", async () => {
  const state = await createMockState();
  const tempStorage = fs.mkdtempSync(path.join(os.tmpdir(), "aaharnest-upload-test-"));
  const srv = await startStudioServer({
    dbState: state,
    envOverrides: { STORAGE_LOCAL_ROOT: tempStorage },
  });

  try {
    await seedStaff(state.db, { email: "super1@aaharnest.com", name: "Super One", roles: ["super_admin"], password: "SuperOne!Strong#2026" });
    await seedStaff(state.db, { email: "ops_only@aaharnest.com", name: "Order Ops", roles: ["order_manager"], password: "OrderOps!Strong#2026" });
    await seedStaff(state.db, { email: "support1@aaharnest.com", name: "Care Agent", roles: ["customer_support"], password: "CareAgent!Strong#2026" });
    await seedStaff(state.db, { email: "pm1@aaharnest.com", name: "Product Ops", roles: ["product_manager"], password: "ProdOps!Strong#2026" });

    const loginFull = async (email, password) => {
      const c = new StudioClient(srv.baseUrl);
      await c.req("GET", "/api/csrf");
      await c.req("POST", "/api/studio/auth/login", { body: { email, password } });
      const s = await c.req("POST", "/api/studio/auth/mfa/setup", { body: {} });
      await c.req("POST", "/api/studio/auth/mfa/enable", { body: { code: computeTotp(s.data.secret) } });
      c.mfaSecret = s.data.secret;
      return c;
    };

    const sa = await loginFull("super1@aaharnest.com", "SuperOne!Strong#2026");
    const om = await loginFull("ops_only@aaharnest.com", "OrderOps!Strong#2026");
    const sup = await loginFull("support1@aaharnest.com", "CareAgent!Strong#2026");
    const pm = await loginFull("pm1@aaharnest.com", "ProdOps!Strong#2026");

    // 1. Admin Studio response contract alignment (/roles, /staff, /settings/security, /audit/verify, /chats, /coins/*, /inventory, /categories, /tickets, /grievances)
    const rolesRes = await sa.req("GET", "/api/studio/roles");
    assert.equal(rolesRes.status, 200);
    assert.ok(rolesRes.data.roles.every((r) => typeof r.key === "string" && Array.isArray(r.permissions)));

    const staffRes = await sa.req("GET", "/api/studio/staff");
    assert.equal(staffRes.status, 200);
    assert.ok(staffRes.data.staff.every((s) => typeof s.active_sessions === "number" && typeof s.locked === "boolean"));

    const secRes = await sa.req("GET", "/api/studio/settings/security");
    assert.equal(secRes.status, 200);
    assert.equal(typeof secRes.data.session_idle_minutes, "number");
    assert.equal(typeof secRes.data.session_absolute_hours, "number");
    assert.equal(typeof secRes.data.max_failed_logins, "number");
    assert.equal(typeof secRes.data.lockout_minutes, "number");
    assert.equal(typeof secRes.data.razorpay_configured, "boolean");
    assert.ok(Array.isArray(secRes.data.cors_origins));

    const auditVer = await sa.req("GET", "/api/studio/audit/verify");
    assert.equal(auditVer.status, 200);
    assert.equal(typeof auditVer.data.records, "number");
    assert.ok(Array.isArray(auditVer.data.broken_at));

    const chatsRes = await sa.req("GET", "/api/studio/chats");
    assert.equal(chatsRes.status, 200);
    assert.ok(Array.isArray(chatsRes.data.guardrails));
    assert.equal(typeof chatsRes.data.stats.tickets_from_ai, "number");
    assert.equal(typeof chatsRes.data.stats.escalated, "number");
    assert.equal(chatsRes.data.escalation_enabled, true);

    // 2. Super-admin self-role edit & last super-admin lockout protection
    const saDoc = staffRes.data.staff.find((s) => s.email === "super1@aaharnest.com");
    const selfRole = await sa.req("PATCH", `/api/studio/staff/${saDoc.id}`, { body: { roles: ["order_manager"] } });
    assert.equal(selfRole.status, 400);

    // Disable last super_admin blocked even via another staff or directly; test another super_admin created -> cannot disable last
    const sa2 = await sa.req("POST", "/api/studio/staff", { body: { name: "Super Two", email: "super2@aaharnest.com", roles: ["super_admin"] } });
    assert.equal(sa2.status, 200);
    // Remove super_admin role from super2 succeeds because super1 still exists
    const strip2 = await sa.req("PATCH", `/api/studio/staff/${sa2.data.staff.id}`, { body: { roles: ["order_manager"] } });
    assert.equal(strip2.status, 200);
    // Attempt to disable super1 from another route or check super1 count check: promote super2 back, log in super2, try stripping & disabling
    await sa.req("PATCH", `/api/studio/staff/${sa2.data.staff.id}`, { body: { roles: ["super_admin"] } });
    await sa.req("PATCH", `/api/studio/staff/${sa2.data.staff.id}`, { body: { roles: ["order_manager"] } });
    const disSelf = await sa.req("PATCH", `/api/studio/staff/${saDoc.id}`, { body: { status: "DISABLED" } });
    assert.equal(disSelf.status, 400);

    // 3. Coins contract & mobile reset
    const custId = crypto.randomUUID();
    await state.db.collection("users").insertOne({
      id: custId,
      email: "coinuser@example.com",
      display_name: "Coin Buyer",
      mobile: "9876543210",
      mobile_verified: true,
      account_status: "ACTIVE",
    });
    await state.db.collection("mobile_claims").insertOne({ mobile: "9876543210", user_id: custId, at: new Date().toISOString() });
    await state.db.collection("staff").updateOne({ email: "super1@aaharnest.com" }, { $set: { mfa_used_codes: [] } });
    const adjNoMfa = await sa.req("POST", "/api/studio/coins/adjust", { body: { email: "coinuser@example.com", coins: 40, reason: "Welcome bonus adjustment" } });
    assert.equal(adjNoMfa.status, 403);
    const adjOk = await sa.req("POST", "/api/studio/coins/adjust", { body: { email: "coinuser@example.com", coins: 40, reason: "Welcome bonus adjustment", mfa_code: computeTotp(sa.mfaSecret) } });
    assert.equal(adjOk.status, 200);
    const coinCust = await sa.req("GET", "/api/studio/coins/customer?email=coinuser@example.com");
    assert.equal(coinCust.status, 200);
    assert.equal(coinCust.data.customer.email, "coinuser@example.com");
    assert.equal(coinCust.data.balance, 40);
    assert.equal(coinCust.data.ledger_sum, 40);
    const coinRec = await sa.req("GET", "/api/studio/coins/reconcile");
    assert.equal(coinRec.status, 200);
    assert.ok(Array.isArray(coinRec.data.mismatches));
    assert.ok(Array.isArray(coinRec.data.failures));
    assert.equal(coinRec.data.mismatches.length, 0);
    await state.db.collection("staff").updateOne({ email: "super1@aaharnest.com" }, { $set: { mfa_used_codes: [] } });
    const mobReset = await sa.req("POST", "/api/studio/customers/mobile-reset", { body: { email: "coinuser@example.com", reason: "Customer changed SIM card number", mfa_code: computeTotp(sa.mfaSecret, { stepOffset: 1 }) } });
    assert.equal(mobReset.status, 200);
    assert.equal((await state.db.collection("users").findOne({ id: custId })).mobile_verified, false);

    // 4. PII masking by `customers.view` permission & orders CSV export permission
    await state.db.collection("orders").insertOne({
      id: crypto.randomUUID(),
      order_number: "AN261205888111",
      user_id: custId,
      items: [{ slug: "organic-foxtail-millet", name: "Millet", qty: 1, price: 150, line_total: 150 }],
      grand_total: 150,
      payment_method: "cod",
      payment_status: "PENDING",
      status: "PLACED",
      address: { full_name: "Coin Buyer", mobile: "9876543210", address: "Secret Street 42", city: "Puri", state: "Odisha", pincode: "752001" },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    const supOrders = await sup.req("GET", "/api/studio/orders");
    assert.equal(supOrders.status, 200);
    assert.equal(supOrders.data.items[0].pii_masked, true);
    assert.match(supOrders.data.items[0].customer_email, /•••/);
    assert.equal(supOrders.data.items[0].address.address, undefined);
    assert.equal((await sup.req("GET", "/api/studio/orders/export.csv")).status, 403);

    const omOrders = await om.req("GET", "/api/studio/orders");
    assert.equal(omOrders.status, 200);
    assert.equal(omOrders.data.items[0].pii_masked, false);
    assert.equal(omOrders.data.items[0].customer_email, "coinuser@example.com");
    assert.equal((await om.req("GET", "/api/studio/orders/export.csv")).status, 200);

    // 5. Inventory SKU + counts, Category fields, Ticket assignees/replies, Grievance search + overdue flags
    const invRes = await pm.req("GET", "/api/admin/inventory");
    assert.equal(invRes.status, 200);
    assert.equal(typeof invRes.data.counts.all, "number");
    const invSku = await pm.req("PATCH", "/api/admin/inventory/organic-foxtail-millet", { body: { stock: 19, sku: "MIL-FOX-500" } });
    assert.equal(invSku.status, 200);
    assert.equal(invSku.data.product.sku, "MIL-FOX-500");

    // 6. Secure file upload (valid PNG + filename traversal ignored, fake PNG / SVG rejected, >5MB rejected, path traversal blocked)
    const validPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64, 0x01),
    ]);
    const boundary = "----AaharNestTestBoundary123";
    const buildMultipart = ({ field = "file", filename, mime, data }) =>
      Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`),
        data,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);

    const sendRawMultipart = async (clientObj, urlPath, bodyBuf) => {
      const cookieStr = Array.from(clientObj.cookies.entries()).map(([k, v]) => `${k}=${v}`).join("; ");
      const r = await fetch(`${srv.baseUrl}${urlPath}`, {
        method: "POST",
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          Cookie: cookieStr,
          "X-CSRF-Token": clientObj.cookies.get("an_csrf") || "",
          "X-Studio-CSRF": clientObj.studioCsrf,
        },
        body: bodyBuf,
      });
      return { status: r.status, data: await r.json() };
    };

    const upOk = await sendRawMultipart(pm, "/api/admin/upload-image", buildMultipart({ filename: "../../../evil.png", mime: "image/png", data: validPng }));
    assert.equal(upOk.status, 200);
    assert.match(upOk.data.url, /^\/api\/files\/uploads\/[0-9a-f-]+\.png$/);
    assert.ok(!upOk.data.url.includes("evil"));

    const served = await fetch(`${srv.baseUrl}${upOk.data.url}`);
    assert.equal(served.status, 200);
    await served.body?.cancel();

    // Spoofed HTML bytes claiming image/png -> 400
    const spoofed = await sendRawMultipart(pm, "/api/admin/upload-image", buildMultipart({ filename: "x.png", mime: "image/png", data: Buffer.from("<html><script>alert(1)</script></html>") }));
    assert.equal(spoofed.status, 400);

    // SVG -> 400
    const svgUp = await sendRawMultipart(pm, "/api/admin/upload-image", buildMultipart({ filename: "x.svg", mime: "image/svg+xml", data: Buffer.from("<svg></svg>") }));
    assert.equal(svgUp.status, 400);

    // Oversized (> 5 MB) -> 413
    const hugePng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(5 * 1024 * 1024 + 32, 0)]);
    const hugeRes = await sendRawMultipart(pm, "/api/admin/upload-image", buildMultipart({ filename: "huge.png", mime: "image/png", data: hugePng }));
    assert.equal(hugeRes.status, 413);

    // Path traversal GET -> 404
    const trav1 = await fetch(`${srv.baseUrl}/api/files/..%2f..%2fpackage.json`);
    assert.equal(trav1.status, 404);
    await trav1.body?.cancel();
    const trav2 = await fetch(`${srv.baseUrl}/api/files/private/secret.txt`);
    assert.equal(trav2.status, 404);
    await trav2.body?.cancel();
  } finally {
    await srv.close();
    fs.rmSync(tempStorage, { recursive: true, force: true });
  }
});

test("Operational Security: Initial Super Admin CLI provisioning, password rotation, MFA unlock & audit integrity", async () => {
  const state = await createMockState();
  const {
    provisionSuperAdmin,
    unlockStaffAccount,
    resetStaffMfa,
  } = require("../scripts/provision-super-admin");

  await assert.rejects(
    () =>
      provisionSuperAdmin({
        db: state.db,
        client: state.client,
        config: { trustedProxyHops: 0 },
        email: "boss@aaharnest.com",
        name: "Founder",
        password: "weak",
      }),
    /strength policy/
  );

  const prov = await provisionSuperAdmin({
    db: state.db,
    client: state.client,
    config: { trustedProxyHops: 0 },
    email: "boss@aaharnest.com",
    name: "Asish Founder",
  });
  assert.equal(prov.staff.email, "boss@aaharnest.com");
  assert.deepEqual(prov.staff.roles, ["super_admin"]);
  assert.ok(prov.temporaryPassword);
  const stored = await state.db.collection("staff").findOne({ email: "boss@aaharnest.com" });
  assert.equal(stored.must_change_password, true);
  assert.equal(stored.mfa_enabled, false);

  await assert.rejects(
    () =>
      provisionSuperAdmin({
        db: state.db,
        client: state.client,
        config: { trustedProxyHops: 0 },
        email: "boss@aaharnest.com",
        name: "Duplicate",
      }),
    /already exists/
  );

  const srv = await startStudioServer({ dbState: state });
  try {
    const cli = new StudioClient(srv.baseUrl);
    await cli.req("GET", "/api/csrf");
    const l1 = await cli.req("POST", "/api/studio/auth/login", {
      body: { email: "boss@aaharnest.com", password: prov.temporaryPassword },
    });
    assert.equal(l1.status, 200);
    assert.equal(l1.data.stage, "password_change");
    const c1 = await cli.req("POST", "/api/studio/auth/password/change", {
      body: { current_password: prov.temporaryPassword, new_password: "Founder!Strong#2026Z" },
    });
    assert.equal(c1.status, 200);
    assert.equal(c1.data.stage, "mfa_setup");
    const mfaSetup = await cli.req("POST", "/api/studio/auth/mfa/setup", { body: {} });
    const mfaEnable = await cli.req("POST", "/api/studio/auth/mfa/enable", {
      body: { code: computeTotp(mfaSetup.data.secret) },
    });
    assert.equal(mfaEnable.status, 200);
    assert.equal(mfaEnable.data.stage, "full");

    await state.db.collection("staff").updateOne(
      { email: "boss@aaharnest.com" },
      { $set: { failed_logins: 5, locked_until: new Date(Date.now() + 60000).toISOString() } }
    );
    await unlockStaffAccount({ db: state.db, client: state.client, config: { trustedProxyHops: 0 }, email: "boss@aaharnest.com" });
    const unlocked = await state.db.collection("staff").findOne({ email: "boss@aaharnest.com" });
    assert.equal(unlocked.failed_logins, 0);
    assert.equal(unlocked.locked_until, null);

    await resetStaffMfa({ db: state.db, client: state.client, config: { trustedProxyHops: 0 }, email: "boss@aaharnest.com" });
    const afterReset = await state.db.collection("staff").findOne({ email: "boss@aaharnest.com" });
    assert.equal(afterReset.mfa_enabled, false);

    const { createStudioSecurity } = require("../security/studio-auth");
    const sec = createStudioSecurity({ db: state.db, config: { trustedProxyHops: 0 }, client: state.client });
    const verify = await sec.verifyAuditChain();
    assert.equal(verify.intact, true);
    assert.deepEqual(verify.broken_at, []);
  } finally {
    await srv.close();
  }
});

test("P1 Admin Studio Restoration: forgot/reset password, QR TOTP, combos preview, deals reorder & image pipeline", async () => {
  const sharp = require("sharp");
  const state = await createMockState();
  const tempStorage = fs.mkdtempSync(path.join(os.tmpdir(), "aaharnest-p1-studio-"));
  const sentEmails = [];
  const emailTransport = async (msg) => {
    sentEmails.push(msg);
    return `mock-${sentEmails.length}`;
  };
  const srv = await startStudioServer({
    dbState: state,
    envOverrides: { STORAGE_LOCAL_ROOT: tempStorage },
    emailTransport,
  });

  try {
    await seedStaff(state.db, { email: "merchandiser@aaharnest.com", name: "Merch Lead", roles: ["product_manager"], password: "Merch!Strong#2026A" });
    await seedStaff(state.db, { email: "supportp1@aaharnest.com", name: "Support P1", roles: ["customer_support"], password: "Support!Strong#2026B" });

    // 1. Scannable QR SVG during TOTP enrollment
    const merch = new StudioClient(srv.baseUrl);
    await merch.req("GET", "/api/csrf");
    await merch.req("POST", "/api/studio/auth/login", { body: { email: "merchandiser@aaharnest.com", password: "Merch!Strong#2026A" } });
    const setupRes = await merch.req("POST", "/api/studio/auth/mfa/setup", { body: {} });
    assert.equal(setupRes.status, 200);
    assert.match(setupRes.data.qr_data_url, /^data:image\/svg\+xml;base64,/);
    const decodedSvg = Buffer.from(setupRes.data.qr_data_url.split(",")[1], "base64").toString("utf8");
    assert.match(decodedSvg, /<svg[^>]*>/);
    assert.doesNotMatch(decodedSvg, /TOTP SETUP/);
    assert.match(decodedSvg, /<path /);

    const merchSecret = setupRes.data.secret;
    const enableRes = await merch.req("POST", "/api/studio/auth/mfa/enable", { body: { code: computeTotp(merchSecret) } });
    assert.equal(enableRes.status, 200);
    assert.equal(enableRes.data.stage, "full");

    const sup = new StudioClient(srv.baseUrl);
    await sup.req("GET", "/api/csrf");
    await sup.req("POST", "/api/studio/auth/login", { body: { email: "supportp1@aaharnest.com", password: "Support!Strong#2026B" } });
    const supSetup = await sup.req("POST", "/api/studio/auth/mfa/setup", { body: {} });
    await sup.req("POST", "/api/studio/auth/mfa/enable", { body: { code: computeTotp(supSetup.data.secret) } });

    // 2. Staff password recovery & secure reset with TOTP verification + session invalidation
    const anon = new StudioClient(srv.baseUrl);
    await anon.req("GET", "/api/csrf");
    const forgotUnknown = await anon.req("POST", "/api/studio/auth/password/forgot", { body: { email: "nobody@aaharnest.com" } });
    assert.equal(forgotUnknown.status, 200);

    const forgotOk = await anon.req("POST", "/api/studio/auth/password/forgot", { body: { email: "merchandiser@aaharnest.com" } });
    assert.equal(forgotOk.status, 200);
    const resetMail = sentEmails.find((m) => m.to === "merchandiser@aaharnest.com");
    assert.ok(resetMail && resetMail.html.includes("/reset-password?token="));
    const tokenMatch = resetMail.html.match(/token=([^"&<]+)/);
    assert.ok(tokenMatch && tokenMatch[1].length >= 20);
    const resetToken = decodeURIComponent(tokenMatch[1]);

    // Missing / wrong TOTP fails closed
    const resetBadTotp = await anon.req("POST", "/api/studio/auth/password/reset", {
      body: { token: resetToken, new_password: "Merch!Rotated#2026Z", code: "000000" },
    });
    assert.equal(resetBadTotp.status, 400);

    // Valid TOTP (offset +1 to avoid replay rejection) completes reset and invalidates old session
    const resetGood = await anon.req("POST", "/api/studio/auth/password/reset", {
      body: { token: resetToken, new_password: "Merch!Rotated#2026Z", code: computeTotp(merchSecret, { stepOffset: 1 }) },
    });
    assert.equal(resetGood.status, 200);

    // Token cannot be reused
    const replayToken = await anon.req("POST", "/api/studio/auth/password/reset", {
      body: { token: resetToken, new_password: "Merch!Another#2026Y", code: computeTotp(merchSecret, { stepOffset: -1 }) },
    });
    assert.equal(replayToken.status, 400);

    // Prior merch session invalidated -> 401
    assert.equal((await merch.req("GET", "/api/studio/auth/me")).status, 401);

    // Sign in with new password
    await merch.req("GET", "/api/csrf");
    assert.equal((await merch.req("POST", "/api/studio/auth/login", { body: { email: "merchandiser@aaharnest.com", password: "Merch!Strong#2026A" } })).status, 401);
    const loginNew = await merch.req("POST", "/api/studio/auth/login", { body: { email: "merchandiser@aaharnest.com", password: "Merch!Rotated#2026Z" } });
    assert.equal(loginNew.status, 200);
    await state.db.collection("staff").updateOne({ email: "merchandiser@aaharnest.com" }, { $set: { mfa_used_codes: [] } });
    assert.equal((await merch.req("POST", "/api/studio/auth/mfa/verify", { body: { code: computeTotp(merchSecret) } })).status, 200);

    // 3. Combo preview + RBAC check
    assert.equal((await sup.req("POST", "/api/admin/combos/preview", { body: { items: [{ slug: "organic-foxtail-millet", qty: 2 }], discount_pct: 10 } })).status, 403);
    const previewRes = await merch.req("POST", "/api/admin/combos/preview", {
      body: {
        items: [
          { slug: "organic-foxtail-millet", qty: 2 },
          { slug: "organic-moong-dal", qty: 1 },
        ],
        discount_pct: 15,
      },
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.data.members.length, 2);
    assert.ok(previewRes.data.combo_price < previewRes.data.items_total);
    assert.equal(previewRes.data.savings, previewRes.data.items_total - previewRes.data.combo_price);

    // 4. Deals add, schedule/badge/stock update, and reorder
    const addDeal = await merch.req("POST", "/api/admin/deals", {
      body: {
        slug: "organic-foxtail-millet",
        deal_discount: 35,
        deal_badge: "Harvest Flash",
        deal_stock: 12,
        deal_start_at: "2026-01-01T09:00",
        deal_end_at: "2028-12-31T23:59",
      },
    });
    assert.equal(addDeal.status, 200);
    assert.equal(addDeal.data.deal.deal_badge, "Harvest Flash");
    assert.equal(addDeal.data.deal.deal_stock, 12);

    const editDeal = await merch.req("PUT", "/api/admin/deals/organic-foxtail-millet", {
      body: { deal_badge: "Updated Badge", deal_stock: 5, clear_dates: true },
    });
    assert.equal(editDeal.status, 200);
    assert.equal(editDeal.data.deal.deal_badge, "Updated Badge");
    assert.equal(editDeal.data.deal.deal_stock, 5);
    assert.equal(editDeal.data.deal.deal_start_at, null);

    const reorderRes = await merch.req("PUT", "/api/admin/deals/reorder", {
      body: { slugs: ["organic-foxtail-millet", "cold-pressed-sesame-oil"] },
    });
    assert.equal(reorderRes.status, 200);
    const reorderedFox = await state.db.collection("products").findOne({ slug: "organic-foxtail-millet" });
    assert.equal(reorderedFox.deal_order, 1);

    // 5. Image pipeline: watermark config, upload -> duplicate detection -> private files -> regenerate -> restore-original -> approve -> replace -> reject -> batch regen
    const wmUpd = await merch.req("PUT", "/api/studio/images/settings/watermark", {
      body: { position: "top-left", scale: 1.2, opacity: 0.75 },
    });
    assert.equal(wmUpd.status, 200);
    assert.equal(wmUpd.data.position, "top-left");
    assert.equal(wmUpd.data.version, 2);

    const wmBad = await merch.req("PUT", "/api/studio/images/settings/watermark", { body: { position: "center", scale: 1.0, opacity: 0.7 } });
    assert.equal(wmBad.status, 400);

    const realWebp1 = await sharp({ create: { width: 360, height: 360, channels: 3, background: { r: 30, g: 110, b: 60 } } }).webp().toBuffer();
    const realWebp2 = await sharp({ create: { width: 360, height: 360, channels: 3, background: { r: 210, g: 140, b: 40 } } }).webp().toBuffer();
    const boundary = "----P1Boundary";
    const sendMultipart = async (clientObj, urlPath, fieldsObj, filesArr) => {
      const chunks = [];
      for (const [k, v] of Object.entries(fieldsObj || {})) {
        chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
      }
      for (const f of filesArr) {
        chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${f.filename}"\r\nContent-Type: ${f.mime}\r\n\r\n`));
        chunks.push(f.data);
        chunks.push(Buffer.from("\r\n"));
      }
      chunks.push(Buffer.from(`--${boundary}--\r\n`));
      const cookieStr = Array.from(clientObj.cookies.entries()).map(([k, v]) => `${k}=${v}`).join("; ");
      const r = await fetch(`${srv.baseUrl}${urlPath}`, {
        method: "POST",
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          Cookie: cookieStr,
          "X-CSRF-Token": clientObj.cookies.get("an_csrf") || "",
          "X-Studio-CSRF": clientObj.studioCsrf,
        },
        body: Buffer.concat(chunks),
      });
      return { status: r.status, data: await r.json() };
    };

    const foxBefore = await state.db.collection("products").findOne({ slug: "organic-foxtail-millet" });
    const up1 = await sendMultipart(merch, "/api/studio/images/upload", { product_slug: "organic-foxtail-millet", as_primary: "true" }, [
      { field: "files", filename: "foxtail.webp", mime: "image/webp", data: realWebp1 },
    ]);
    assert.equal(up1.status, 200);
    assert.equal(up1.data.results[0].status, "queued");
    const recId = up1.data.results[0].id;

    // Live storefront image does NOT change until approved!
    const foxStill = await state.db.collection("products").findOne({ slug: "organic-foxtail-millet" });
    assert.equal(foxStill.image, foxBefore.image);

    // Duplicate upload blocked unless allow_duplicate=true
    const dupRes = await sendMultipart(merch, "/api/studio/images/upload", { product_slug: "organic-foxtail-millet" }, [
      { field: "files", filename: "dup.webp", mime: "image/webp", data: realWebp1 },
    ]);
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.data.results[0].status, "duplicate");

    // Private original & enhanced accessible only to products.manage staff, blocked via public /api/files
    const origPriv = await fetch(`${srv.baseUrl}/api/studio/images/${recId}/file/original`, {
      headers: { Cookie: Array.from(merch.cookies.entries()).map(([k, v]) => `${k}=${v}`).join("; ") },
    });
    assert.equal(origPriv.status, 200);
    await origPriv.body?.cancel();
    assert.equal((await sup.req("GET", `/api/studio/images/${recId}/file/original`)).status, 403);
    const pubPriv = await fetch(`${srv.baseUrl}/api/files/aaharnest/private/originals/${recId}.webp`);
    assert.equal(pubPriv.status, 404);
    await pubPriv.body?.cancel();

    // Per-image watermark override, regenerate enhancement, restore original
    assert.equal((await merch.req("POST", `/api/studio/images/${recId}/watermark`, { body: { position: "bottom-left", scale: 0.9 } })).status, 200);
    assert.equal((await merch.req("POST", `/api/studio/images/${recId}/regenerate`, { body: {} })).status, 200);
    assert.equal((await merch.req("POST", `/api/studio/images/${recId}/restore-original`, { body: {} })).status, 200);

    const detAfter = await merch.req("GET", `/api/studio/images/${recId}`);
    assert.equal(detAfter.status, 200);
    assert.equal(detAfter.data.current_version, 4);
    assert.equal(detAfter.data.original_path, undefined);

    // Approve v4 -> updates product image & image_set
    const appRes = await merch.req("POST", `/api/studio/images/${recId}/approve`, { body: { version: 4 } });
    assert.equal(appRes.status, 200);
    const foxPublished = await state.db.collection("products").findOne({ slug: "organic-foxtail-millet" });
    assert.match(foxPublished.image, new RegExp(`/api/files/aaharnest/img/${recId}/v4/800\\.webp`));

    // Replace photo -> enters review while v4 stays live; rejecting published image falls back cleanly
    const repRes = await sendMultipart(merch, `/api/studio/images/${recId}/replace`, {}, [
      { field: "file", filename: "new.webp", mime: "image/webp", data: realWebp2 },
    ]);
    assert.equal(repRes.status, 200);
    assert.ok(repRes.data.id && repRes.data.id !== recId);
    const rejRes = await merch.req("POST", `/api/studio/images/${recId}/reject`, { body: { reason: "Superseded QA test" } });
    assert.equal(rejRes.status, 200);
    const foxFallback = await state.db.collection("products").findOne({ slug: "organic-foxtail-millet" });
    assert.equal(foxFallback.image, foxBefore.image);

    // Approve replacement so we have 1 published record, then batch regenerate-watermarks
    assert.equal((await merch.req("POST", `/api/studio/images/${repRes.data.id}/approve`, { body: {} })).status, 200);
    const batchRes = await merch.req("POST", "/api/studio/images/regenerate-watermarks", { body: {} });
    assert.equal(batchRes.status, 200);
    assert.equal(batchRes.data.queued, 1);

    // Audit chain intact across every P1 mutation
    const { createStudioSecurity } = require("../security/studio-auth");
    const sec = createStudioSecurity({ db: state.db, config: { trustedProxyHops: 0 }, client: state.client });
    const verify = await sec.verifyAuditChain();
    assert.equal(verify.intact, true);
    assert.deepEqual(verify.broken_at, []);
  } finally {
    await srv.close();
    fs.rmSync(tempStorage, { recursive: true, force: true });
  }
});
