const test = require("node:test");
const assert = require("node:assert/strict");
const { loadConfig } = require("../config/env");
const { seedDatabase } = require("../migrations/seed");
const { runSeed } = require("../scripts/seed");
const { validateDatabaseTarget } = require("../db");
const { createMockState } = require("./helpers/mock-db");

const VALID_STAGING_URL = "mongodb+srv://user:pass@aaharnest-staging.example.net/?retryWrites=true&w=majority";
const VALID_TEST_URL = "mongodb+srv://testuser:testpass@aaharnest-staging.example.net/?retryWrites=true&w=majority";

test("Staging seed guard allows APP_ENV=staging and DB_NAME=aaharnest_staging (empty or matching URI path)", async () => {
  for (const url of [
    VALID_STAGING_URL,
    "mongodb+srv://user:pass@aaharnest-staging.example.net/aaharnest_staging?retryWrites=true",
  ]) {
    let connectCalled = 0;
    let seedCalled = 0;
    let closeCalled = 0;
    let passedForce = null;

    const result = await runSeed({
      argv: ["node", "seed.js"],
      env: {
        APP_ENV: "staging",
        DB_NAME: "aaharnest_staging",
        MONGO_URL: url,
        MONGO_TEST_URL: VALID_TEST_URL,
      },
      connect: async (cfg) => {
        connectCalled += 1;
        assert.equal(cfg.dbName, "aaharnest_staging");
        return { db: { databaseName: "aaharnest_staging" }, dbName: "aaharnest_staging" };
      },
      seed: async (_db, opts) => {
        seedCalled += 1;
        passedForce = opts.force;
        return { productsInserted: 0 };
      },
      close: async () => {
        closeCalled += 1;
      },
    });

    assert.equal(connectCalled, 1);
    assert.equal(seedCalled, 1);
    assert.equal(closeCalled, 1);
    assert.equal(passedForce, false);
    assert.deepEqual(result, { productsInserted: 0 });
  }
});

test("Staging seed guard rejects unsafe targets before connectMongo(), even with --force", async () => {
  const rejectedCases = [
    {
      name: "APP_ENV=test",
      env: { APP_ENV: "test", DB_NAME: "aaharnest_staging", MONGO_URL: VALID_STAGING_URL },
      pattern: /APP_ENV="test"/,
    },
    {
      name: "APP_ENV=production",
      env: { APP_ENV: "production", DB_NAME: "aaharnest_staging", MONGO_URL: VALID_STAGING_URL },
      pattern: /APP_ENV="production"/,
    },
    {
      name: "DB_NAME=aaharnest_test",
      env: { APP_ENV: "staging", DB_NAME: "aaharnest_test", MONGO_URL: VALID_STAGING_URL },
      pattern: /aaharnest_test/,
    },
    {
      name: "DB_NAME=aaharnest_prod",
      env: { APP_ENV: "staging", DB_NAME: "aaharnest_prod", MONGO_URL: VALID_STAGING_URL },
      pattern: /production database/i,
    },
    {
      name: "Missing MONGO_URL",
      env: { APP_ENV: "staging", DB_NAME: "aaharnest_staging", MONGO_URL: "" },
      pattern: /MONGO_URL must be configured/,
    },
    {
      name: "MONGO_URL equal to MONGO_TEST_URL",
      env: {
        APP_ENV: "staging",
        DB_NAME: "aaharnest_staging",
        MONGO_URL: VALID_TEST_URL,
        MONGO_TEST_URL: VALID_TEST_URL,
      },
      pattern: /identical to MONGO_TEST_URL/,
    },
    {
      name: "URI path pointing to aaharnest_test",
      env: {
        APP_ENV: "staging",
        DB_NAME: "aaharnest_staging",
        MONGO_URL: "mongodb+srv://user:pass@cluster.example.net/aaharnest_test?retryWrites=true",
        MONGO_TEST_URL: VALID_TEST_URL,
      },
      pattern: /URI path points to "aaharnest_test"/,
    },
    {
      name: "URI path pointing to different database",
      env: {
        APP_ENV: "staging",
        DB_NAME: "aaharnest_staging",
        MONGO_URL: "mongodb+srv://user:pass@cluster.example.net/other_db?retryWrites=true",
        MONGO_TEST_URL: VALID_TEST_URL,
      },
      pattern: /URI path points to "other_db"/,
    },
  ];

  for (const tc of rejectedCases) {
    for (const argv of [["node", "seed.js"], ["node", "seed.js", "--force"]]) {
      let connectCalled = false;
      let seedCalled = false;
      await assert.rejects(
        () =>
          runSeed({
            argv,
            env: tc.env,
            connect: async () => {
              connectCalled = true;
              throw new Error("connectMongo must not be invoked on rejected seed config");
            },
            seed: async () => {
              seedCalled = true;
              return {};
            },
            close: async () => {},
          }),
        tc.pattern,
        `${tc.name} (${argv.includes("--force") ? "--force" : "default"}) should fail before connect`
      );
      assert.equal(connectCalled, false, `${tc.name}: connectMongo() was called`);
      assert.equal(seedCalled, false, `${tc.name}: seedDatabase() was called`);
    }
  }
});

