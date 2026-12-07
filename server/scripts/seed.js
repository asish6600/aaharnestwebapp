const { loadConfig, cleanStr } = require("../config/env");
const { connectMongo, closeMongo } = require("../db");
const { seedDatabase } = require("../migrations/seed");

const EXPECTED_SEED_ENV = "staging";
const EXPECTED_SEED_DB = "aaharnest_staging";

function extractUriDbName(uri) {
  if (!uri) return "";
  try {
    const parsed = new URL(uri);
    const seg = (parsed.pathname || "").replace(/^\/+/, "").split("/")[0];
    return decodeURIComponent(seg || "").trim();
  } catch {
    const withoutScheme = String(uri).replace(/^mongodb(\+srv)?:\/\//i, "");
    const slashIdx = withoutScheme.indexOf("/");
    if (slashIdx === -1) return "";
    const afterSlash = withoutScheme.slice(slashIdx + 1).split("?")[0];
    return afterSlash.split("/")[0].trim();
  }
}

function assertSafeSeedConfig(cfg, env = process.env) {
  if (!cfg || typeof cfg !== "object") {
    throw new Error("Safety abort: seed configuration object is missing.");
  }

  const appEnv = String(cfg.appEnv || "").trim().toLowerCase();
  if (appEnv === "test") {
    throw new Error('Safety abort: refusing to run staging seed script with APP_ENV="test".');
  }
  if (appEnv === "production") {
    throw new Error('Safety abort: refusing to run staging seed script in APP_ENV="production".');
  }
  if (appEnv !== EXPECTED_SEED_ENV) {
    throw new Error(
      `Safety abort: APP_ENV must be "${EXPECTED_SEED_ENV}" to run seeding, got ${JSON.stringify(cfg.appEnv)}.`
    );
  }

  const dbName = String(cfg.dbName || "").trim();
  if (dbName === "aaharnest_test") {
    throw new Error('Safety abort: refusing to seed test database "aaharnest_test".');
  }
  if (/prod/i.test(dbName) || dbName.toLowerCase() === "aaharnest") {
    throw new Error(`Safety abort: refusing to seed production database ${JSON.stringify(dbName)}.`);
  }
  if (dbName !== EXPECTED_SEED_DB) {
    throw new Error(
      `Safety abort: DB_NAME must be "${EXPECTED_SEED_DB}" for staging seeding, got ${JSON.stringify(dbName)}.`
    );
  }

  const mongoUrl = cleanStr(cfg.mongoUrl, "");
  if (!mongoUrl) {
    throw new Error("Safety abort: MONGO_URL must be configured to run staging database seeding.");
  }
  if (/CHANGE_ME/i.test(mongoUrl)) {
    throw new Error("Safety abort: MONGO_URL still contains placeholder credentials.");
  }
  if (!/^mongodb(\+srv)?:\/\//i.test(mongoUrl)) {
    throw new Error('Safety abort: MONGO_URL must use a valid "mongodb://" or "mongodb+srv://" scheme.');
  }

  const testUrl = cleanStr(env && env.MONGO_TEST_URL, "");
  if (testUrl && mongoUrl === testUrl) {
    throw new Error("Safety abort: MONGO_URL must not be identical to MONGO_TEST_URL.");
  }

  const uriDb = extractUriDbName(mongoUrl);
  if (uriDb && uriDb !== EXPECTED_SEED_DB) {
    throw new Error(
      `Safety abort: MONGO_URL URI path points to ${JSON.stringify(uriDb)}; only empty path or "${EXPECTED_SEED_DB}" is permitted.`
    );
  }
}

function assertSafeSeedHandle(handle) {
  if (!handle || !handle.db) {
    throw new Error("Safety abort: MongoDB database handle is missing after connect.");
  }
  const actualDb = String(handle.db.databaseName || "");
  if (actualDb !== EXPECTED_SEED_DB) {
    throw new Error(
      `Safety abort: connected database is ${JSON.stringify(actualDb)}, expected "${EXPECTED_SEED_DB}".`
    );
  }
  if (handle.dbName && handle.dbName !== EXPECTED_SEED_DB) {
    throw new Error(
      `Safety abort: MongoDB handle dbName is ${JSON.stringify(handle.dbName)}, expected "${EXPECTED_SEED_DB}".`
    );
  }
}

async function runSeed({
  argv = process.argv,
  env = process.env,
  connect = connectMongo,
  close = closeMongo,
  seed = seedDatabase,
} = {}) {
  const force = Array.isArray(argv) && argv.includes("--force");
  if (String(env?.APP_ENV || "").trim().toLowerCase() === "production") {
    throw new Error('Safety abort: refusing to run staging seed script in APP_ENV="production".');
  }
  const cfg = loadConfig(env);
  assertSafeSeedConfig(cfg, env);

  const handle = await connect(cfg);
  try {
    assertSafeSeedHandle(handle);
    const result = await seed(handle.db, { force });
    return result;
  } finally {
    await close();
  }
}

async function main() {
  const result = await runSeed();
  console.log("Seed completed:", JSON.stringify(result));
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Seed failed:", err.message);
    process.exit(1);
  });
}

module.exports = {
  EXPECTED_SEED_ENV,
  EXPECTED_SEED_DB,
  extractUriDbName,
  assertSafeSeedConfig,
  assertSafeSeedHandle,
  runSeed,
  main,
};
