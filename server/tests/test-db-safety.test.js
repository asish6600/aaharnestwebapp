const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const {
  EXPECTED_TEST_DB,
  validateTestEnvironment,
  buildValidatedTestConfig,
  verifyAuthenticatedTestConnection,
  clearTestDatabase,
} = require("./helpers/test-db-safety");
const { runBrandPhotoCli, runBrandPhotoImport, assertSafeTargetDatabase } = require("../scripts/import-brand-photos");
const { createApp } = require("../app");
const { loadConfig, ROOT_DIR } = require("../config/env");

const VALID_TEST_URL = "mongodb+srv://aaharnest_test_runner:TestOnlyPass99@cluster0.example.mongodb.net/aaharnest_test?retryWrites=true&w=majority&authSource=admin";
const VALID_STAGING_URL = "mongodb+srv://aaharnest_staging_app:StagingOnlyPass88@cluster0.example.mongodb.net/aaharnest_staging?retryWrites=true&w=majority&authSource=admin";

function createSpyMockState({
  dbName = EXPECTED_TEST_DB,
  stateDbName = dbName,
  connected = true,
  supportsTransactions = true,
  connectionStatusResponse = {
    ok: 1,
    authInfo: {
      authenticatedUsers: [{ user: "aaharnest_test_runner", db: "admin" }],
      authenticatedUserRoles: [{ role: "readWrite", db: "aaharnest_test" }],
    },
  },
  connectionStatusError = null,
} = {}) {
  let listCollectionsCalled = false;
  let deleteManyCalls = 0;

  return {
    get listCollectionsCalled() {
      return listCollectionsCalled;
    },
    get deleteManyCalls() {
      return deleteManyCalls;
    },
    state: {
      connected,
      dbName: stateDbName,
      supportsTransactions,
      db: {
        databaseName: dbName,
        async command(cmd) {
          if (cmd && cmd.connectionStatus === 1) {
            if (connectionStatusError) throw connectionStatusError;
            return connectionStatusResponse;
          }
          if (cmd && cmd.ping === 1) return { ok: 1 };
          return { ok: 1 };
        },
        listCollections() {
          listCollectionsCalled = true;
          return {
            async toArray() {
              return [{ name: "products" }, { name: "users" }];
            },
          };
        },
        collection() {
          return {
            async deleteMany() {
              deleteManyCalls += 1;
              return { deletedCount: 0 };
            },
          };
        },
      },
    },
  };
}

test("1. MONGO_TEST_URL missing is rejected without falling back", () => {
  assert.throws(
    () => validateTestEnvironment({ env: {} }),
    /MONGO_TEST_URL is required/i
  );
  assert.throws(
    () => validateTestEnvironment({ env: { MONGO_TEST_URL: "   " } }),
    /MONGO_TEST_URL is required/i
  );
});

test("2. MONGO_URL fallback attempt or equality is rejected", () => {
  assert.throws(
    () => validateTestEnvironment({ env: { MONGO_URL: VALID_STAGING_URL } }),
    /falling back to MONGO_URL is forbidden/i
  );
  assert.throws(
    () => validateTestEnvironment({ env: { MONGO_URL: VALID_TEST_URL, MONGO_TEST_URL: VALID_TEST_URL } }),
    /must not fall back to or equal MONGO_URL/i
  );
});

test("3. Test URI missing or empty database path is rejected", () => {
  for (const badUrl of [
    "mongodb+srv://aaharnest_test_runner:TestPass12@cluster0.example.mongodb.net?retryWrites=true",
    "mongodb+srv://aaharnest_test_runner:TestPass12@cluster0.example.mongodb.net/?retryWrites=true",
  ]) {
    assert.throws(
      () => validateTestEnvironment({ env: { MONGO_TEST_URL: badUrl, MONGO_URL: VALID_STAGING_URL } }),
      /must explicitly specify "aaharnest_test"/i
    );
  }
});

test("4. Database set to aaharnest_staging is rejected pre-connect and post-connect", async () => {
  const stagingPathUrl = "mongodb+srv://aaharnest_test_runner:TestPass12@cluster0.example.mongodb.net/aaharnest_staging?authSource=admin";
  assert.throws(
    () => validateTestEnvironment({ env: { MONGO_TEST_URL: stagingPathUrl, MONGO_URL: VALID_STAGING_URL } }),
    /staging database/i
  );

  const spy = createSpyMockState({ dbName: "aaharnest_staging" });
  await assert.rejects(
    () => clearTestDatabase(spy.state, { env: { MONGO_TEST_URL: VALID_TEST_URL, MONGO_URL: VALID_STAGING_URL } }),
    /staging database/i
  );
  assert.equal(spy.listCollectionsCalled, false);
  assert.equal(spy.deleteManyCalls, 0);
});

