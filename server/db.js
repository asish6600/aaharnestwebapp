const { MongoClient } = require("mongodb");

/**
 * Authoritative inventory of all 58 MongoDB collections referenced by the
 * Python FastAPI backend (backend/*.py).
 */
const COLLECTIONS = Object.freeze([
  "addresses",
  "app_config",
  "articles",
  "audit_logs",
  "auth_otps",
  "campaigns",
  "carts",
  "categories",
  "chat_messages",
  "chat_sessions",
  "coin_failures",
  "coin_ledger",
  "coin_wallets",
  "compliance_documents",
  "cron_runs",
  "donation_contributions",
  "faqs",
  "farmer_stories",
  "geo_observations",
  "geo_prompts",
  "geo_runs",
  "grievances",
  "gsc_daily",
  "legal_pages",
  "media",
  "mobile_claims",
  "mobile_otps",
  "newsletter",
  "oauth_states",
  "orders",
  "page_views",
  "password_reset_tokens",
  "product_images",
  "products",
  "recipes",
  "refunds",
  "reviews",
  "saved_recipes",
  "search_logs",
  "seo_alerts",
  "seo_article_index",
  "seo_batches",
  "seo_history",
  "seo_index",
  "seo_monitor_runs",
  "seo_product_health",
  "seo_suggestions",
  "seo_sync_log",
  "sessions",
  "staff",
  "staff_reset_tokens",
  "staff_sessions",
  "support_requests",
  "support_tickets",
  "user_preferences",
  "users",
  "webhook_events",
  "wishlist",
]);

/**
 * Index definitions mapped directly from Python backend/db.py, loyalty.py,
 * mobile_verify.py, payments.py, search_engine.py, image_pipeline.py, and seo_growth.py,
 * plus duplicate/uniqueness guards for Phase 2F atomic checkout and storefront entities.
 */
