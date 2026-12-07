/**
 * Fail-closed guard for destructive MongoDB test-database operations.
 *
 * Security invariants enforced by this module:
 * 1. Never fall back from MONGO_TEST_URL to MONGO_URL or any application URL.
 * 2. Require an explicit `/aaharnest_test` database path in MONGO_TEST_URL.
 * 3. Parse URIs with the standard URL parser and reject shared host+username
 *    credentials between MONGO_TEST_URL and MONGO_URL without logging secrets.
 * 4. Verify live server-side privileges via `db.command({ connectionStatus: 1 })`
 *    requiring an authenticated user whose roles are scoped exclusively to
 *    `aaharnest_test` before any `deleteMany` or collection reset may execute.
 * 5. Never perform any database connection or deletion at import or startup time.
 */

const { loadConfig, cleanStr } = require("../../config/env");
const { COLLECTIONS } = require("../../db");

const EXPECTED_TEST_DB = "aaharnest_test";
const FORBIDDEN_DB_NAMES = Object.freeze(["aaharnest_staging", "aaharnest"]);
const ALLOWED_TEST_DB_ROLES = Object.freeze(["readWrite"]);
const CLUSTER_WIDE_ROLES = new Set([
  "atlasAdmin",
  "root",
  "readWriteAnyDatabase",
  "dbAdminAnyDatabase",
  "readAnyDatabase",
  "userAdminAnyDatabase",
  "clusterAdmin",
  "clusterManager",
  "clusterMonitor",
  "hostManager",
  "backup",
  "restore",
]);

function normalizeHostsSegment(rawHosts, scheme = "mongodb") {
  return String(rawHosts || "")
    .split(",")
    .map((h) => {
      const clean = h.trim().toLowerCase();
      if (!clean) return "";
      return scheme === "mongodb" ? clean.replace(/:27017$/, "") : clean;
    })
    .filter(Boolean)
    .sort();
}

/**
 * Parse a MongoDB connection URI via the standard URL parser without exposing
 * credentials or passwords in errors or returned metadata.
 */
function parseMongoUriSummary(rawUri, label = "MongoDB URI") {
  const trimmed = cleanStr(rawUri, "");
  if (!trimmed) {
    throw new Error(`Safety abort: ${label} is required.`);
  }
  if (/CHANGE_ME/i.test(trimmed)) {
    throw new Error(`Safety abort: ${label} still contains placeholder credentials.`);
  }

  const schemeMatch = trimmed.match(/^(mongodb(?:\+srv)?):\/\/(.*)$/i);
  if (!schemeMatch) {
    throw new Error(`Safety abort: ${label} must start with "mongodb://" or "mongodb+srv://".`);
  }

  const scheme = schemeMatch[1].toLowerCase();
  const remainder = schemeMatch[2];
  const sepIdx = remainder.search(/[/?]/);
  const authority = sepIdx === -1 ? remainder : remainder.slice(0, sepIdx);
  const pathAndQuery = sepIdx === -1 ? "" : remainder.slice(sepIdx);

  const atIdx = authority.lastIndexOf("@");
  const userInfo = atIdx === -1 ? "" : authority.slice(0, atIdx);
  const rawHostList = atIdx === -1 ? authority : authority.slice(atIdx + 1);
  const hosts = normalizeHostsSegment(rawHostList, scheme);
  if (!hosts.length) {
    throw new Error(`Safety abort: ${label} does not contain a valid MongoDB host.`);
  }

  // Standard WHATWG URL rejects comma-separated replica-set hosts in the authority,
  // so parse single-host syntax with `new URL` while preserving all normalized hosts.
  const firstHost = hosts[0];
  const canonicalAuthority = userInfo ? `${userInfo}@${firstHost}` : firstHost;
  let parsed;
  try {
    parsed = new URL(`${scheme}://${canonicalAuthority}${pathAndQuery}`);
  } catch {
    throw new Error(`Safety abort: ${label} is not a valid MongoDB connection URL.`);
  }

  let decodedUsername = "";
  try {
    decodedUsername = decodeURIComponent(parsed.username || "").trim();
  } catch {
    throw new Error(`Safety abort: ${label} contains malformed URL-encoded user info.`);
  }

  const rawPathname = String(parsed.pathname || "");
  const pathParts = rawPathname.replace(/^\/+/, "").split("/").filter((seg) => seg.length > 0);
  if (pathParts.length > 1) {
    throw new Error(`Safety abort: ${label} must specify at most one database path segment.`);
  }

  let dbName = "";
  try {
    dbName = pathParts[0] ? decodeURIComponent(pathParts[0]).trim() : "";
  } catch {
    throw new Error(`Safety abort: ${label} contains a malformed database name in URI path.`);
  }

  const authSource = cleanStr(parsed.searchParams.get("authSource"), "");
  const authMechanism = cleanStr(parsed.searchParams.get("authMechanism"), "").toUpperCase();

  return {
    scheme,
    hosts,
    hostsKey: hosts.join(","),
    username: decodedUsername,
    hasPassword: Boolean(parsed.password),
    authSource,
    authMechanism,
    dbName,
  };
}