test("5. Database set to aaharnest (production) is rejected pre-connect and post-connect", async () => {
  const prodPathUrl = "mongodb+srv://aaharnest_test_runner:TestPass12@cluster0.example.mongodb.net/aaharnest?authSource=admin";
  assert.throws(
    () => validateTestEnvironment({ env: { MONGO_TEST_URL: prodPathUrl, MONGO_URL: VALID_STAGING_URL } }),
    /production database/i
  );

  const spy = createSpyMockState({ dbName: "aaharnest" });
  await assert.rejects(
    () => clearTestDatabase(spy.state, { env: { MONGO_TEST_URL: VALID_TEST_URL, MONGO_URL: VALID_STAGING_URL } }),
    /production database/i
  );
  assert.equal(spy.listCollectionsCalled, false);
  assert.equal(spy.deleteManyCalls, 0);
});

test("6. Different URI strings using the same host and username are rejected without leaking secrets", () => {
  const secretPw = "SuperSecretSharedPass#2026";
  const sharedUser = "shared_cluster_user";
  const env = {
    MONGO_URL: `mongodb+srv://${sharedUser}:${encodeURIComponent(secretPw)}@cluster0.example.mongodb.net/?retryWrites=true`,
    MONGO_TEST_URL: `mongodb+srv://${sharedUser}:${encodeURIComponent(secretPw)}@cluster0.example.mongodb.net/aaharnest_test?w=majority`,
  };
  assert.throws(
    () => validateTestEnvironment({ env }),
    (err) => {
      assert.match(err.message, /same MongoDB host and (user account|username)/i);
      assert.equal(err.message.includes(secretPw), false);
      assert.equal(err.message.includes(sharedUser), false);
      return true;
    }
  );

  // Also verify multi-host mongodb:// replica-set seedlists normalize host list & default port 27017
  const multiHostEnv = {
    MONGO_URL: "mongodb://sharedUser:pw1@db2.internal,db1.internal:27017/aaharnest_staging",
    MONGO_TEST_URL: "mongodb://sharedUser:pw1@db1.internal,db2.internal:27017/aaharnest_test",
  };
  assert.throws(
    () => validateTestEnvironment({ env: multiHostEnv }),
    /same MongoDB host and (user account|username)/i
  );

  // Also verify slashless query-only MONGO_URL (?retryWrites=true without /) matches normalized host
  const slashlessAppEnv = {
    MONGO_URL: `mongodb+srv://${sharedUser}:${encodeURIComponent(secretPw)}@cluster0.example.mongodb.net?retryWrites=true`,
    MONGO_TEST_URL: `mongodb+srv://${sharedUser}:${encodeURIComponent(secretPw)}@cluster0.example.mongodb.net/aaharnest_test?w=majority`,
  };
  assert.throws(
    () => validateTestEnvironment({ env: slashlessAppEnv }),
    /same MongoDB host and (user account|username)/i
  );
});

test("7. Test user holding staging permissions in connectionStatus is rejected before any delete", async () => {
  const spy = createSpyMockState({
    connectionStatusResponse: {
      ok: 1,
      authInfo: {
        authenticatedUsers: [{ user: "aaharnest_test_runner", db: "admin" }],
        authenticatedUserRoles: [
          { role: "readWrite", db: "aaharnest_test" },
          { role: "readWrite", db: "aaharnest_staging" },
        ],
      },
    },
  });

  await assert.rejects(
    () => clearTestDatabase(spy.state, { env: { MONGO_TEST_URL: VALID_TEST_URL, MONGO_URL: VALID_STAGING_URL } }),
    /permissions on staging database/i
  );
  assert.equal(spy.listCollectionsCalled, false);
  assert.equal(spy.deleteManyCalls, 0);
});

test("8. Test user holding production permissions in connectionStatus is rejected before any delete", async () => {
  const spy = createSpyMockState({
    connectionStatusResponse: {
      ok: 1,
      authInfo: {
        authenticatedUsers: [{ user: "aaharnest_test_runner", db: "admin" }],
        authenticatedUserRoles: [
          { role: "readWrite", db: "aaharnest_test" },
          { role: "read", db: "aaharnest" },
        ],
      },
    },
  });

  await assert.rejects(
    () => clearTestDatabase(spy.state, { env: { MONGO_TEST_URL: VALID_TEST_URL, MONGO_URL: VALID_STAGING_URL } }),
    /permissions on production database/i
  );
  assert.equal(spy.listCollectionsCalled, false);
  assert.equal(spy.deleteManyCalls, 0);
});