test("Staging seed aborts post-connect if databaseName is not aaharnest_staging and never logs secrets", async () => {
  const secretToken = "SuperSecretPass999";
  let seedCalled = false;
  let closeCalled = false;

  await assert.rejects(
    () =>
      runSeed({
        argv: ["node", "seed.js", "--force"],
        env: {
          APP_ENV: "staging",
          DB_NAME: "aaharnest_staging",
          MONGO_URL: `mongodb+srv://user:${secretToken}@aaharnest-staging.example.net/?retryWrites=true`,
          MONGO_TEST_URL: VALID_TEST_URL,
        },
        connect: async () => ({
          db: { databaseName: "aaharnest_test" },
          dbName: "aaharnest_test",
        }),
        seed: async () => {
          seedCalled = true;
          return {};
        },
        close: async () => {
          closeCalled = true;
        },
      }),
    (err) => {
      assert.match(err.message, /expected "aaharnest_staging"/);
      assert.equal(err.message.includes(secretToken), false);
      return true;
    }
  );

  assert.equal(seedCalled, false);
  assert.equal(closeCalled, true);
});

test("Env config keeps SEED_ON_STARTUP=false by default and blocks startup seeding in production", () => {
  const defaultCfg = loadConfig({ APP_ENV: "staging" });
  assert.equal(defaultCfg.seedOnStartup, false);

  const prodForcedCfg = loadConfig({
    APP_ENV: "production",
    MONGO_URL: "mongodb+srv://user:pass@prod.example.net/aaharnest_prod",
    DB_NAME: "aaharnest_prod",
    OTP_SECRET: "test_prod_otp_secret_32bytes_min",
    STUDIO_SECRET_KEY: "test_prod_studio_secret_32bytes_min",
    WEBHOOK_CRON_SECRET: "test_prod_cron_secret_32bytes_min",
    SEED_ON_STARTUP: "true",
  });
  assert.equal(prodForcedCfg.isProd, true);
  assert.equal(prodForcedCfg.seedOnStartup, false);
});