/**
 * Require the exact `aaharnest_test` database name and fail closed for staging/production.
 */
function assertExplicitTestDbName(dbName, sourceLabel = "test database") {
  const clean = String(dbName || "").trim();
  const lower = clean.toLowerCase();

  if (!clean) {
    throw new Error(
      `Safety abort: ${sourceLabel} must explicitly specify "${EXPECTED_TEST_DB}"; missing or empty database name is forbidden.`
    );
  }
  if (lower === "aaharnest_staging" || lower.includes("staging")) {
    throw new Error(`Safety abort: ${sourceLabel} targets staging database (${JSON.stringify(clean)}).`);
  }
  if (lower === "aaharnest" || lower.includes("prod") || lower.includes("live")) {
    throw new Error(`Safety abort: ${sourceLabel} targets production database (${JSON.stringify(clean)}).`);
  }
  if (clean !== EXPECTED_TEST_DB) {
    throw new Error(
      `Safety abort: ${sourceLabel} specifies ${JSON.stringify(clean)}; only "${EXPECTED_TEST_DB}" is permitted.`
    );
  }
}

function hostsOverlap(hostsA, hostsB) {
  const setB = new Set(hostsB || []);
  return (hostsA || []).some((h) => setB.has(h));
}

/**
 * Client-side defense in depth: detect when MONGO_TEST_URL and MONGO_URL appear
 * to share the same cluster host and MongoDB account (or unauthenticated host).
 * Note: actual server-side authorization is verified separately via `connectionStatus`.
 */
function assertDistinctCredentials(testSummary, appSummary) {
  if (!testSummary || !appSummary) return;

  const sameClusterHost = hostsOverlap(testSummary.hosts, appSummary.hosts);
  if (!sameClusterHost) return;

  const testAuthSrc = (testSummary.authSource || "admin").toLowerCase();
  const appAuthSrc = (appSummary.authSource || "admin").toLowerCase();

  if (!testSummary.username && !appSummary.username) {
    throw new Error(
      "Safety abort: MONGO_TEST_URL and MONGO_URL target the same MongoDB host without distinct authenticated users."
    );
  }

  if (testSummary.username && appSummary.username && testSummary.username === appSummary.username) {
    if (testAuthSrc === appAuthSrc) {
      throw new Error(
        "Safety abort: MONGO_TEST_URL appears to share the same MongoDB host and user account as MONGO_URL."
      );
    }
    throw new Error(
      "Safety abort: MONGO_TEST_URL shares the same MongoDB host and username as MONGO_URL."
    );
  }
}

/**
 * Validate test environment variables before attempting any database connection.
 * Never falls back to MONGO_URL.
 */