test("9. Test user holding cluster-wide or unexpected privileges is rejected before any delete", async () => {
  for (const role of ["readWriteAnyDatabase", "atlasAdmin", "root", "dbAdminAnyDatabase"]) {
    const spy = createSpyMockState({
      connectionStatusResponse: {
        ok: 1,
        authInfo: {
          authenticatedUsers: [{ user: "aaharnest_test_runner", db: "admin" }],
          authenticatedUserRoles: [{ role, db: "admin" }],
        },
      },
    });

    await assert.rejects(
      () => clearTestDatabase(spy.state, { env: { MONGO_TEST_URL: VALID_TEST_URL, MONGO_URL: VALID_STAGING_URL } }),
      /forbidden cluster-wide/i
    );
    assert.equal(spy.listCollectionsCalled, false);
    assert.equal(spy.deleteManyCalls, 0);
  }

  // Extra database or overly broad single-DB role is also rejected
  const spyOtherDb = createSpyMockState({
    connectionStatusResponse: {
      ok: 1,
      authInfo: {
        authenticatedUsers: [{ user: "aaharnest_test_runner", db: "admin" }],
        authenticatedUserRoles: [
          { role: "readWrite", db: "aaharnest_test" },
          { role: "readWrite", db: "other_unrelated_db" },
        ],
      },
    },
  });
  await assert.rejects(
    () => clearTestDatabase(spyOtherDb.state, { env: { MONGO_TEST_URL: VALID_TEST_URL, MONGO_URL: VALID_STAGING_URL } }),
    /unexpected role on database/i
  );
  assert.equal(spyOtherDb.deleteManyCalls, 0);
});

test("10. connectionStatus command failure or unavailability rejects destructive operation", async () => {
  const spy = createSpyMockState({
    connectionStatusError: Object.assign(new Error("Command failed"), { codeName: "Unauthorized" }),
  });

  await assert.rejects(
    () => clearTestDatabase(spy.state, { env: { MONGO_TEST_URL: VALID_TEST_URL, MONGO_URL: VALID_STAGING_URL } }),
    /connectionStatus verification failed/i
  );
  assert.equal(spy.listCollectionsCalled, false);
  assert.equal(spy.deleteManyCalls, 0);
});

test("11. Malformed or missing authenticatedUsers / authenticatedUserRoles rejects operation", async () => {
  const malformedPayloads = [
    null,
    { ok: 0, authInfo: {} },
    { ok: 1, authInfo: { authenticatedUsers: [], authenticatedUserRoles: [{ role: "readWrite", db: "aaharnest_test" }] } },
    { ok: 1, authInfo: { authenticatedUsers: [{ user: "aaharnest_test_runner", db: "admin" }], authenticatedUserRoles: [] } },
    { ok: 1, authInfo: { authenticatedUsers: [{ user: "wrong_user", db: "admin" }], authenticatedUserRoles: [{ role: "readWrite", db: "aaharnest_test" }] } },
    { ok: 1, authInfo: { authenticatedUsers: [{ user: "aaharnest_test_runner", db: "admin" }], authenticatedUserRoles: [{ role: 123, db: "aaharnest_test" }] } },
  ];

  for (const payload of malformedPayloads) {
    const spy = createSpyMockState({ connectionStatusResponse: payload });
    await assert.rejects(
      () => clearTestDatabase(spy.state, { env: { MONGO_TEST_URL: VALID_TEST_URL, MONGO_URL: VALID_STAGING_URL } }),
      /Safety abort/i
    );
    assert.equal(spy.listCollectionsCalled, false);
    assert.equal(spy.deleteManyCalls, 0);
  }
});

test("12. Exact dedicated test user and readWrite role scoped strictly to aaharnest_test is accepted", async () => {
  const env = { MONGO_URL: VALID_STAGING_URL, MONGO_TEST_URL: VALID_TEST_URL };
  const { config } = buildValidatedTestConfig({ env });
  assert.equal(config.appEnv, "test");
  assert.equal(config.dbName, "aaharnest_test");

  const spy = createSpyMockState();
  const verified = await verifyAuthenticatedTestConnection(spy.state, { env, config });
  assert.equal(verified.databaseName, "aaharnest_test");
  assert.equal(spy.deleteManyCalls, 0);

  await clearTestDatabase(spy.state, { env, config });
  assert.equal(spy.listCollectionsCalled, true);
  assert.equal(spy.deleteManyCalls, 2);
});

