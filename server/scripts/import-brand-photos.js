#!/usr/bin/env node
/**
 * Idempotent P0 Branded Product Photography Importer (Node.js + Sharp).
 *
 * Imports the 112 original branded WebP images from `backend/assets/brand_photos/`
 * into configured STORAGE_LOCAL_ROOT, registers published `product_images` records
 * (source "brand-photo-2026", slot 0), preserves legacy `/api/media/*` references
 * inside `products.legacy_images` and `legacy_image_refs`, rebuilds responsive
 * `products.image` / `images` / `image_set`, and remaps the 15 category tiles +
 * active `aaharnest-launch-offer` campaign banner.
 *
 * Modes:
 *   --dry-run   (default) Validates files & DB state without modifying disk or MongoDB.
 *   --apply     Creates backups + manifest, generates verified derivatives, updates MongoDB.
 *   --rollback  Restores `legacy_images` & `legacy_image_refs` back onto live documents.
 *
 * Safety: Never runs against production (`APP_ENV=production` or `DB_NAME=aaharnest`).
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { loadConfig, ROOT_DIR } = require("../config/env");
const { connectMongo, closeMongo } = require("../db");
const { safeJoinWithin } = require("../security/upload");
const {
  EXPECTED_TEST_DB,
  buildValidatedTestConfig,
  verifyAuthenticatedTestConnection,
} = require("../tests/helpers/test-db-safety");
const {
  sha256Buffer,
  computeDhash,
  inspectImage,
  renderDerivatives,
  verifyExistingDerivativesOnDisk,
  rebuildGallery,
} = require("../services/image-pipeline");

const SOURCE_TAG = "brand-photo-2026";
const BRAND_PHOTOS_DIR = path.join(ROOT_DIR, "backend", "assets", "brand_photos");
const GENERATED_TSV = path.join(BRAND_PHOTOS_DIR, "generated.tsv");

const CATEGORY_TO_PRIMARY_SLUG = Object.freeze({
  "organic-millets-grains": "organic-foxtail-millet",
  "organic-pulses-dals": "organic-moong-dal",
  "organic-super-seeds": "organic-chia-seeds",
  "organic-spices": "organic-turmeric-powder",
  "cold-pressed-oils": "cold-pressed-mustard-oil",
  "natural-sweeteners": "organic-jaggery-powder",
  "organic-tea": "organic-green-tea",
  "organic-nuts": "organic-almonds",
  "organic-flours": "organic-ragi-flour",
  "organic-breakfast": "organic-rolled-oats",
  "healthy-snacks": "organic-ragi-cookies",
  "coconut-products": "organic-desiccated-coconut",
  "masala-blends": "organic-garam-masala",
  "wellness-foods": "organic-moringa-powder",
  combos: "millet-starter-box",
});

function deterministicRecId(slug) {
  return crypto.createHash("md5").update(`${SOURCE_TAG}:${slug}`).digest("hex");
}

function readGeneratedRows() {
  if (!fs.existsSync(GENERATED_TSV)) {
    throw new Error(`Missing source manifest: ${GENERATED_TSV}`);
  }
  const lines = fs
    .readFileSync(GENERATED_TSV, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.map((line) => {
    const [slug, genHash] = line.split("\t");
    return { slug: slug.trim(), genHash: (genHash || "").trim() };
  });
}

function assertSafeTargetDatabase(config, db) {
  const envName = String(config?.appEnv || "").trim().toLowerCase();
  const dbName = String(db?.databaseName || "").trim();
  const lowerDb = dbName.toLowerCase();

  if (envName === "production" || lowerDb === "aaharnest" || lowerDb.includes("prod")) {
    throw new Error(
      `Safety abort: refusing to run brand photo migration on production database (${dbName}, env=${envName}).`
    );
  }
  if (!["aaharnest_test", "aaharnest_staging"].includes(lowerDb)) {
    throw new Error(
      `Safety abort: unexpected database ${JSON.stringify(dbName)}; expected "aaharnest_test" or "aaharnest_staging".`
    );
  }
  if (envName === "test" && lowerDb !== EXPECTED_TEST_DB) {
    throw new Error(
      `Safety abort: unexpected database ${JSON.stringify(dbName)} for APP_ENV="test"; only "${EXPECTED_TEST_DB}" is permitted.`
    );
  }
  if (envName === "staging" && lowerDb !== "aaharnest_staging") {
    throw new Error(
      `Safety abort: unexpected database ${JSON.stringify(dbName)} for APP_ENV="staging"; only "aaharnest_staging" is permitted.`
    );
  }
}

async function ensureProductImageIndexes(db) {
  await db.collection("product_images").createIndex({ id: 1 }, { unique: true });
  await db.collection("product_images").createIndex({ sha256: 1 });
  await db.collection("product_images").createIndex({ product_slugs: 1 });
  await db.collection("product_images").createIndex({ status: 1, queued_at: 1 });
}

async function remapCategoriesAndCampaigns(db, dryRun) {
  const primaryProducts = (
    await db
      .collection("products")
      .find(
        { image_set: { $exists: true } },
        { projection: { _id: 0, slug: 1, legacy_images: 1, image: 1, image_set: 1, variant_primary: 1 } }
      )
      .toArray()
  ).filter((p) => Array.isArray(p.image_set) && p.image_set.length > 0 && p.image_set[0]);

  const old2new = new Map();
  const bySlug = new Map();
  for (const p of primaryProducts) {
    const squareUrl = p.image;
    const landscapeUrl = p.image_set?.[0]?.l1200_webp || p.image;
    if (squareUrl) {
      bySlug.set(p.slug, { squareUrl, landscapeUrl, imageSet: p.image_set?.[0] || null });
    }
    const oldImg = p.legacy_images?.image;
    if (oldImg && (!old2new.has(oldImg) || p.variant_primary !== false)) {
      old2new.set(oldImg, { squareUrl, landscapeUrl, imageSet: p.image_set?.[0] || null });
    }
  }

  const categoryResults = [];
  const cats = await db.collection("categories").find({}).toArray();
  for (const c of cats) {
    const refUrl = c.legacy_image_refs?.image || c.image;
    const mapped = old2new.get(refUrl) || bySlug.get(CATEGORY_TO_PRIMARY_SLUG[c.slug]);
    if (!mapped) continue;
    const prevRefs = c.legacy_image_refs || (c.image ? { image: c.image } : {});
    const changed = c.image !== mapped.squareUrl;
    categoryResults.push({
      slug: c.slug,
      old: prevRefs.image || c.image,
      new: mapped.squareUrl,
      changed,
    });
    if (!dryRun && (changed || !c.legacy_image_refs)) {
      await db.collection("categories").updateOne(
        { _id: c._id },
        {
          $set: {
            image: mapped.squareUrl,
            ...(mapped.imageSet ? { image_set: mapped.imageSet } : {}),
            legacy_image_refs: prevRefs,
            updated_at: new Date().toISOString(),
          },
        }
      );
    }
  }

  const campaignResults = [];
  const camps = await db.collection("campaigns").find({}).toArray();
  for (const camp of camps) {
    const refBanner = camp.legacy_image_refs?.banner_image || camp.banner_image;
    const fallbackSlug = camp.campaign_slug === "aaharnest-launch-offer" ? "organic-turmeric-powder" : null;
    const mapped = (refBanner && old2new.get(refBanner)) || (fallbackSlug && bySlug.get(fallbackSlug));
    if (!mapped || !camp.banner_image) continue;
    const prevRefs = camp.legacy_image_refs || { banner_image: camp.banner_image };
    const changed = camp.banner_image !== mapped.landscapeUrl;
    campaignResults.push({
      campaign_slug: camp.campaign_slug,
      old: prevRefs.banner_image || camp.banner_image,
      new: mapped.landscapeUrl,
      changed,
    });
    if (!dryRun && (changed || !camp.legacy_image_refs)) {
      await db.collection("campaigns").updateOne(
        { _id: camp._id },
        {
          $set: {
            banner_image: mapped.landscapeUrl,
            legacy_image_refs: prevRefs,
            updated_at: new Date().toISOString(),
          },
        }
      );
    }
  }

  return { categories: categoryResults, campaigns: campaignResults };
}

async function runBrandPhotoImport({
  db,
  dbState = null,
  config,
  env = null,
  storageRoot,
  mode = "dry-run",
  manifestOutPath = null,
}) {
  assertSafeTargetDatabase(config, db);
  const resolvedStorage = path.resolve(storageRoot || config.storageLocalRoot || path.join(ROOT_DIR, "server", "storage"));
  const rows = readGeneratedRows();
  const isDryRun = mode === "dry-run";

  // Enforce authenticated least-privilege proof on live test-database writes (--apply / --rollback)
  // while leaving mocked unit tests (where config.mongoUrl is empty) and staging runs unaffected.
  if (!isDryRun && String(config?.appEnv || "").toLowerCase() === "test" && config?.mongoUrl) {
    await verifyAuthenticatedTestConnection(dbState, { env: env || process.env, config });
  }

  if (mode === "rollback") {
    const restoredProducts = [];
    const prods = await db
      .collection("products")
      .find({ legacy_images: { $ne: null } }, { projection: { _id: 0, slug: 1, legacy_images: 1 } })
      .toArray();
    for (const p of prods) {
      await db.collection("product_images").updateMany(
        { source: SOURCE_TAG, product_slugs: p.slug },
        { $set: { published_version: null, status: "superseded", updated_at: new Date().toISOString() } }
      );
      const lg = p.legacy_images;
      await db.collection("products").updateOne(
        { slug: p.slug },
        {
          $set: {
            image: lg.image,
            images: lg.images,
            image_set: new Array((lg.images || []).length).fill(null),
            updated_at: new Date().toISOString(),
          },
        }
      );
      restoredProducts.push(p.slug);
    }
    const restoredCategories = [];
    for (const d of await db.collection("categories").find({ legacy_image_refs: { $ne: null } }).toArray()) {
      await db.collection("categories").updateOne(
        { _id: d._id },
        { $set: d.legacy_image_refs, $unset: { legacy_image_refs: "", image_set: "" } }
      );
      restoredCategories.push(d.slug);
    }
    const restoredCampaigns = [];
    for (const d of await db.collection("campaigns").find({ legacy_image_refs: { $ne: null } }).toArray()) {
      await db.collection("campaigns").updateOne(
        { _id: d._id },
        { $set: d.legacy_image_refs, $unset: { legacy_image_refs: "" } }
      );
      restoredCampaigns.push(d.campaign_slug);
    }
    return {
      mode: "rollback",
      db: db.databaseName,
      restoredProducts: restoredProducts.length,
      restoredCategories: restoredCategories.length,
      restoredCampaigns: restoredCampaigns.length,
    };
  }

  const backupProducts = await db
    .collection("products")
    .find({}, { projection: { _id: 0, slug: 1, name: 1, pack_size: 1, variant_group: 1, image: 1, images: 1, image_set: 1, legacy_images: 1 } })
    .sort({ slug: 1 })
    .toArray();
  const backupCategories = await db
    .collection("categories")
    .find({}, { projection: { _id: 0, slug: 1, name: 1, image: 1, legacy_image_refs: 1 } })
    .toArray();
  const backupCampaigns = await db
    .collection("campaigns")
    .find({}, { projection: { _id: 0, campaign_slug: 1, campaign_name: 1, banner_image: 1, legacy_image_refs: 1 } })
    .toArray();

  if (!isDryRun) {
    await ensureProductImageIndexes(db);
    const migDir = safeJoinWithin(resolvedStorage, "aaharnest", "private", "migrations");
    fs.mkdirSync(migDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupFile = path.join(migDir, `p0-backup-${db.databaseName}-${stamp}.json`);
    fs.writeFileSync(
      backupFile,
      JSON.stringify(
        {
          captured_at: new Date().toISOString(),
          db: db.databaseName,
          products: backupProducts,
          categories: backupCategories,
          campaigns: backupCampaigns,
        },
        null,
        2
      )
    );
  }

  const productBySlug = new Map(backupProducts.map((p) => [p.slug, p]));
  const manifestEntries = [];
  let createdCount = 0;
  let reusedCount = 0;
  let updatedProductCount = 0;
  const missingFiles = [];
  const missingProducts = [];

  for (const row of rows) {
    const { slug } = row;
    const prod = productBySlug.get(slug);
    if (!prod) {
      missingProducts.push(slug);
      continue;
    }

    const srcFile = path.join(BRAND_PHOTOS_DIR, `${slug}.webp`);
    if (!fs.existsSync(srcFile)) {
      missingFiles.push(srcFile);
      continue;
    }

    const rawBuf = fs.readFileSync(srcFile);
    const sourceSha = sha256Buffer(rawBuf);
    const oldImage = prod.legacy_images?.image || prod.image;

    const recId = deterministicRecId(slug);
    const existing =
      (await db.collection("product_images").findOne(
        { source: SOURCE_TAG, product_slugs: slug, published_version: 1 },
        { projection: { _id: 0 } }
      )) ||
      (await db.collection("product_images").findOne(
        { id: recId, source: SOURCE_TAG },
        { projection: { _id: 0 } }
      ));

    const existingDerivs = existing?.versions?.[0]?.derivatives;
    const diskValid =
      existing &&
      existing.sha256 === sourceSha &&
      verifyExistingDerivativesOnDisk(resolvedStorage, existingDerivs);
    const alreadyPublished = Boolean(diskValid && existing.status === "published" && existing.published_version === 1);

    if (isDryRun) {
      const plannedRecId = existing?.id || recId;
      manifestEntries.push({
        slug,
        name: prod.name,
        pack_size: prod.pack_size || "",
        variant_group: prod.variant_group || slug,
        source_path: `backend/assets/brand_photos/${slug}.webp`,
        source_sha256: sourceSha,
        old_image: oldImage,
        new_image: alreadyPublished
          ? existingDerivs["800_webp"]
          : `/api/files/aaharnest/img/${plannedRecId}/v1/800.webp`,
        action: alreadyPublished ? "reuse_existing" : "import_and_publish",
      });
      continue;
    }

    let derivatives = existingDerivs;
    let checks = null;
    const origPathParts = ["aaharnest", "private", "originals", `${recId}.webp`];
    const origAbs = safeJoinWithin(resolvedStorage, ...origPathParts);
    const deterministicDerivs = {
      "160_webp": `/api/files/aaharnest/img/${recId}/v1/160.webp`,
      "400_webp": `/api/files/aaharnest/img/${recId}/v1/400.webp`,
      "400_avif": `/api/files/aaharnest/img/${recId}/v1/400.avif`,
      "800_webp": `/api/files/aaharnest/img/${recId}/v1/800.webp`,
      "800_avif": `/api/files/aaharnest/img/${recId}/v1/800.avif`,
      "1200_webp": `/api/files/aaharnest/img/${recId}/v1/1200.webp`,
      "1200_jpg": `/api/files/aaharnest/img/${recId}/v1/1200.jpg`,
      "l1200_webp": `/api/files/aaharnest/img/${recId}/v1/l1200.webp`,
    };
    const diskReusable =
      fs.existsSync(origAbs) &&
      sha256Buffer(fs.readFileSync(origAbs)) === sourceSha &&
      verifyExistingDerivativesOnDisk(resolvedStorage, deterministicDerivs);

    if (alreadyPublished) {
      reusedCount += 1;
    } else if (diskValid) {
      const ts = new Date().toISOString();
      await db.collection("product_images").updateOne(
        { id: recId },
        { $set: { status: "published", published_version: 1, updated_at: ts } }
      );
      createdCount += 1;
    } else {
      const q = await inspectImage(rawBuf);
      const dhash = await computeDhash(rawBuf);
      if (diskReusable) {
        derivatives = deterministicDerivs;
      } else {
        fs.mkdirSync(path.dirname(origAbs), { recursive: true });
        fs.writeFileSync(origAbs, rawBuf);

        const rendered = await renderDerivatives({
          sourceBuf: rawBuf,
          storageRoot: resolvedStorage,
          recId,
          version: 1,
          watermarkCfg: null, // branding is printed directly on the product packaging
        });
        derivatives = rendered.derivatives;
        checks = rendered.checks;
      }

      const ts = new Date().toISOString();
      await db.collection("product_images").updateMany(
        { product_slugs: slug, slot: 0, published_version: { $ne: null }, id: { $ne: recId } },
        { $set: { published_version: null, status: "superseded", updated_at: ts } }
      );

      const doc = {
        id: recId,
        product_slugs: [slug],
        product_names: [prod.name],
        slot: 0,
        source: SOURCE_TAG,
        source_url: `assets/brand_photos/${slug}.webp`,
        original_path: origPathParts.join("/"),
        sha256: sourceSha,
        dhash,
        original_meta: {
          width: q.width,
          height: q.height,
          bytes: rawBuf.length,
          format: "webp",
        },
        uploaded_by: "brand-photo-import",
        created_at: existing?.created_at || ts,
        updated_at: ts,
        status: "published",
        current_version: 1,
        published_version: 1,
        approved_by: "brand-photo-import",
        approved_at: ts,
        published_at: existing?.published_at || ts,
        enhancement: { mode: "original", version: "none" },
        flags: [],
        job: null,
        versions: [
          {
            n: 1,
            created_at: existing?.created_at || ts,
            kind: "original",
            enhancement_mode: "original",
            enhancement_version: "none",
            watermark_version: null,
            watermark: null,
            derivatives,
            quality: q,
            status: "approved",
          },
        ],
        history: [
          {
            at: ts,
            by: "brand-photo-import",
            action: "imported branded photo, verified & published",
          },
        ],
      };

      await db.collection("product_images").replaceOne({ id: recId }, doc, { upsert: true });
      createdCount += 1;
    }

    const beforeImg = prod.image;
    const rebuilt = await rebuildGallery(db, slug);
    if (rebuilt && rebuilt.image !== beforeImg) {
      updatedProductCount += 1;
    }

    manifestEntries.push({
      slug,
      name: prod.name,
      pack_size: prod.pack_size || "",
      variant_group: prod.variant_group || slug,
      rec_id: recId,
      source_path: `backend/assets/brand_photos/${slug}.webp`,
      source_sha256: sourceSha,
      old_image: oldImage,
      new_image: derivatives["800_webp"],
      derivatives,
      checks,
      status: rebuilt?.image === derivatives["800_webp"] ? "Verified" : "Gallery mismatch",
    });
  }

  const tileRemap = await remapCategoriesAndCampaigns(db, isDryRun);

  const summary = {
    mode,
    db: db.databaseName,
    app_env: config.appEnv,
    storage_root: resolvedStorage,
    source_rows: rows.length,
    missing_source_files: missingFiles,
    missing_products: missingProducts,
    imported_or_updated_records: createdCount,
    reused_idempotent_records: reusedCount,
    products_image_changed: updatedProductCount,
    categories_remapped: tileRemap.categories,
    campaigns_remapped: tileRemap.campaigns,
    verified_count: manifestEntries.filter((e) => (isDryRun ? true : e.status === "Verified")).length,
  };

  if (!isDryRun) {
    const migDir = safeJoinWithin(resolvedStorage, "aaharnest", "private", "migrations");
    const manifestPayload = {
      generated_at: new Date().toISOString(),
      summary,
      products: manifestEntries,
    };
    const defaultManifestPath = path.join(migDir, `p0-manifest-${db.databaseName}.json`);
    fs.writeFileSync(defaultManifestPath, JSON.stringify(manifestPayload, null, 2));
    if (manifestOutPath) {
      fs.mkdirSync(path.dirname(manifestOutPath), { recursive: true });
      fs.writeFileSync(manifestOutPath, JSON.stringify(manifestPayload, null, 2));
    }
  }

  return { summary, products: manifestEntries };
}

async function runBrandPhotoCli({
  argv = process.argv.slice(2),
  env = process.env,
  connect = connectMongo,
  close = closeMongo,
  importer = runBrandPhotoImport,
} = {}) {
  let mode = "dry-run";
  let targetTest = false;
  let manifestOutPath = null;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") mode = "apply";
    else if (a === "--rollback") mode = "rollback";
    else if (a === "--dry-run") mode = "dry-run";
    else if (a === "--test-db") targetTest = true;
    else if (a === "--manifest" && argv[i + 1]) {
      manifestOutPath = path.resolve(argv[i + 1]);
      i += 1;
    }
  }

  const config = targetTest
    ? buildValidatedTestConfig({ env }).config
    : loadConfig(env);

  const state = await connect(config);
  try {
    if (targetTest) {
      await verifyAuthenticatedTestConnection(state, { env, config });
    }
    console.log(
      `[import-brand-photos] mode=${mode} env=${config.appEnv} db=${state.db.databaseName} storage=${config.storageLocalRoot}`
    );
    const result = await importer({
      db: state.db,
      dbState: state,
      config,
      env,
      storageRoot: config.storageLocalRoot,
      mode,
      manifestOutPath,
    });
    console.log(JSON.stringify(result.summary || result, null, 2));
    return result;
  } finally {
    await close();
  }
}

if (require.main === module) {
  runBrandPhotoCli().catch((err) => {
    console.error(`[import-brand-photos] ERROR: ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  SOURCE_TAG,
  BRAND_PHOTOS_DIR,
  CATEGORY_TO_PRIMARY_SLUG,
  deterministicRecId,
  readGeneratedRows,
  assertSafeTargetDatabase,
  runBrandPhotoImport,
  runBrandPhotoCli,
};
