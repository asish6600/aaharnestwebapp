const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { createApp } = require("../app");
const { loadConfig, ROOT_DIR } = require("../config/env");
const { loadSeedData } = require("../migrations/seed");
const { createRateLimiterStore } = require("../security/rate-limit");
const { createMockState } = require("./helpers/mock-db");

async function startQaServer({ dbState } = {}) {
  const config = loadConfig({ APP_ENV: "test", TRUSTED_PROXY_HOPS: "0" });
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
