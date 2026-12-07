const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createApp } = require("../app");
const { loadConfig, ROOT_DIR } = require("../config/env");
const { loadSeedData } = require("../migrations/seed");
const { createRateLimiterStore } = require("../security/rate-limit");
const { createMockState } = require("./helpers/mock-db");
const { computeDhash, hammingHex64, inspectImage, applyClassicEnhancement } = require("../services/image-pipeline");
const { runBrandPhotoImport, assertSafeTargetDatabase } = require("../scripts/import-brand-photos");

async function startQaServer({ dbState, configOverrides = {} } = {}) {
  const config = loadConfig({ APP_ENV: "test", TRUSTED_PROXY_HOPS: "0", ...configOverrides });
  const app = createApp({
    config,
    getDbState: () => dbState,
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

test("QA-01 regression: indian-breakfast-ideas points to dish-idli.webp and legacy DB path normalizes on read", async () => {
  const seed = loadSeedData();
  const breakfast = (seed.articles || []).find((a) => a.slug === "indian-breakfast-ideas");
  assert.ok(breakfast);
  assert.equal(breakfast.image, "/images/dish-idli.webp");

  const state = await createMockState();
  await state.db.collection("articles").updateOne(
    { slug: "indian-breakfast-ideas" },
    { $set: { image: "/images/hero-idli.webp" } }
  );

  const srv = await startQaServer({ dbState: state });
  try {
    const listRes = await fetch(`${srv.baseUrl}/api/articles`);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    const row = (listJson.articles || []).find((a) => a.slug === "indian-breakfast-ideas");
    assert.equal(row.image, "/images/dish-idli.webp");

    const detailRes = await fetch(`${srv.baseUrl}/api/articles/indian-breakfast-ideas`);
    assert.equal(detailRes.status, 200);
    const detailJson = await detailRes.json();
    assert.equal(detailJson.article.image, "/images/dish-idli.webp");
  } finally {
    await srv.close();
  }
});

test("QA-01/QA-02 regression: existing assets & WebP media return 200, missing assets return 404, SPA routes serve index.html", async () => {
  const state = await createMockState();
  const srv = await startQaServer({ dbState: state });
  const sampleHash = "d5db94b6f2600dd5e916b0dfb69a2fab2773fa851a58d1b050ec00655ed81534";

  try {
    // Existing /api/media original + 400w/800w WebP variants
    const origMedia = await fetch(`${srv.baseUrl}/api/media/${sampleHash}.jpeg`);
    assert.equal(origMedia.status, 200);
    assert.match(origMedia.headers.get("content-type") || "", /^image\/jpeg/);
    await origMedia.body?.cancel();

    const w400 = await fetch(`${srv.baseUrl}/api/media/${sampleHash}-400.webp`);
    assert.equal(w400.status, 200);
    assert.match(w400.headers.get("content-type") || "", /^image\/webp/);
    await w400.body?.cancel();

    const w800 = await fetch(`${srv.baseUrl}/api/media/${sampleHash}-800.webp`);
    assert.equal(w800.status, 200);
    assert.match(w800.headers.get("content-type") || "", /^image\/webp/);
    await w800.body?.cancel();

    // Missing /api/media/* returns 404
    const missingMedia = await fetch(`${srv.baseUrl}/api/media/${"0".repeat(64)}.jpeg`);
    assert.equal(missingMedia.status, 404);
    await missingMedia.body?.cancel();
    const badMedia = await fetch(`${srv.baseUrl}/api/media/not-a-valid-hash.jpeg`);
    assert.equal(badMedia.status, 404);
    await badMedia.body?.cancel();

    // Missing /images/* & /static/* MUST return 404 (never index.html)
    for (const missingPath of [
      "/images/hero-idli.webp",
      "/images/nonexistent-qa-check.webp",
      "/static/js/missing-chunk.js",
      "/brand/missing-logo.png",
    ]) {
      const r = await fetch(`${srv.baseUrl}${missingPath}`);
      assert.equal(r.status, 404, `${missingPath} must return 404`);
      assert.doesNotMatch(r.headers.get("content-type") || "", /text\/html/i);
      await r.body?.cancel();
    }

    // Existing built assets and SPA routes (when build/ is present)
    const buildExists = fs.existsSync(path.join(ROOT_DIR, "frontend", "build", "index.html"));
    if (buildExists) {
      const idliImg = await fetch(`${srv.baseUrl}/images/dish-idli.webp`);
      assert.equal(idliImg.status, 200);
      assert.match(idliImg.headers.get("content-type") || "", /^image\/webp/);
      await idliImg.body?.cancel();

      for (const spaRoute of ["/en", "/en/shop", "/en/articles/indian-breakfast-ideas"]) {
        const spa = await fetch(`${srv.baseUrl}${spaRoute}`);
        assert.equal(spa.status, 200, `${spaRoute} must serve SPA`);
        assert.match(spa.headers.get("content-type") || "", /text\/html/i);
        await spa.body?.cancel();
      }
    }
  } finally {
    await srv.close();
  }
});

test("P0 safety guard rejects production database or APP_ENV=production", () => {
  assert.throws(
    () => assertSafeTargetDatabase({ appEnv: "production" }, { databaseName: "aaharnest_staging" }),
    /production/i
  );
  assert.throws(
    () => assertSafeTargetDatabase({ appEnv: "staging" }, { databaseName: "aaharnest" }),
    /production/i
  );
  assert.throws(
    () => assertSafeTargetDatabase({ appEnv: "test" }, { databaseName: "random_db" }),
    /unexpected database/i
  );
});

test("P0 brand photo assets integrity: 112 brand_photos/*.webp, 15 mobile category tiles, and 121 legacy JPEGs intact", async () => {
  const generatedPath = path.join(ROOT_DIR, "backend", "assets", "brand_photos", "generated.tsv");
  const rows = fs
    .readFileSync(generatedPath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  assert.equal(rows.length, 112);

  for (const row of rows) {
    const [slug] = row.split("\t");
    const file = path.join(ROOT_DIR, "backend", "assets", "brand_photos", `${slug}.webp`);
    assert.ok(fs.existsSync(file), `Missing brand photo for ${slug}`);
    const stat = fs.statSync(file);
    assert.ok(stat.size > 5000, `Suspiciously small image for ${slug}: ${stat.size}`);
  }

  const legacyJpegs = fs.readdirSync(path.join(ROOT_DIR, "backend", "assets", "media")).filter((f) => f.endsWith(".jpeg"));
  assert.equal(legacyJpegs.length, 121);
  const mobileTiles = fs.readdirSync(path.join(ROOT_DIR, "frontend", "public", "images", "m")).filter((f) => f.startsWith("cc_") && f.endsWith(".webp"));
  assert.equal(mobileTiles.length, 15);

  const sampleBuf = fs.readFileSync(path.join(ROOT_DIR, "backend", "assets", "brand_photos", "cold-pressed-sesame-oil.webp"));
  const info = await inspectImage(sampleBuf);
  assert.equal(info.width, 1024);
  assert.equal(info.height, 1024);
  const d1 = await computeDhash(sampleBuf);
  const enhanced = await applyClassicEnhancement(sampleBuf);
  const d2 = await computeDhash(enhanced);
  assert.ok(hammingHex64(d1, d2) <= 10, "Enhancement should preserve perceptual structure");
});

test("P0 brand photo importer populates 112 SKUs, 15 categories, banner, serves /api/files, is idempotent, and supports rollback", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "an-p0-assets-"));
  const state = await createMockState();
  state.db.databaseName = "aaharnest_test";
  const cfg = loadConfig({ APP_ENV: "test", STORAGE_LOCAL_ROOT: tempRoot, TRUSTED_PROXY_HOPS: "0" });

  try {
    const dry = await runBrandPhotoImport({ db: state.db, config: cfg, storageRoot: tempRoot, mode: "dry-run" });
    assert.equal(dry.summary.source_rows, 112);
    assert.equal(dry.summary.imported_or_updated_records, 0);
    assert.equal(dry.products.filter((x) => x.action === "import_and_publish").length, 112);
    assert.equal(dry.summary.missing_source_files.length, 0);
    assert.equal(dry.summary.missing_products.length, 0);
    assert.equal(await state.db.collection("product_images").countDocuments(), 0);

    const first = await runBrandPhotoImport({ db: state.db, config: cfg, storageRoot: tempRoot, mode: "apply" });
    assert.equal(first.summary.imported_or_updated_records, 112);
    assert.equal(first.summary.reused_idempotent_records, 0);
    assert.equal(first.summary.products_image_changed, 112);
    assert.equal(first.summary.verified_count, 112);
    assert.equal(first.summary.categories_remapped.length, 15);
    assert.equal(await state.db.collection("product_images").countDocuments({ status: "published", source: "brand-photo-2026" }), 112);

    // Every product has unique primary URL, non-empty image_set, and preserved legacy_images
    const allProds = await state.db.collection("products").find({}).toArray();
    const imgSet = new Set(allProds.map((p) => p.image));
    assert.equal(allProds.length, 112);
    assert.equal(imgSet.size, 112, "All 112 SKUs must resolve to distinct product images");
    for (const p of allProds) {
      assert.match(p.image, /^\/api\/files\/aaharnest\/img\/[a-f0-9]+\/v1\/800\.webp$/);
      assert.ok(p.legacy_images?.image, `${p.slug} must preserve legacy_images.image`);
      assert.ok(p.image_set?.[0]?.["160_webp"]);
      assert.ok(p.image_set?.[0]?.["400_webp"]);
      assert.ok(p.image_set?.[0]?.["800_webp"]);
      assert.ok(p.image_set?.[0]?.["1200_webp"]);
      assert.ok(p.image_set?.[0]?.["400_avif"]);
      assert.ok(p.image_set?.[0]?.["800_avif"]);
      assert.ok(p.image_set?.[0]?.["1200_jpg"]);
      assert.ok(p.image_set?.[0]?.["l1200_webp"]);
    }

    // Serve derivative + test search suggest + cart image_set over HTTP
    const srv = await startQaServer({ dbState: state, configOverrides: { STORAGE_LOCAL_ROOT: tempRoot } });
    try {
      const sesameRes = await fetch(`${srv.baseUrl}/api/products/cold-pressed-sesame-oil`);
      assert.equal(sesameRes.status, 200);
      const sesameJson = await sesameRes.json();
      assert.ok(sesameJson.product.image_set?.[0]?.["800_webp"]);

      const fileRes = await fetch(`${srv.baseUrl}${sesameJson.product.image_set[0]["400_avif"]}`);
      assert.equal(fileRes.status, 200);
      assert.match(fileRes.headers.get("content-type") || "", /^image\/avif/);
      await fileRes.body?.cancel();

      const suggestRes = await fetch(`${srv.baseUrl}/api/search/suggest?q=sesame`);
      assert.equal(suggestRes.status, 200);
      const suggestJson = await suggestRes.json();
      assert.ok(suggestJson.suggestions?.[0]?.image_set?.[0]?.["160_webp"]);
    } finally {
      await srv.close();
    }

    // Idempotent second run changes 0 records and reuses all 112
    const second = await runBrandPhotoImport({ db: state.db, config: cfg, storageRoot: tempRoot, mode: "apply" });
    assert.equal(second.summary.imported_or_updated_records, 0);
    assert.equal(second.summary.reused_idempotent_records, 112);
    assert.equal(second.summary.products_image_changed, 0);

    // Rollback restores legacy_images cleanly, then re-apply restores P0 branded state
    const rolled = await runBrandPhotoImport({ db: state.db, config: cfg, storageRoot: tempRoot, mode: "rollback" });
    assert.equal(rolled.restoredProducts, 112);
    const sesameRolled = await state.db.collection("products").findOne({ slug: "cold-pressed-sesame-oil" });
    assert.match(sesameRolled.image, /^\/api\/media\//);

    const reapplied = await runBrandPhotoImport({ db: state.db, config: cfg, storageRoot: tempRoot, mode: "apply" });
    assert.equal(reapplied.summary.products_image_changed, 112);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
