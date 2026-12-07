const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const http = require("http");
const { createApp } = require("../app");
const { loadConfig } = require("../config/env");
const { seedDatabase } = require("../migrations/seed");
const { hashPassword } = require("../security/password");
const { createRateLimiterStore } = require("../security/rate-limit");
const { createStudioSecurity } = require("../security/studio-auth");
const { createMockState } = require("./helpers/mock-db");

async function startServer({
  dbState,
  envOverrides = {},
  emailTransport = null,
} = {}) {
  const config = loadConfig({
    APP_ENV: "test",
    TRUSTED_PROXY_HOPS: "0",
    STUDIO_SECRET_KEY: "test-studio-secret-key-for-phase1-p0",
    ...envOverrides,
  });
  const rateLimiter = createRateLimiterStore();
  const app = createApp({
    config,
    getDbState: () => dbState,
    emailTransport,
    rateLimiter,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    config,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

class Client {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
    this.studioCsrf = "";
  }

  async req(method, reqPath, { body, headers = {} } = {}) {
    const cookieStr = Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
    const res = await fetch(`${this.baseUrl}${reqPath}`, {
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
    if (data && typeof data === "object" && data.csrf) {
      this.studioCsrf = data.csrf;
    }
    return { status: res.status, data, headers: res.headers };
  }
}

test("C1: Support chat enforces ownership, scoped guest capabilities, revocation, expiry & no-store headers", async () => {
  const state = await createMockState();
  await seedDatabase(state.db);
  const sentEmails = [];
  const srv = await startServer({
    dbState: state,
    emailTransport: async (payload) => {
      sentEmails.push(payload);
      return { id: "em-1" };
    },
  });

  try {
    // Seed Customer A & Customer B + Customer A order
    await state.db.collection("users").insertOne({
      id: "cust-a",
      email: "customera@example.com",
      display_name: "Customer A",
      role: "customer",
      email_verified: true,
      account_status: "ACTIVE",
      password_hash: await hashPassword("CustPassA#2026!"),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await state.db.collection("users").insertOne({
      id: "cust-b",
      email: "customerb@example.com",
      display_name: "Customer B",
      role: "customer",
      email_verified: true,
      account_status: "ACTIVE",
      password_hash: await hashPassword("CustPassB#2026!"),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await state.db.collection("orders").insertOne({
      order_number: "AN-PRIV-1001",
      user_id: "cust-a",
      status: "SHIPPED",
      grand_total: 499,
      created_at: new Date().toISOString(),
    });
    await state.db.collection("support_tickets").insertOne({
      id: "tkt-victim-1",
      ticket_number: "TKT-261201-ABCD",
      chat_id: "00000000-0000-4000-8000-000000009999",
      email: "customera@example.com",
      status: "OPEN",
      created_at: new Date().toISOString(),
    });

    const custA = new Client(srv.baseUrl);
    const custB = new Client(srv.baseUrl);
    const anon = new Client(srv.baseUrl);
    const guest1 = new Client(srv.baseUrl);
    const guest2 = new Client(srv.baseUrl);

    for (const cl of [custA, custB, anon, guest1, guest2]) {
      await cl.req("GET", "/api/csrf");
    }

    await custA.req("POST", "/api/auth/login", { body: { email: "customera@example.com", password: "CustPassA#2026!" } });
    await custB.req("POST", "/api/auth/login", { body: { email: "customerb@example.com", password: "CustPassB#2026!" } });

    // Customer A starts chat -> receives HttpOnly capability cookie, not JSON secret; owns greeting with order
    const startA = await custA.req("POST", "/api/support/chat/start", {
      body: { name: "Customer A", email: "customera@example.com", phone: "9876543210", lang: "en" },
    });
    assert.equal(startA.status, 200);
    assert.equal(startA.headers.get("cache-control"), "no-store");
    assert.equal(startA.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.ok(startA.data.chat_id);
    assert.equal(startA.data.capability_token, undefined);
    assert.match(startA.data.messages[0].text, /AN-PRIV-1001/);
    const chatIdA = startA.data.chat_id;
    const rawCookieA = custA.cookies.get("an_chat");
    assert.ok(rawCookieA);

    // Stored DB record must hold only hash, never raw secret
    const storedA = await state.db.collection("chat_sessions").findOne({ id: chatIdA });
    assert.ok(storedA.capability_hash);
    assert.ok(!storedA.capability_hash.includes(rawCookieA.split(".")[1]));

    // Customer A can read & message own chat; raw PII (email/phone) omitted from chat GET response
    const getA = await custA.req("GET", `/api/support/chat/${chatIdA}`);
    assert.equal(getA.status, 200);
    assert.equal(getA.data.customer.email, undefined);
    assert.equal(getA.data.customer.phone, undefined);

    // 1. Customer B cannot read Customer A's chat (even if attempting to replay A's cookie/header)
    const bReadA = await custB.req("GET", `/api/support/chat/${chatIdA}`);
    assert.equal(bReadA.status, 403);
    const bReadAWithToken = await custB.req("GET", `/api/support/chat/${chatIdA}`, {
      headers: { "X-Chat-Token": rawCookieA },
    });
    assert.equal(bReadAWithToken.status, 403);

    // 2. Customer B cannot post to Customer A's chat, nor trigger tickets/emails
    const ticketsBefore = await state.db.collection("support_tickets").countDocuments({});
    const emailsBefore = sentEmails.length;
    const bPostA = await custB.req("POST", `/api/support/chat/${chatIdA}/message`, {
      body: { text: "My money was deducted twice" },
    });
    assert.equal(bPostA.status, 403);
    assert.equal(await state.db.collection("support_tickets").countDocuments({}), ticketsBefore);
    assert.equal(sentEmails.length, emailsBefore);

    // 3. Anonymous caller without valid capability cannot read Customer A's chat or guest chat
    const anonReadA = await anon.req("GET", `/api/support/chat/${chatIdA}`);
    assert.equal(anonReadA.status, 401);

    // Guest 1 starts a guest chat
    const startG1 = await guest1.req("POST", "/api/support/chat/start", {
      body: { name: "Guest One", email: "customera@example.com", phone: "9876500001", lang: "en" },
    });
    assert.equal(startG1.status, 200);
    const chatIdG1 = startG1.data.chat_id;
    assert.doesNotMatch(startG1.data.messages[0].text, /AN-PRIV-1001/);

    // Guest 1 CANNOT look up Customer A's pre-existing ticket by typing Customer A's email
    const crossTkt = await guest1.req("GET", `/api/support/tickets/TKT-261201-ABCD?chat_id=${chatIdG1}`);
    assert.equal(crossTkt.status, 404);

    // Guest 2 starts another guest chat
    const startG2 = await guest2.req("POST", "/api/support/chat/start", {
      body: { name: "Guest Two", email: "g2@example.com", phone: "9876500002", lang: "en" },
    });
    assert.equal(startG2.status, 200);
    const chatIdG2 = startG2.data.chat_id;

    // 4. Anonymous access without capability denied; no ticket/email triggered
    assert.equal((await anon.req("GET", `/api/support/chat/${chatIdG1}`)).status, 401);
    const anonMsg = await anon.req("POST", `/api/support/chat/${chatIdG1}/message`, {
      body: { text: "My money was deducted twice" },
    });
    assert.equal(anonMsg.status, 401);
    assert.equal(await state.db.collection("support_tickets").countDocuments({}), ticketsBefore);
    assert.equal(sentEmails.length, emailsBefore);

    // 5. Guest 1 accesses own chat & /current, cannot access Guest 2's chat
    assert.equal((await guest1.req("GET", `/api/support/chat/${chatIdG1}`)).status, 200);
    const g1Cur = await guest1.req("GET", "/api/support/chat/current");
    assert.equal(g1Cur.status, 200);
    assert.equal(g1Cur.data.active, true);
    assert.equal(g1Cur.data.chat_id, chatIdG1);

    assert.equal((await guest1.req("GET", `/api/support/chat/${chatIdG2}`)).status, 403);
    assert.equal(
      (await guest1.req("POST", `/api/support/chat/${chatIdG2}/message`, { body: { text: "Refund please" } })).status,
      403
    );

    // Valid guest can escalate own chat & fetch own ticket
    const g1Msg = await guest1.req("POST", `/api/support/chat/${chatIdG1}/message`, {
      body: { text: "My money was deducted twice" },
    });
    assert.equal(g1Msg.status, 200);
    assert.ok(g1Msg.data.ticket_number);
    assert.equal(
      (await guest1.req("GET", `/api/support/tickets/${g1Msg.data.ticket_number}?chat_id=${chatIdG1}`)).status,
      200
    );
    assert.equal(
      (await anon.req("GET", `/api/support/tickets/${g1Msg.data.ticket_number}?chat_id=${chatIdG1}`)).status,
      401
    );

    // 6. Invalid, expired & revoked capabilities denied
    assert.equal(
      (await anon.req("GET", `/api/support/chat/${chatIdG1}`, { headers: { "X-Chat-Token": `${chatIdG1}.tampered` } })).status,
      401
    );
    const savedG1Token = guest1.cookies.get("an_chat");
    const closeRes = await guest1.req("POST", `/api/support/chat/${chatIdG1}/close`);
    assert.equal(closeRes.status, 200);
    assert.equal(guest1.cookies.has("an_chat"), false);

    // Replaying revoked capability fails closed
    const replayRevoked = await anon.req("GET", `/api/support/chat/${chatIdG1}`, {
      headers: { "X-Chat-Token": savedG1Token },
    });
    assert.equal(replayRevoked.status, 401);
    const replayRevokedPost = await anon.req("POST", `/api/support/chat/${chatIdG1}/message`, {
      headers: { "X-Chat-Token": savedG1Token },
      body: { text: "Inject after revoke" },
    });
    assert.equal(replayRevokedPost.status, 401);

    // Expired capability fails closed
    const savedG2Token = guest2.cookies.get("an_chat");
    await state.db
      .collection("chat_sessions")
      .updateOne({ id: chatIdG2 }, { $set: { capability_expires_at: new Date(Date.now() - 1000) } });
    assert.equal((await guest2.req("GET", `/api/support/chat/${chatIdG2}`)).status, 401);
    const g2CurExpired = await anon.req("GET", "/api/support/chat/current", {
      headers: { "X-Chat-Token": savedG2Token },
    });
    assert.equal(g2CurExpired.status, 200);
    assert.equal(g2CurExpired.data.active, false);
  } finally {
    await srv.close();
  }
});

test("C2: Trusted proxy enforcement blocks leftmost XFF spoofing in rate limiting & audit logs", async () => {
  const state = await createMockState();
  await seedDatabase(state.db);
  const srv = await startServer({
    dbState: state,
    envOverrides: { TRUSTED_PROXY_HOPS: "1", TRUSTED_PROXY_IPS: "loopback" },
  });

  try {
    const client = new Client(srv.baseUrl);
    await client.req("GET", "/api/csrf");

    // /api/support permits 5 requests per 600s per IP.
    // Attacker rotates forged leftmost X-Forwarded-For values through loopback proxy:
    // Because true rightmost peer IP appended by proxy (203.0.113.77) matches across all calls,
    // rate limit MUST still trip on attempt 6!
    for (let i = 1; i <= 5; i++) {
      const res = await client.req("POST", "/api/support", {
        headers: { "X-Forwarded-For": `198.51.100.${i}, 203.0.113.77` },
        body: { name: "Tester", email: "t@example.com", message: "Checking delivery timing" },
      });
      assert.equal(res.status, 200);
    }
    const blocked = await client.req("POST", "/api/support", {
      headers: { "X-Forwarded-For": "198.51.100.99, 203.0.113.77" },
      body: { name: "Tester", email: "t@example.com", message: "Attempt 6 should block" },
    });
    assert.equal(blocked.status, 429);

    // Admin Studio login audit record logs real rightmost IP (203.0.113.88), ignoring forged leftmost 1.1.1.1
    const studioRes = await client.req("POST", "/api/studio/auth/login", {
      headers: { "X-Forwarded-For": "1.1.1.1, 203.0.113.88" },
      body: { email: "nobody@aaharnest.com", password: "WrongPassword#123" },
    });
    assert.equal(studioRes.status, 401);
    const auditRow = await state.db.collection("audit_logs").findOne({ action: "auth.login_failed" });
    assert.ok(auditRow);
    assert.equal(auditRow.ip, "203.0.113.88");

    // Verify trustedProxyHops=0 does NOT silently fallback to 1 in createStudioSecurity
    const zeroHopSec = createStudioSecurity({ db: state.db, config: { trustedProxyHops: 0 }, client: state.client });
    await zeroHopSec.audit("auth.test_zero_hop", {
      req: {
        headers: { "x-forwarded-for": "1.2.3.4, 203.0.113.99" },
        socket: { remoteAddress: "198.51.100.5" },
        get: () => "test-agent",
      },
    });
    const zeroHopRow = await state.db.collection("audit_logs").findOne({ action: "auth.test_zero_hop" });
    assert.equal(zeroHopRow.ip, "198.51.100.5");

    // Verify explicit TRUSTED_PROXY_IPS rejects untrusted hop-1 CDN peer when hops=2
    const { clientIp } = require("../security/rate-limit");
    assert.equal(
      clientIp(
        {
          headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.5, 198.51.100.99" },
          socket: { remoteAddress: "127.0.0.1" },
        },
        2,
        ["loopback", "172.70.0.0/16"]
      ),
      "198.51.100.99"
    );
    assert.equal(
      clientIp(
        {
          headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.5, 172.70.1.2" },
          socket: { remoteAddress: "127.0.0.1" },
        },
        2,
        ["loopback", "172.70.0.0/16"]
      ),
      "203.0.113.5"
    );
  } finally {
    await srv.close();
  }
});

test("C3: Backup, restore & cron scripts never copy plaintext .env or pass secrets in CLI args", () => {
  const repoRoot = path.join(__dirname, "..", "..");
  const backupSh = fs.readFileSync(path.join(repoRoot, "deploy", "backup", "backup.sh"), "utf8");
  const restoreSh = fs.readFileSync(path.join(repoRoot, "deploy", "backup", "restore.sh"), "utf8");
  const cronSh = fs.readFileSync(path.join(repoRoot, "deploy", "cron", "aaharnest-cron.sh"), "utf8");
  const nginxConf = fs.readFileSync(path.join(repoRoot, "deploy", "nginx", "cloudpanel-node-vhost.conf"), "utf8");

  assert.match(backupSh, /umask 077/);
  assert.doesNotMatch(backupSh, /cp\s+.*ENV_FILE.*backend\.env/);
  assert.doesNotMatch(backupSh, /mongodump\s+--uri=/);
  assert.match(backupSh, /mongodump\s+--config="/);
  assert.match(backupSh, /gpg\b/);

  assert.match(restoreSh, /umask 077/);
  assert.doesNotMatch(restoreSh, /mongorestore\s+--uri=/);
  assert.match(restoreSh, /mongorestore\s+--config="/);

  assert.match(cronSh, /umask 077/);
  assert.doesNotMatch(cronSh, /-H\s+"Authorization:\s*Bearer/);
  assert.match(cronSh, /-K\s+"\$TMP_CURL_CFG"/);

  assert.match(nginxConf, /proxy_set_header\s+X-Forwarded-For\s+\$remote_addr;/);
});