function validateTestEnvironment({ env = process.env } = {}) {
  const rawTestUrl = cleanStr(env?.MONGO_TEST_URL, "");
  if (!rawTestUrl) {
    throw new Error(
      "Safety abort: MONGO_TEST_URL is required for live test database operations (falling back to MONGO_URL is forbidden)."
    );
  }

  const rawAppUrl = cleanStr(env?.MONGO_URL, "");
  if (rawAppUrl && rawTestUrl === rawAppUrl) {
    throw new Error("Safety abort: MONGO_TEST_URL must not fall back to or equal MONGO_URL.");
  }

  const testSummary = parseMongoUriSummary(rawTestUrl, "MONGO_TEST_URL");
  assertExplicitTestDbName(testSummary.dbName, "MONGO_TEST_URL URI path");

  let appSummary = null;
  if (rawAppUrl && !/CHANGE_ME/i.test(rawAppUrl) && /^mongodb(\+srv)?:\/\//i.test(rawAppUrl)) {
    try {
      appSummary = parseMongoUriSummary(rawAppUrl, "MONGO_URL");
    } catch {
      // Ignore unparseable non-test MONGO_URL only if it isn't equal to MONGO_TEST_URL;
      // server-side connectionStatus still verifies authenticated test-only roles.
      appSummary = null;
    }
    if (appSummary) {
      assertDistinctCredentials(testSummary, appSummary);
    }
  }

  return {
    testUrl: rawTestUrl,
    testSummary,
    appSummary,
  };
}

/**
 * Build an isolated loadConfig() object locked to APP_ENV=test and DB_NAME=aaharnest_test.
 * Validates MONGO_TEST_URL strictly before constructing config.
 */
function buildValidatedTestConfig({ env = process.env } = {}) {
  const validated = validateTestEnvironment({ env });
  const isolatedEnv = {
    ...(env || {}),
    APP_ENV: "test",
    MONGO_URL: validated.testUrl,
    DB_NAME: EXPECTED_TEST_DB,
    SEED_ON_STARTUP: "false",
  };
  const config = loadConfig(isolatedEnv);

  if (config.appEnv !== "test") {
    throw new Error(`Safety abort: test config must have appEnv="test", got ${JSON.stringify(config.appEnv)}.`);
  }
  assertExplicitTestDbName(config.dbName, "test config dbName");

  return {
    config,
    ...validated,
  };
}

/**
 * Verify server-side authenticated identity and least-privilege roles via `connectionStatus`
 * before authorizing any destructive operation on the connected test database.
 */
