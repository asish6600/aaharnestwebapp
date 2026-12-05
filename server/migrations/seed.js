const fs = require("fs");
const path = require("path");
const { discountPct } = require("../catalog-logic");

const SEED_VERSION = "11";
const SEED_PATH = path.join(__dirname, "..", "seed-data.json");

function loadSeedData(seedPath = SEED_PATH) {
  const raw = fs.readFileSync(seedPath, "utf8");
  return JSON.parse(raw);
}

/**
 * Idempotently seed MongoDB from server/seed-data.json using $setOnInsert.
 * Never overwrites existing stock, sales_count, ratings, customer data, or
 * admin-managed records across restarts.
 */
async function seedDatabase(db, { seedPath = SEED_PATH, force = false } = {}) {
  const seed = loadSeedData(seedPath);
  const now = new Date().toISOString();

  const cfgCol = db.collection("app_config");
  const versionDoc = await cfgCol.findOne({ key: "catalog_seed_version" });
  const isFreshVersion = force || !versionDoc || versionDoc.value !== SEED_VERSION;

  const stats = {
    version: SEED_VERSION,
    skipped: false,
    categoriesInserted: 0,
    productsInserted: 0,
    campaignsInserted: 0,
    articlesInserted: 0,
    recipesInserted: 0,
    farmersInserted: 0,
  };

  async function upsertInsertOnly(collectionName, filter, doc) {
    const res = await db.collection(collectionName).updateOne(
      filter,
      { $setOnInsert: doc },
      { upsert: true }
    );
    return res.upsertedCount || 0;
  }

  for (const cat of seed.categories || []) {
    stats.categoriesInserted += await upsertInsertOnly(
      "categories",
      { slug: cat.slug },
      {
        ...cat,
        id: cat.id || cat.slug,
        status: cat.status || "PUBLISHED",
        created_at: cat.created_at || now,
      }
    );
  }

  if (isFreshVersion) {
    for (const camp of seed.campaigns || []) {
      const campDoc = { ...camp, campaign_id: camp.campaign_id || camp.campaign_slug, created_at: camp.created_at || now };
      if (campDoc.campaign_slug === "aaharnest-launch-offer" && !campDoc.start_at) {
        campDoc.start_at = now;
        campDoc.end_at = new Date(Date.now() + 21 * 86400 * 1000).toISOString();
      }
      stats.campaignsInserted += await upsertInsertOnly(
        "campaigns",
        { campaign_slug: camp.campaign_slug },
        campDoc
      );
    }

    for (const prod of seed.products || []) {
      const mrp = Number(prod.mrp || 0);
      const price = Number(prod.price || 0);
      stats.productsInserted += await upsertInsertOnly(
        "products",
        { slug: prod.slug },
        {
          ...prod,
          id: prod.id || prod.slug,
          discount: prod.discount ?? discountPct(mrp, price),
          status: prod.status || "PUBLISHED",
          created_at: prod.created_at || now,
          updated_at: prod.updated_at || now,
        }
      );
    }
  }

  for (const art of seed.articles || []) {
    stats.articlesInserted += await upsertInsertOnly(
      "articles",
      { slug: art.slug },
      {
        ...art,
        id: art.id || art.slug,
        status: art.status || "PUBLISHED",
        created_at: art.created_at || now,
      }
    );
  }

  for (const rec of seed.recipes || []) {
    stats.recipesInserted += await upsertInsertOnly(
      "recipes",
      { slug: rec.slug },
      {
        ...rec,
        id: rec.id || rec.slug,
        status: rec.status || "PUBLISHED",
        date: rec.date || "9 October 2026",
        created_at: rec.created_at || now,
      }
    );
  }

  for (const farmer of seed.farmers || []) {
    const id = farmer.id || farmer.slug;
    stats.farmersInserted += await upsertInsertOnly(
      "farmer_stories",
      { id },
      {
        ...farmer,
        id,
        created_at: farmer.created_at || now,
      }
    );
  }

  // Default app_config entries ($setOnInsert so Studio settings are never overwritten)
  await upsertInsertOnly("app_config", { key: "featured_categories" }, {
    key: "featured_categories",
    value: ["organic-millets-grains", "organic-pulses-dals", "cold-pressed-oils"],
    updated_at: now,
  });

  await upsertInsertOnly("app_config", { key: "coins" }, {
    key: "coins",
    value: {
      enabled: true,
      earn_pct: 2.0,
      coin_value: 0.1,
      max_redeem_pct: 10.0,
      min_redeem: 10,
      expiry_days: 0,
      excluded_categories: [],
    },
    updated_at: now,
  });

  await upsertInsertOnly("app_config", { key: "site_integrations" }, {
    key: "site_integrations",
    ga4_measurement_id: null,
    adsense_publisher_id: null,
    search_console_verification: null,
    gtm_container_id: null,
    bing_verification: null,
    updated_at: null,
  });

  await cfgCol.updateOne(
    { key: "catalog_seed_version" },
    { $set: { key: "catalog_seed_version", value: SEED_VERSION, updated_at: now } },
    { upsert: true }
  );

  return stats;
}

module.exports = {
  SEED_VERSION,
  SEED_PATH,
  loadSeedData,
  seedDatabase,
};