test("13. Brand-photo importer --test-db guard blocks unsafe test targets before importer runs", async () => {
  let importerCalled = false;

  // Rejects shared credentials before connecting
  let connectCalled = false;
  await assert.rejects(
    () =>
      runBrandPhotoCli({
        argv: ["--test-db", "--apply"],
        env: {
          MONGO_URL: "mongodb+srv://sameuser:pw@cluster0.example.mongodb.net/aaharnest_staging",
          MONGO_TEST_URL: "mongodb+srv://sameuser:pw@cluster0.example.mongodb.net/aaharnest_test",
        },
        connect: async () => {
          connectCalled = true;
          return {};
        },
        close: async () => {},
        importer: async () => {
          importerCalled = true;
          return { summary: {} };
        },
      }),
    /same MongoDB host/i
  );
  assert.equal(connectCalled, false);
  assert.equal(importerCalled, false);

  // Rejects dual-DB roles after connect, before importer runs
  const dualRoleSpy = createSpyMockState({
    connectionStatusResponse: {
      ok: 1,
      authInfo: {
        authenticatedUsers: [{ user: "aaharnest_test_runner", db: "admin" }],
        authenticatedUserRoles: [
          { role: "readWrite", db: "aaharnest_test" },
          { role: "readWrite", db: "aaharnest_staging" },
        ],
      },
    },
  });
  let closeCalled = false;
  await assert.rejects(
    () =>
      runBrandPhotoCli({
        argv: ["--test-db", "--apply"],
        env: { MONGO_URL: VALID_STAGING_URL, MONGO_TEST_URL: VALID_TEST_URL },
        connect: async () => dualRoleSpy.state,
        close: async () => {
          closeCalled = true;
        },
        importer: async () => {
          importerCalled = true;
          return { summary: {} };
        },
      }),
    /permissions on staging database/i
  );
  assert.equal(closeCalled, true);
  assert.equal(importerCalled, false);

  // Valid isolated test user proceeds to importer
  const validSpy = createSpyMockState();
  await runBrandPhotoCli({
    argv: ["--test-db", "--dry-run"],
    env: { MONGO_URL: VALID_STAGING_URL, MONGO_TEST_URL: VALID_TEST_URL },
    connect: async () => validSpy.state,
    close: async () => {},
    importer: async () => {
      importerCalled = true;
      return { summary: { mode: "dry-run" } };
    },
  });
  assert.equal(importerCalled, true);

  // Cross-environment protection inside assertSafeTargetDatabase
  assert.throws(
    () => assertSafeTargetDatabase({ appEnv: "test" }, { databaseName: "aaharnest_staging" }),
    /only "aaharnest_test" is permitted/i
  );
  assert.throws(
    () => assertSafeTargetDatabase({ appEnv: "staging" }, { databaseName: "aaharnest_test" }),
    /only "aaharnest_staging" is permitted/i
  );
});

test("14. Normal application startup & module imports never trigger destructive test operations", async () => {
  const spy = createSpyMockState();
  const cfg = loadConfig({
    APP_ENV: "staging",
    DB_NAME: "aaharnest_staging",
    MONGO_URL: VALID_STAGING_URL,
  });
  const app = createApp({
    config: cfg,
    getDbState: () => spy.state,
  });
  assert.ok(app);
  assert.equal(spy.listCollectionsCalled, false);
  assert.equal(spy.deleteManyCalls, 0);

  // Verify brand photo source assets remain completely unmodified (112 rows)
  const generatedPath = path.join(ROOT_DIR, "backend", "assets", "brand_photos", "generated.tsv");
  const rows = fs.readFileSync(generatedPath, "utf8").trim().split(/\r?\n/).filter(Boolean);
  assert.equal(rows.length, 112);

  // Live runBrandPhotoImport refuses non-dry-run test DB write when dbState proof is missing
  await assert.rejects(
    () =>
      runBrandPhotoImport({
        db: spy.state.db,
        dbState: null,
        config: { appEnv: "test", dbName: "aaharnest_test", mongoUrl: VALID_TEST_URL },
        mode: "rollback",
      }),
    /Safety abort/i
  );
});