async function verifyAuthenticatedTestConnection(state, { env = process.env, config = null } = {}) {
  const effectiveEnv = env || process.env;
  const { testSummary, appSummary } = validateTestEnvironment({ env: effectiveEnv });

  if (config) {
    if (String(config.appEnv || "").toLowerCase() !== "test") {
      throw new Error(
        `Safety abort: refusing test operation with non-test appEnv ${JSON.stringify(config.appEnv)}.`
      );
    }
    assertExplicitTestDbName(config.dbName, "config.dbName");
    if (config.mongoUrl) {
      const cfgSummary = parseMongoUriSummary(config.mongoUrl, "config.mongoUrl");
      assertExplicitTestDbName(cfgSummary.dbName, "config.mongoUrl URI path");
      if (appSummary) {
        assertDistinctCredentials(cfgSummary, appSummary);
      }
    }
  }

  if (!state || !state.db || state.connected === false) {
    throw new Error("Safety abort: active connected MongoDB test handle is required.");
  }

  assertExplicitTestDbName(state.db.databaseName, "connected state.db.databaseName");
  if (state.dbName !== undefined && state.dbName !== null) {
    assertExplicitTestDbName(state.dbName, "state.dbName");
  }

  if (state.supportsTransactions !== true) {
    throw new Error("Safety abort: MONGO_TEST_URL must connect to a replica-set MongoDB instance.");
  }

  if (typeof state.db.command !== "function") {
    throw new Error("Safety abort: MongoDB database handle cannot run connectionStatus verification.");
  }

  let status;
  try {
    status = await state.db.command({ connectionStatus: 1 });
  } catch (err) {
    throw new Error(
      `Safety abort: MongoDB connectionStatus verification failed (${err?.codeName || "command_failed"}).`
    );
  }

  if (!status || status.ok !== 1 || !status.authInfo || typeof status.authInfo !== "object") {
    throw new Error("Safety abort: MongoDB connectionStatus response is missing or malformed.");
  }

  const authUsers = status.authInfo.authenticatedUsers;
  const authRoles = status.authInfo.authenticatedUserRoles;

  if (!Array.isArray(authUsers) || authUsers.length === 0) {
    throw new Error(
      "Safety abort: MongoDB test connection did not report an authenticated user via connectionStatus."
    );
  }
  for (const userEntry of authUsers) {
    if (
      !userEntry ||
      typeof userEntry.user !== "string" ||
      !userEntry.user.trim() ||
      typeof userEntry.db !== "string" ||
      !userEntry.db.trim()
    ) {
      throw new Error("Safety abort: authenticatedUsers entry from connectionStatus is malformed.");
    }
    if (testSummary.username && userEntry.user !== testSummary.username) {
      throw new Error(
        "Safety abort: authenticated MongoDB user does not match configured MONGO_TEST_URL account."
      );
    }
    if (appSummary?.username && hostsOverlap(testSummary.hosts, appSummary.hosts) && userEntry.user === appSummary.username) {
      throw new Error(
        "Safety abort: authenticated MongoDB test user matches the application MONGO_URL user."
      );
    }
  }

  if (!Array.isArray(authRoles) || authRoles.length === 0) {
    throw new Error(
      "Safety abort: authenticatedUserRoles from connectionStatus is missing or empty."
    );
  }

  let hasRequiredTestReadWrite = false;
  for (const roleEntry of authRoles) {
    if (
      !roleEntry ||
      typeof roleEntry.role !== "string" ||
      !roleEntry.role.trim() ||
      typeof roleEntry.db !== "string" ||
      !roleEntry.db.trim()
    ) {
      throw new Error("Safety abort: authenticatedUserRoles entry from connectionStatus is malformed.");
    }

    const roleName = roleEntry.role.trim();
    const roleDb = roleEntry.db.trim();
    const lowerRoleDb = roleDb.toLowerCase();

    if (CLUSTER_WIDE_ROLES.has(roleName)) {
      throw new Error(
        `Safety abort: test user has forbidden cluster-wide or cross-database role ${JSON.stringify(roleName)}.`
      );
    }
    if (lowerRoleDb === "aaharnest_staging" || lowerRoleDb.includes("staging")) {
      throw new Error("Safety abort: test user holds permissions on staging database.");
    }
    if (lowerRoleDb === "aaharnest" || lowerRoleDb.includes("prod")) {
      throw new Error("Safety abort: test user holds permissions on production database.");
    }
    if (roleDb !== EXPECTED_TEST_DB) {
      throw new Error(
        `Safety abort: test user holds unexpected role on database ${JSON.stringify(roleDb)}; only "${EXPECTED_TEST_DB}" is allowed.`
      );
    }
    if (!ALLOWED_TEST_DB_ROLES.includes(roleName)) {
      throw new Error(
        `Safety abort: test user holds disallowed role ${JSON.stringify(roleName)} on "${EXPECTED_TEST_DB}"; expected least-privilege "readWrite".`
      );
    }
    if (roleName === "readWrite") {
      hasRequiredTestReadWrite = true;
    }
  }

  if (!hasRequiredTestReadWrite) {
    throw new Error(
      `Safety abort: authenticated test user lacks least-privilege "readWrite" role on "${EXPECTED_TEST_DB}".`
    );
  }

  return {
    authenticatedUsers: authUsers,
    authenticatedUserRoles: authRoles,
    databaseName: state.db.databaseName,
  };
}

/**
 * Enforce full pre-wipe safety verification and only then clear COLLECTIONS in `aaharnest_test`.
 */
async function clearTestDatabase(state, { env = process.env, config = null } = {}) {
  await verifyAuthenticatedTestConnection(state, { env, config });

  const existing = new Set(
    (await state.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
  );
  for (const colName of COLLECTIONS) {
    if (existing.has(colName)) {
      await state.db.collection(colName).deleteMany({});
    }
  }
}

module.exports = {
  EXPECTED_TEST_DB,
  FORBIDDEN_DB_NAMES,
  ALLOWED_TEST_DB_ROLES,
  CLUSTER_WIDE_ROLES,
  parseMongoUriSummary,
  assertExplicitTestDbName,
  assertDistinctCredentials,
  validateTestEnvironment,
  buildValidatedTestConfig,
  verifyAuthenticatedTestConnection,
  clearTestDatabase,
};