const INDEX_SPECS = Object.freeze([
  // Auth & sessions (db.py)
  { col: "users", key: { email: 1 }, opts: { unique: true } },
  { col: "users", key: { id: 1 }, opts: { unique: true } },
  { col: "sessions", key: { token_hash: 1 }, opts: {} },
  { col: "sessions", key: { expires_at: 1 }, opts: { expireAfterSeconds: 0 } },
  { col: "auth_otps", key: { email: 1 }, opts: {} },
  { col: "auth_otps", key: { expires_at: 1 }, opts: { expireAfterSeconds: 0 } },
  { col: "password_reset_tokens", key: { expires_at: 1 }, opts: { expireAfterSeconds: 0 } },

  // Catalog & content (db.py, search_engine.py)
  { col: "products", key: { slug: 1 }, opts: { unique: true } },
  { col: "products", key: { sku: 1 }, opts: {} },
  { col: "products", key: { out_of_stock: 1 }, opts: {} },
  { col: "products", key: { aliases_norm: 1 }, opts: {} },
  { col: "products", key: { alias_tokens: 1 }, opts: {} },
  { col: "categories", key: { slug: 1 }, opts: { unique: true } },
  { col: "campaigns", key: { campaign_slug: 1 }, opts: { unique: true } },
  { col: "recipes", key: { slug: 1 }, opts: { unique: true } },
  { col: "articles", key: { slug: 1 }, opts: { unique: true } },
  { col: "farmer_stories", key: { id: 1 }, opts: { unique: true } },

  // Cart, orders, addresses & payments (db.py, payments.py + Phase 2F idempotency)
  { col: "carts", key: { cart_key: 1 }, opts: {} },
  { col: "orders", key: { user_id: 1 }, opts: {} },
  { col: "orders", key: { order_number: 1 }, opts: { unique: true } },
  { col: "orders", key: { user_id: 1, idempotency_key: 1 }, opts: { unique: true, sparse: true } },
  { col: "orders", key: { razorpay_order_id: 1 }, opts: { sparse: true } },
  { col: "orders", key: { status: 1, payment_expires_at: 1 }, opts: {} },
  { col: "addresses", key: { user_id: 1 }, opts: {} },
  { col: "webhook_events", key: { at: 1 }, opts: {} },
  { col: "webhook_events", key: { id: 1 }, opts: { unique: true, sparse: true } },

  // Loyalty & mobile claims (loyalty.py, mobile_verify.py)
  { col: "coin_ledger", key: { idem: 1 }, opts: { unique: true } },
  { col: "coin_ledger", key: { user_id: 1, at: -1 }, opts: {} },
  { col: "coin_wallets", key: { user_id: 1 }, opts: { unique: true } },
  { col: "mobile_claims", key: { mobile: 1 }, opts: { unique: true } },
  { col: "mobile_claims", key: { user_id: 1 }, opts: { unique: true } },
  { col: "mobile_otps", key: { user_id: 1 }, opts: {} },

  // Customer engagement
  { col: "reviews", key: { product_slug: 1, user_id: 1 }, opts: { unique: true } },
  { col: "wishlist", key: { user_id: 1, product_slug: 1 }, opts: { unique: true } },
  { col: "saved_recipes", key: { user_id: 1, recipe_slug: 1 }, opts: { unique: true } },
  { col: "user_preferences", key: { user_id: 1 }, opts: { unique: true } },
  { col: "newsletter", key: { email: 1 }, opts: { unique: true } },

  // Analytics & config (db.py, search_engine.py)
  { col: "page_views", key: { created_at: 1 }, opts: {} },
  { col: "page_views", key: { day: 1 }, opts: {} },
  { col: "app_config", key: { key: 1 }, opts: {} },
  { col: "search_logs", key: { at: -1 }, opts: {} },
  { col: "search_logs", key: { norm: 1 }, opts: {} },

  // Support chat & tickets (db.py)
  { col: "chat_sessions", key: { id: 1 }, opts: { unique: true } },
  { col: "chat_sessions", key: { user_id: 1 }, opts: {} },
  { col: "chat_sessions", key: { capability_expires_at: 1 }, opts: {} },
  { col: "chat_sessions", key: { "customer.email": 1 }, opts: {} },
  { col: "chat_messages", key: { chat_id: 1, at: 1 }, opts: {} },
  { col: "support_tickets", key: { ticket_number: 1 }, opts: { unique: true } },
  { col: "support_tickets", key: { status: 1, created_at: -1 }, opts: {} },
  { col: "support_tickets", key: { email: 1 }, opts: {} },

  // Admin Studio, audit, refunds, compliance & CMS (db.py, image_pipeline.py)
  { col: "staff", key: { email: 1 }, opts: { unique: true } },
  { col: "staff", key: { id: 1 }, opts: { unique: true } },
  { col: "staff_sessions", key: { token_hash: 1 }, opts: { unique: true } },
  { col: "staff_sessions", key: { staff_id: 1 }, opts: {} },
  { col: "staff_sessions", key: { expires_at: 1 }, opts: { expireAfterSeconds: 0 } },
  { col: "staff_reset_tokens", key: { token_hash: 1 }, opts: {} },
  { col: "staff_reset_tokens", key: { expires_at: 1 }, opts: { expireAfterSeconds: 0 } },
  { col: "audit_logs", key: { seq: 1 }, opts: { unique: true } },
  { col: "audit_logs", key: { action: 1, seq: -1 }, opts: {} },
  { col: "audit_logs", key: { actor_email: 1 }, opts: {} },
  { col: "refunds", key: { id: 1 }, opts: { unique: true } },
  { col: "refunds", key: { order_number: 1 }, opts: {} },
  { col: "refunds", key: { status: 1, created_at: -1 }, opts: {} },
  { col: "refunds", key: { provider_refund_id: 1 }, opts: {} },
  { col: "grievances", key: { id: 1 }, opts: { unique: true } },
  { col: "compliance_documents", key: { id: 1 }, opts: { unique: true } },
  { col: "faqs", key: { id: 1 }, opts: { unique: true } },
  { col: "legal_pages", key: { slug: 1 }, opts: { unique: true } },
  { col: "product_images", key: { id: 1 }, opts: { unique: true } },
  { col: "product_images", key: { sha256: 1 }, opts: {} },
  { col: "product_images", key: { status: 1, queued_at: 1 }, opts: {} },
  { col: "product_images", key: { product_slugs: 1 }, opts: {} },

  // SEO Growth & GSC (seo_growth.py)
  { col: "seo_index", key: { slug: 1 }, opts: { unique: true } },
  { col: "seo_article_index", key: { slug: 1 }, opts: { unique: true } },
  { col: "seo_product_health", key: { slug: 1 }, opts: { unique: true } },
  { col: "seo_alerts", key: { key: 1, resolved_at: 1 }, opts: {} },
  { col: "seo_suggestions", key: { status: 1, created_at: -1 }, opts: {} },
  { col: "seo_sync_log", key: { started_at: -1 }, opts: {} },
  { col: "geo_observations", key: { platform: 1, observed_at: -1 }, opts: {} },
  { col: "gsc_daily", key: { property: 1, date: 1 }, opts: { unique: true } },
  { col: "oauth_states", key: { state_hash: 1 }, opts: { unique: true } },
]);

let sharedState = null;

