const test = require("node:test");
const assert = require("node:assert/strict");

// Load root .env BEFORE inspecting process.env.MONGO_TEST_URL
const { loadConfig } = require("../config/env");
const { connectMongo, closeMongo, COLLECTIONS } = require("../db");
const { seedDatabase } = require("../migrations/seed");
const { createApp } = require("../app");
const { hashPassword } = require("../security/password");
const {
  validateTestEnvironment,
  buildValidatedTestConfig,
  verifyAuthenticatedTestConnection,
  clearTestDatabase,
} = require("./helpers/test-db-safety");

// Ensure root .env variables are loaded without overwriting pre-set env vars.
loadConfig();

let skipReason = false;
try {
  validateTestEnvironment({ env: process.env });
} catch (err) {
  skipReason = `NOT RUN: ${err.message} (Requires dedicated aaharnest_test replica-set credentials).`;
}

if (skipReason) {
  console.log(`[mongo-live.test.js] ${skipReason}`);
}

test("Live MongoDB connection, 58 collections, indexes, and TTL constraints", { skip: skipReason }, async () => {
  const { config: cfg } = buildValidatedTestConfig({ env: process.env });
  const state = await connectMongo(cfg);
  try {
    await verifyAuthenticatedTestConnection(state, { env: process.env, config: cfg });
    assert.equal(await state.ping(), true);
    const names = new Set((await state.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
    for (const col of COLLECTIONS) {
      assert.ok(names.has(col), `Missing collection ${col}`);
    }
    const sessIdx = await state.db.collection("sessions").indexes();
    assert.ok(sessIdx.some((i) => i.key?.expires_at === 1 && i.expireAfterSeconds === 0));
  } finally {
    await closeMongo();
  }
});

test("Live MongoDB idempotent seeding and restart persistence", { skip: skipReason }, async () => {
  const { config: cfg } = buildValidatedTestConfig({ env: process.env });
  const state = await connectMongo(cfg);
  try {
    await clearTestDatabase(state, { env: process.env, config: cfg });
    const first = await seedDatabase(state.db);
    assert.equal(first.productsInserted, 112);
    assert.equal(first.categoriesInserted, 15);
    assert.equal(first.recipesInserted, 34);
    assert.equal(first.articlesInserted, 15);
    const second = await seedDatabase(state.db);
    assert.equal(second.productsInserted, 0);
  } finally {
    await closeMongo();
  }
});

test("Live MongoDB replica-set concurrency: stock=1 allows strictly one checkout", { skip: skipReason }, async () => {
  const http = require("http");
  const { config: cfg } = buildValidatedTestConfig({ env: process.env });
  const state = await connectMongo(cfg);
  const testUserIds = ["conc-u1", "conc-u2"];
  const testCartKeys = testUserIds.map((id) => `user:${id}`);
  let server = null;

  try {
    await clearTestDatabase(state, { env: process.env, config: cfg });
    await seedDatabase(state.db);
    await state.db.collection("products").updateOne({ slug: "organic-toor-dal" }, { $set: { stock: 1, out_of_stock: false } });

    const pwHash = await hashPassword("ConcurrentPass#2026");
    await state.db.collection("users").insertOne({ id: "conc-u1", email: "c1@example.com", role: "customer", account_status: "ACTIVE", password_hash: pwHash });
    await state.db.collection("users").insertOne({ id: "conc-u2", email: "c2@example.com", role: "customer", account_status: "ACTIVE", password_hash: pwHash });

    const app = createApp({ config: cfg, getDbState: () => state });
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    async function loginAndStockCart(email) {
      const cookies = new Map();
      const call = async (method, path, body) => {
        const res = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            "Content-Type": "application/json",
            Cookie: Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join("; "),
            ...(cookies.has("an_csrf") ? { "X-CSRF-Token": cookies.get("an_csrf") } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        for (const sc of res.headers.getSetCookie?.() || []) {
          const [p] = sc.split(";");
          const i = p.indexOf("=");
          if (i > 0) cookies.set(p.slice(0, i).trim(), p.slice(i + 1).trim());
        }
        return { status: res.status, data: await res.json() };
      };
      await call("GET", "/api/csrf");
      await call("POST", "/api/auth/login", { email, password: "ConcurrentPass#2026" });
      await call("POST", "/api/cart/items", { slug: "organic-toor-dal", qty: 1 });
      return call;
    }

    const [call1, call2] = await Promise.all([
      loginAndStockCart("c1@example.com"),
      loginAndStockCart("c2@example.com"),
    ]);
    const addr = {
      full_name: "Conc Tester",
      mobile: "9876543210",
      address: "1 Main St",
      city: "Bhubaneswar",
      state: "Odisha",
      pincode: "751007",
    };
    const [res1, res2] = await Promise.all([
      call1("POST", "/api/orders", { address: addr, payment_method: "cod" }),
      call2("POST", "/api/orders", { address: addr, payment_method: "cod" }),
    ]);
    const codes = [res1.status, res2.status].sort((a, b) => a - b);
    assert.deepEqual(codes, [200, 409]);
    const pAfter = await state.db.collection("products").findOne({ slug: "organic-toor-dal" });
    assert.equal(pAfter.stock, 0);
  } finally {
    try {
      await verifyAuthenticatedTestConnection(state, { env: process.env, config: cfg });
      await state.db.collection("orders").deleteMany({ user_id: { $in: testUserIds } });
      await state.db.collection("sessions").deleteMany({ user_id: { $in: testUserIds } });
      await state.db.collection("carts").deleteMany({ cart_key: { $in: testCartKeys } });
      await state.db.collection("coin_ledger").deleteMany({ user_id: { $in: testUserIds } });
      await state.db.collection("coin_wallets").deleteMany({ user_id: { $in: testUserIds } });
      await state.db.collection("addresses").deleteMany({ user_id: { $in: testUserIds } });
      await state.db.collection("users").deleteMany({ id: { $in: testUserIds } });
    } finally {
      if (server) {
        await new Promise((r) => {
          server.closeAllConnections?.();
          server.close(r);
        });
      }
      await closeMongo();
    }
  }
});

test("Live MongoDB P0 branded photo migration: dry-run, apply (112 unique SKUs), idempotency & rollback", { skip: skipReason }, async () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const { runBrandPhotoImport } = require("../scripts/import-brand-photos");
  const { config: cfg } = buildValidatedTestConfig({ env: process.env });
  const state = await connectMongo(cfg);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "an-p0-live-"));

  try {
    await clearTestDatabase(state, { env: process.env, config: cfg });
    await seedDatabase(state.db);
    await verifyAuthenticatedTestConnection(state, { env: process.env, config: cfg });

    const dry = await runBrandPhotoImport({ db: state.db, dbState: state, config: cfg, env: process.env, storageRoot: tempRoot, mode: "dry-run" });
    assert.equal(dry.summary.source_rows, 112);
    assert.equal(dry.summary.missing_source_files.length, 0);
    assert.equal(dry.summary.missing_products.length, 0);

    const first = await runBrandPhotoImport({ db: state.db, dbState: state, config: cfg, env: process.env, storageRoot: tempRoot, mode: "apply" });
    assert.equal(first.summary.imported_or_updated_records, 112);
    assert.equal(first.summary.products_image_changed, 112);
    assert.equal(first.summary.categories_remapped.length, 15);

    const second = await runBrandPhotoImport({ db: state.db, dbState: state, config: cfg, env: process.env, storageRoot: tempRoot, mode: "apply" });
    assert.equal(second.summary.imported_or_updated_records, 0);
    assert.equal(second.summary.reused_idempotent_records, 112);

    const rolled = await runBrandPhotoImport({ db: state.db, dbState: state, config: cfg, env: process.env, storageRoot: tempRoot, mode: "rollback" });
    assert.equal(rolled.restoredProducts, 112);

    const reapplied = await runBrandPhotoImport({ db: state.db, dbState: state, config: cfg, env: process.env, storageRoot: tempRoot, mode: "apply" });
    assert.equal(reapplied.summary.products_image_changed, 112);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    await closeMongo();
  }
});