test("seedDatabase(..., { force: true }) never overwrites existing stock, customers, orders, addresses, wallets, or app_config", async () => {
  const state = await createMockState();
  await state.db.collection("products").updateOne(
    { slug: "organic-foxtail-millet" },
    { $set: { stock: 3, sales_count: 42 } }
  );
  const existingCoins = await state.db.collection("app_config").findOne({ key: "coins" });
  await state.db.collection("app_config").updateOne(
    { key: "coins" },
    { $set: { value: { ...existingCoins.value, earn_pct: 5.0 } } }
  );
  await state.db.collection("users").insertOne({ id: "cust-1", email: "c@example.com", role: "customer" });
  await state.db.collection("orders").insertOne({ order_number: "AN-TEST-1", user_id: "cust-1", grand_total: 499 });
  await state.db.collection("addresses").insertOne({ id: "addr-1", user_id: "cust-1", pincode: "751007" });
  await state.db.collection("coin_wallets").insertOne({ user_id: "cust-1", balance: 250 });

  const res = await seedDatabase(state.db, { force: true });
  assert.equal(res.productsInserted, 0);
  assert.equal(res.categoriesInserted, 0);

  const prod = await state.db.collection("products").findOne({ slug: "organic-foxtail-millet" });
  assert.equal(prod.stock, 3);
  assert.equal(prod.sales_count, 42);
  const coinsCfg = await state.db.collection("app_config").findOne({ key: "coins" });
  assert.equal(coinsCfg.value.earn_pct, 5.0);
  assert.equal((await state.db.collection("coin_wallets").findOne({ user_id: "cust-1" })).balance, 250);
  assert.equal((await state.db.collection("users").findOne({ id: "cust-1" })).email, "c@example.com");
  assert.equal((await state.db.collection("orders").findOne({ order_number: "AN-TEST-1" })).grand_total, 499);
  assert.equal((await state.db.collection("addresses").findOne({ id: "addr-1" })).pincode, "751007");
});

test("Runtime DB connection guard isolates staging, test, and production databases", () => {
  assert.doesNotThrow(() =>
    validateDatabaseTarget({
      appEnv: "staging",
      dbName: "aaharnest_staging",
      mongoUrl: "mongodb://user:pass@host/aaharnest_staging?retryWrites=true",
    })
  );
  assert.doesNotThrow(() =>
    validateDatabaseTarget({
      appEnv: "staging",
      dbName: "aaharnest_staging",
      mongoUrl: "mongodb://user:pass@host/?retryWrites=true",
    })
  );
  assert.throws(
    () => validateDatabaseTarget({ appEnv: "staging", dbName: "aaharnest", mongoUrl: "mongodb://user:pass@host/" }),
    /aaharnest_staging/
  );
  assert.throws(
    () => validateDatabaseTarget({ appEnv: "staging", dbName: "aaharnest_test", mongoUrl: "mongodb://user:pass@host/" }),
    /aaharnest_staging/
  );
  assert.throws(
    () =>
      validateDatabaseTarget({
        appEnv: "staging",
        dbName: "aaharnest_staging",
        mongoUrl: "mongodb://user:pass@host/aaharnest?retryWrites=true",
      }),
    /URI database/
  );
  assert.throws(
    () => validateDatabaseTarget({ appEnv: "production", dbName: "aaharnest_staging", mongoUrl: "mongodb://user:pass@host/" }),
    /non-production database/
  );
  assert.throws(
    () =>
      validateDatabaseTarget({
        appEnv: "production",
        dbName: "aaharnest",
        mongoUrl: "mongodb://user:pass@host/aaharnest_test?retryWrites=true",
      }),
    /non-production URI database/
  );
  assert.doesNotThrow(() =>
    validateDatabaseTarget({
      appEnv: "production",
      dbName: "aaharnest",
      mongoUrl: "mongodb://user:pass@host/aaharnest?retryWrites=true",
    })
  );
  assert.throws(
    () =>
      validateDatabaseTarget({
        appEnv: "test",
        dbName: "aaharnest_staging",
        mongoUrl: "mongodb://user:pass@host/aaharnest_staging?retryWrites=true",
      }),
    /aaharnest_test/
  );
  assert.throws(
    () =>
      validateDatabaseTarget({
        appEnv: "test",
        dbName: "aaharnest_test",
        mongoUrl: "mongodb://user:pass@host/aaharnest_staging?retryWrites=true",
      }),
    /aaharnest_test/
  );
  assert.throws(
    () =>
      validateDatabaseTarget({
        appEnv: "test",
        dbName: "aaharnest_test",
        mongoUrl: "mongodb://user:pass@host/aaharnest?retryWrites=true",
      }),
    /aaharnest_test/
  );
});