async function ensureCollectionsAndIndexes(db) {
  const existing = new Set(
    (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
  );
  for (const name of COLLECTIONS) {
    if (!existing.has(name)) {
      try {
        await db.createCollection(name);
      } catch (err) {
        if (err && err.codeName !== "NamespaceExists") throw err;
      }
    }
  }
  for (const spec of INDEX_SPECS) {
    await db.collection(spec.col).createIndex(spec.key, spec.opts || {});
  }
}

async function detectReplicaSetTransactions(db) {
  try {
    const info = await db.command({ hello: 1 });
    return Boolean(info && (info.setName || info.msg === "isdbgrid"));
  } catch {
    return false;
  }
}

/**
 * Extract explicit database name from a MongoDB URI path (empty if omitted).
 */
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

/**
 * Fail closed if APP_ENV, DB_NAME, and MONGO_URL URI path disagree or risk cross-env writes.
 */
function validateDatabaseTarget(config) {
  const env = String(config?.appEnv || "").toLowerCase();
  const dbName = String(config?.dbName || "").trim();
  const uriDb = extractUriDbName(config?.mongoUrl || "");

  if (env === "test") {
    if (dbName !== "aaharnest_test") {
      throw new Error(
        `Refusing MongoDB connection when APP_ENV=test to non-test database ${JSON.stringify(dbName)}; only "aaharnest_test" is permitted.`
      );
    }
    if (uriDb && uriDb !== "aaharnest_test") {
      throw new Error(
        `Refusing MongoDB connection when APP_ENV=test with URI database ${JSON.stringify(uriDb)}; only "aaharnest_test" is permitted.`
      );
    }
    return;
  }

  if (env === "staging") {
    if (dbName !== "aaharnest_staging") {
      throw new Error(
        `Refusing MongoDB connection when APP_ENV=staging to ${JSON.stringify(dbName)}; only "aaharnest_staging" is permitted.`
      );
    }
    if (uriDb && uriDb !== "aaharnest_staging") {
      throw new Error(
        `Refusing MongoDB connection when APP_ENV=staging with URI database ${JSON.stringify(uriDb)}; only "aaharnest_staging" is permitted.`
      );
    }
    return;
  }

  if (env === "production") {
    const lowerDb = dbName.toLowerCase();
    const lowerUri = uriDb.toLowerCase();
    if (!lowerDb || lowerDb === "aaharnest_staging" || lowerDb === "aaharnest_test" || lowerDb.includes("staging") || lowerDb.includes("test")) {
      throw new Error(
        `Refusing MongoDB connection when APP_ENV=production to non-production database ${JSON.stringify(dbName)}.`
      );
    }
    if (lowerUri && (lowerUri === "aaharnest_staging" || lowerUri === "aaharnest_test" || lowerUri.includes("staging") || lowerUri.includes("test"))) {
      throw new Error(
        `Refusing MongoDB connection when APP_ENV=production with non-production URI database ${JSON.stringify(uriDb)}.`
      );
    }
  }
}

/**
 * Initialize and return the singleton MongoDB connection handle.
 */
async function connectMongo(config) {
  validateDatabaseTarget(config);
  if (sharedState && sharedState.connected) {
    if (sharedState.dbName !== config.dbName) {
      throw new Error(
        `Refusing to reuse existing MongoDB connection for ${JSON.stringify(sharedState.dbName)} when ${JSON.stringify(config.dbName)} was requested.`
      );
    }
    return sharedState;
  }
  if (!config.mongoUrl) {
    throw new Error("MONGO_URL is not configured. Refusing to fall back to in-memory storage.");
  }

  const client = new MongoClient(config.mongoUrl, {
    serverSelectionTimeoutMS: config.mongoTimeoutMs,
    connectTimeoutMS: config.mongoTimeoutMs,
    maxPoolSize: config.mongoMaxPoolSize,
    minPoolSize: config.mongoMinPoolSize,
    retryWrites: true,
    retryReads: true,
  });

  client.on("serverDescriptionChanged", () => {});
  client.on("error", (err) => {
    console.error("[AaharNest MongoDB client error]", err.message);
  });

  await client.connect();
  const db = client.db(config.dbName);
  if (db.databaseName !== config.dbName) {
    await client.close().catch(() => {});
    throw new Error(
      `Refusing MongoDB connection: resolved database ${JSON.stringify(db.databaseName)} does not match configured ${JSON.stringify(config.dbName)}.`
    );
  }
  await db.command({ ping: 1 });
  const supportsTransactions = await detectReplicaSetTransactions(db);
  await ensureCollectionsAndIndexes(db);

  const handle = {
    client,
    db,
    dbName: config.dbName,
    supportsTransactions,
    connected: true,
    collection(name) {
      return db.collection(name);
    },
    async ping() {
      await db.command({ ping: 1 });
      return true;
    },
    async close() {
      if (this.connected) {
        this.connected = false;
        await client.close();
        if (sharedState === this) sharedState = null;
      }
    },
  };

  sharedState = handle;
  return handle;
}

function getMongo() {
  return sharedState;
}

async function closeMongo() {
  if (sharedState) {
    await sharedState.close();
  }
}

module.exports = {
  COLLECTIONS,
  INDEX_SPECS,
  extractUriDbName,
  validateDatabaseTarget,
  ensureCollectionsAndIndexes,
  detectReplicaSetTransactions,
  connectMongo,
  getMongo,
  closeMongo,
};
