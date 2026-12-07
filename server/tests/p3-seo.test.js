const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { createApp } = require("../app");
const { loadConfig } = require("../config/env");
const { createRateLimiterStore } = require("../security/rate-limit");
const { createMockState } = require("./helpers/mock-db");
const { LANGS, DEFAULT_PROD_ORIGIN, normalizeOrigin } = require("../routes/seo-public");

async function startServer({ dbState, envOverrides = {} } = {}) {
  const config = loadConfig({
    APP_ENV: "test",
    TRUSTED_PROXY_HOPS: "0",
    MONGO_URL: "mongodb://127.0.0.1:27017/aaharnest_test",
    DB_NAME: "aaharnest_test",
    STUDIO_SECRET_KEY: "test_studio_secret_key_for_aes_gcm_32bytes",
    OTP_SECRET: "test_otp_secret_key_for_seo_suite_32bytes",
    WEBHOOK_CRON_SECRET: "test_webhook_cron_secret_key_32bytes",
    ...envOverrides,
  });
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

async function rawGet(baseUrl, urlPath) {
  const res = await fetch(`${baseUrl}${urlPath}`, { redirect: "manual" });
  const body = await res.text();
  return { status: res.status, headers: res.headers, body };
}

test("Robots routes protect dev/staging and expose strict production directives", async () => {
  const state = await createMockState();

  // 1. Development & staging block all crawlers and omit sitemap
  for (const envName of ["development", "staging"]) {
    const srv = await startServer({
      dbState: state,
      envOverrides: { APP_ENV: envName, APP_URL: "https://staging.aaharnest.com" },
    });
    try {
      for (const route of ["/robots.txt", "/api/robots.txt"]) {
        const res = await rawGet(srv.baseUrl, route);
        assert.equal(res.status, 200);
        assert.match(res.headers.get("content-type") || "", /text\/plain/);
        assert.equal(res.body, "User-agent: *\nDisallow: /\n");
        assert.doesNotMatch(res.body, /Sitemap:/i);
        assert.doesNotMatch(res.body, /staging\.aaharnest\.com/i);
      }
    } finally {
      await srv.close();
    }
  }

  // 2. Production uses configured APP_URL (or seo_studio.live_site_url), disallows private paths, matches /api/robots.txt
  const prodSrv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com/" },
  });
  try {
    const rootRobots = await rawGet(prodSrv.baseUrl, "/robots.txt");
    const apiRobots = await rawGet(prodSrv.baseUrl, "/api/robots.txt");
    assert.equal(rootRobots.status, 200);
    assert.equal(apiRobots.status, 200);
    assert.equal(rootRobots.body, apiRobots.body);
    for (const dis of [
      "Disallow: /studio",
      "Disallow: /*/admin",
      "Disallow: /*/account",
      "Disallow: /*/checkout",
      "Disallow: /*/cart",
      "Disallow: /*/auth",
      "Disallow: /*/order",
      "Disallow: /api/",
    ]) {
      assert.ok(rootRobots.body.includes(dis), `Missing ${dis}`);
    }
    assert.ok(rootRobots.body.includes("Sitemap: https://aaharnest.com/sitemap.xml"));

    // Configured custom site URL in seo_studio overrides APP_URL cleanly
    await state.db.collection("app_config").updateOne(
      { key: "seo_studio" },
      { $set: { key: "seo_studio", live_site_url: "https://shop.aaharnest.in/" } },
      { upsert: true }
    );
    const customRobots = await rawGet(prodSrv.baseUrl, "/robots.txt");
    assert.ok(customRobots.body.includes("Sitemap: https://shop.aaharnest.in/sitemap.xml"));
  } finally {
    await prodSrv.close();
  }
});

test("Staging & dev sitemaps return empty non-indexable XML without staging URLs", async () => {
  const state = await createMockState();
  for (const envName of ["development", "staging"]) {
    const srv = await startServer({
      dbState: state,
      envOverrides: { APP_ENV: envName, APP_URL: "https://staging.aaharnest.com" },
    });
    try {
      for (const route of ["/sitemap.xml", "/api/sitemap.xml"]) {
        const res = await rawGet(srv.baseUrl, route);
        assert.equal(res.status, 200);
        assert.match(res.headers.get("content-type") || "", /application\/xml/);
        assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
        assert.doesNotMatch(res.body, /<url>/);
        assert.doesNotMatch(res.body, /staging\.aaharnest\.com/i);
      }
    } finally {
      await srv.close();
    }
  }
});

test("Production XML sitemap includes canonical published baseline, reviewed hreflangs, and excludes drafts/noindex/non-canonical/private routes", async () => {
  const state = await createMockState();

  // Add edge-case records to test strict filtering & XML escaping
  for (const prod of [
    {
      slug: "draft-hidden-millet",
      name: "Draft Millet",
      status: "DRAFT",
      price: 100,
    },
    {
      slug: "noindex-product",
      name: "Hidden Special",
      status: "PUBLISHED",
      price: 100,
      seo: { noindex: true },
    },
    {
      slug: "no-route-variant",
      name: "No Route Variant",
      status: "PUBLISHED",
      price: 100,
      has_detail_route: false,
    },
    {
      slug: "non-canonical-variant",
      name: "Non-Canonical Variant",
      status: "PUBLISHED",
      price: 100,
      canonical_slug: "organic-ragi-flour",
    },
    {
      slug: " organic-ragi-flour ", // duplicate after trim should be deduplicated
      name: "Duplicate Ragi",
      status: "PUBLISHED",
      price: 100,
    },
    {
      slug: "reviewed-hindi-product&special",
      name: "Hindi Reviewed Staple",
      status: "PUBLISHED",
      price: 150,
      updated_at: "2026-12-05T10:00:00Z",
      i18n: {
        hi: { reviewed: true, name: "जैविक रागी", description: "शुद्ध रागी" },
        or: { reviewed: false, name: "Draft Odia", description: "Unreviewed" },
      },
    },
  ]) {
    await state.db.collection("products").insertOne(prod);
  }

  await state.db.collection("recipes").insertOne({
    slug: "draft-secret-pitha",
    title: "Draft Pitha",
    status: "DRAFT",
  });
  await state.db.collection("articles").insertOne({
    slug: "draft-hidden-article",
    title: "Draft Article",
    status: "DRAFT",
  });

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    const res = await rawGet(srv.baseUrl, "/sitemap.xml");
    const apiRes = await rawGet(srv.baseUrl, "/api/sitemap.xml");
    assert.equal(res.status, 200);
    assert.equal(apiRes.status, 200);
    assert.match(res.headers.get("content-type") || "", /application\/xml/);
    assert.equal(res.body, apiRes.body);

    const xml = res.body;
    const locs = Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g)).map((m) => m[1]);
    // Ensure zero duplicate <loc> entries
    assert.equal(locs.length, new Set(locs).size);

    // Exclusions
    for (const excluded of [
      "draft-hidden-millet",
      "noindex-product",
      "no-route-variant",
      "non-canonical-variant",
      "draft-secret-pitha",
      "draft-hidden-article",
      "/returns",
      "/auth",
      "/cart",
      "/checkout",
      "/account",
      "/admin",
      "/studio",
      "/order/",
    ]) {
      assert.ok(!locs.some((u) => u.includes(excluded)), `Excluded URL leaked into sitemap: ${excluded}`);
    }

    // Baseline inclusions: 112 seeded products + 1 reviewed hindi/en product (2 locs: en + hi)
    const productLocs = locs.filter((u) => /\/product\//.test(u));
    assert.equal(productLocs.length, 114);

    // 15 categories * 7 languages = 105
    const catLocs = locs.filter((u) => /\/categories\/.+/.test(u));
    assert.equal(catLocs.length, 15 * 7);

    // 34 published recipes (English-only unless reviewed)
    const recipeLocs = locs.filter((u) => /\/recipes\/.+/.test(u));
    assert.equal(recipeLocs.length, 34);

    // 15 published articles (English-only unless reviewed)
    const articleLocs = locs.filter((u) => /\/articles\/.+/.test(u));
    assert.equal(articleLocs.length, 15);

    // Canonical /refund-policy included across locales
    for (const lang of LANGS) {
      assert.ok(locs.includes(`https://aaharnest.com/${lang}/refund-policy`));
    }

    // Reviewed translation hreflang verification + XML escaping
    assert.ok(xml.includes("https://aaharnest.com/en/product/reviewed-hindi-product%26special"));
    assert.ok(xml.includes("https://aaharnest.com/hi/product/reviewed-hindi-product%26special"));
    assert.ok(!xml.includes("https://aaharnest.com/or/product/reviewed-hindi-product%26special"));
    assert.ok(xml.includes("<lastmod>2026-12-05</lastmod>"));

    // Categories have no updated_at in seed so must NOT get fabricated lastmod dates
    const firstCatIdx = xml.indexOf("<loc>https://aaharnest.com/en/categories/organic-millets-grains</loc>");
    const firstCatBlock = xml.slice(firstCatIdx, xml.indexOf("</url>", firstCatIdx));
    assert.ok(!firstCatBlock.includes("<lastmod>"));

    // /api/seo/product/:slug uses the same reviewed_langs metadata
    const seoRes = await rawGet(srv.baseUrl, "/api/seo/product/reviewed-hindi-product%26special?lang=hi");
    assert.equal(seoRes.status, 200);
    const seoJson = JSON.parse(seoRes.body);
    assert.deepEqual(seoJson.langs, ["en", "hi"]);
    assert.equal(seoJson.translation?.name, "जैविक रागी");
  } finally {
    await srv.close();
  }
});

test("ads.txt validates publisher ID strictly and handles /api/ads.txt consistently", async () => {
  const state = await createMockState();
  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    // 1. Unconfigured -> 404 empty (never invents publisher ID)
    const emptyRoot = await rawGet(srv.baseUrl, "/ads.txt");
    const emptyApi = await rawGet(srv.baseUrl, "/api/ads.txt");
    assert.equal(emptyRoot.status, 404);
    assert.equal(emptyApi.status, 404);
    assert.equal(emptyRoot.body, "");

    // 2. Placeholder zeroes rejected
    await state.db.collection("app_config").updateOne(
      { key: "site_integrations" },
      { $set: { key: "site_integrations", adsense_publisher_id: "ca-pub-0000000000000000" } },
      { upsert: true }
    );
    const zeroRoot = await rawGet(srv.baseUrl, "/ads.txt");
    assert.equal(zeroRoot.status, 404);

    // 3. Valid publisher ID configured -> valid ads.txt line
    await state.db.collection("app_config").updateOne(
      { key: "site_integrations" },
      { $set: { key: "site_integrations", adsense_publisher_id: "ca-pub-1234567890123456" } },
      { upsert: true }
    );
    const okRoot = await rawGet(srv.baseUrl, "/ads.txt");
    const okApi = await rawGet(srv.baseUrl, "/api/ads.txt");
    assert.equal(okRoot.status, 200);
    assert.equal(okApi.status, 200);
    assert.equal(okRoot.body, "google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\n");
    assert.equal(okApi.body, okRoot.body);
  } finally {
    await srv.close();
  }
});

test("X-Robots-Tag noindex headers, 301 legal redirects across all locales, and .xml/.txt precedence before static fallback", async () => {
  const state = await createMockState();
  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    // Private / transactional routes emit X-Robots-Tag: noindex, nofollow
    for (const priv of [
      "/studio",
      "/studio/growth-seo",
      "/en/auth",
      "/hi/cart",
      "/or/checkout",
      "/en/order/AN-1001",
      "/bn/account",
      "/en/admin",
    ]) {
      const res = await rawGet(srv.baseUrl, priv);
      assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow", `Missing X-Robots-Tag on ${priv}`);
    }

    // Search results get noindex, follow; regular shop stays indexable
    const searchRes = await rawGet(srv.baseUrl, "/en/shop?q=ragi");
    assert.equal(searchRes.headers.get("x-robots-tag"), "noindex, follow");
    const shopRes = await rawGet(srv.baseUrl, "/en/shop");
    assert.equal(shopRes.headers.get("x-robots-tag"), null);

    // Legal 301 redirects for every supported locale
    for (const lang of LANGS) {
      const redir = await rawGet(srv.baseUrl, `/${lang}/returns`);
      assert.equal(redir.status, 301, `Expected 301 on /${lang}/returns`);
      assert.equal(redir.headers.get("location"), `/${lang}/refund-policy`);
    }

    // Legal redirect preserves query string too
    const redirQs = await rawGet(srv.baseUrl, "/en/returns?ref=footer");
    assert.equal(redirQs.status, 301);
    assert.equal(redirQs.headers.get("location"), "/en/refund-policy?ref=footer");

    // Static asset filter still catches unknown .xml/.txt paths after our SEO routes
    const unknownXml = await rawGet(srv.baseUrl, "/unknown-file.xml");
    assert.equal(unknownXml.status, 404);

    // Built static robots.txt (Disallow: / on staging build) must NOT shadow dynamic production /robots.txt
    if (fs.existsSync(path.join(__dirname, "..", "..", "frontend", "build", "robots.txt"))) {
      const prodRobotsOverStatic = await rawGet(srv.baseUrl, "/robots.txt");
      assert.equal(prodRobotsOverStatic.status, 200);
      assert.ok(prodRobotsOverStatic.body.includes("Allow: /"));
      assert.ok(prodRobotsOverStatic.body.includes("Sitemap: https://aaharnest.com/sitemap.xml"));
    }
  } finally {
    await srv.close();
  }
});

test("Public recipe endpoints allow guest reads of published recipes while guarding drafts and saved-recipes", async () => {
  const state = await createMockState();
  await state.db.collection("recipes").insertOne({
    slug: "hidden-draft-pitha",
    title: "Hidden Draft Pitha",
    category: "Breakfast",
    status: "DRAFT",
    ingredients: ["ragi"],
    steps: ["mix"],
  });

  const srv = await startServer({ dbState: state });
  try {
    // Public recipe list returns only the 34 published recipes
    const listRes = await rawGet(srv.baseUrl, "/api/recipes");
    assert.equal(listRes.status, 200);
    const listData = JSON.parse(listRes.body);
    assert.equal(listData.recipes.length, 34);
    assert.ok(!listData.recipes.some((r) => r.slug === "hidden-draft-pitha"));

    // Public recipe detail returns published recipe and excludes unpublished drafts from related
    const detailRes = await rawGet(srv.baseUrl, "/api/recipes/chakuli-pitha");
    assert.equal(detailRes.status, 200);
    const detailData = JSON.parse(detailRes.body);
    assert.equal(detailData.recipe.slug, "chakuli-pitha");
    assert.ok(!(detailData.related || []).some((r) => r.slug === "hidden-draft-pitha"));

    // Draft recipe remains inaccessible publicly
    const draftRes = await rawGet(srv.baseUrl, "/api/recipes/hidden-draft-pitha");
    assert.equal(draftRes.status, 404);

    // Personal saved-recipes endpoints remain authenticated
    const savedGet = await rawGet(srv.baseUrl, "/api/me/saved-recipes");
    assert.equal(savedGet.status, 401);
    const savedPost = await fetch(`${srv.baseUrl}/api/me/saved-recipes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipe_slug: "chakuli-pitha" }),
    });
    assert.ok([401, 403].includes(savedPost.status));
  } finally {
    await srv.close();
  }
});

test("Frontend private pages, internal search, NotFound, recipes & refund links follow P0.1/P0.2 rules", () => {
  const read = (rel) => fs.readFileSync(path.join(__dirname, "..", "..", rel), "utf8");

  for (const page of [
    "frontend/src/pages/Auth.jsx",
    "frontend/src/pages/Cart.jsx",
    "frontend/src/pages/Checkout.jsx",
    "frontend/src/pages/OrderConfirmation.jsx",
    "frontend/src/pages/Account.jsx",
    "frontend/src/pages/Admin.jsx",
    "frontend/src/pages/Pages.jsx",
  ]) {
    assert.match(read(page), /noindex:\s*true/, `${page} must pass noindex: true`);
  }

  assert.match(read("frontend/src/pages/Shop.jsx"), /noindex:\s*hasSearchQuery \? "follow" : false/);
  assert.match(read("frontend/src/components/common.jsx"), /noindex === "follow" \? "noindex, follow" : noindex \? "noindex, nofollow"/);
  assert.doesNotMatch(read("frontend/src/App.js"), /<RequireAuth><RecipeDetail/);
  assert.match(read("frontend/src/App.js"), /<Route path="returns" element=\{<ReturnsRedirect \/>\} \/>/);
  assert.doesNotMatch(read("frontend/src/components/Footer.jsx"), /"\/returns"/);
  assert.match(read("frontend/src/components/Footer.jsx"), /"\/refund-policy"/);
});

test("M1: Public recipe & article endpoints strip updated_by and admin_managed while preserving DB docs and public fields", async () => {
  const state = await createMockState();

  await state.db.collection("recipes").insertOne({
    slug: "cms-managed-ragi-laddu",
    title: "CMS Managed Ragi Laddu",
    summary: "Roasted ragi laddu with jaggery.",
    category: "Snacks",
    status: "PUBLISHED",
    image: "/images/recipes/ragi.webp",
    ingredients: ["1 cup ragi flour", "1/2 cup jaggery"],
    steps: ["Roast flour", "Mix jaggery and shape"],
    updated_by: "internal-staff@example.com",
    admin_managed: true,
  });

  await state.db.collection("recipes").insertOne({
    slug: "cms-draft-secret-recipe",
    title: "CMS Draft Secret Recipe",
    category: "Snacks",
    status: "DRAFT",
    updated_by: "internal-staff@example.com",
    admin_managed: true,
  });

  await state.db.collection("articles").insertOne({
    slug: "cms-managed-millet-guide",
    title: "CMS Managed Millet Guide",
    summary: "Guide to everyday Odisha millets.",
    seo_title: "Millet Guide | AaharNest",
    seo_description: "Learn about Odisha millets.",
    category: "Nutrition",
    status: "PUBLISHED",
    image: "/images/dish-idli.webp",
    sections: [{ type: "p", text: "Whole grain millets from Odisha." }],
    updated_by: "internal-staff@example.com",
    admin_managed: true,
  });

  const srv = await startServer({ dbState: state });
  try {
    // 1. Public GET /api/recipes strips administrative fields and keeps content
    const recListRes = await rawGet(srv.baseUrl, "/api/recipes");
    assert.equal(recListRes.status, 200);
    const recList = JSON.parse(recListRes.body).recipes;
    const cmsRecItem = recList.find((r) => r.slug === "cms-managed-ragi-laddu");
    assert.ok(cmsRecItem);
    assert.equal(cmsRecItem.title, "CMS Managed Ragi Laddu");
    assert.equal("updated_by" in cmsRecItem, false);
    assert.equal("admin_managed" in cmsRecItem, false);
    assert.ok(!recList.some((r) => r.slug === "cms-draft-secret-recipe"));

    // 2. Public GET /api/recipes/:slug strips administrative fields and keeps content
    const recDetailRes = await rawGet(srv.baseUrl, "/api/recipes/cms-managed-ragi-laddu");
    assert.equal(recDetailRes.status, 200);
    const recDetail = JSON.parse(recDetailRes.body);
    assert.equal(recDetail.recipe.summary, "Roasted ragi laddu with jaggery.");
    assert.equal("updated_by" in recDetail.recipe, false);
    assert.equal("admin_managed" in recDetail.recipe, false);

    // Draft stays 404
    const draftRecRes = await rawGet(srv.baseUrl, "/api/recipes/cms-draft-secret-recipe");
    assert.equal(draftRecRes.status, 404);

    // 3. Public GET /api/articles and /api/articles/:slug strip administrative fields and keep SEO/content
    const artListRes = await rawGet(srv.baseUrl, "/api/articles");
    assert.equal(artListRes.status, 200);
    const artList = JSON.parse(artListRes.body).articles;
    const cmsArtItem = artList.find((a) => a.slug === "cms-managed-millet-guide");
    assert.ok(cmsArtItem);
    assert.equal(cmsArtItem.seo_title, "Millet Guide | AaharNest");
    assert.equal("updated_by" in cmsArtItem, false);
    assert.equal("admin_managed" in cmsArtItem, false);

    const artDetailRes = await rawGet(srv.baseUrl, "/api/articles/cms-managed-millet-guide");
    assert.equal(artDetailRes.status, 200);
    const artDetail = JSON.parse(artDetailRes.body);
    assert.equal(artDetail.article.seo_description, "Learn about Odisha millets.");
    assert.equal("updated_by" in artDetail.article, false);
    assert.equal("admin_managed" in artDetail.article, false);

    // 4. Stored MongoDB documents retain administrative fields intact
    const storedRec = await state.db.collection("recipes").findOne({ slug: "cms-managed-ragi-laddu" });
    const storedArt = await state.db.collection("articles").findOne({ slug: "cms-managed-millet-guide" });
    assert.equal(storedRec.updated_by, "internal-staff@example.com");
    assert.equal(storedRec.admin_managed, true);
    assert.equal(storedArt.updated_by, "internal-staff@example.com");
    assert.equal(storedArt.admin_managed, true);
  } finally {
    await srv.close();
  }
});

test("L1: normalizeOrigin strips path/query/trailing slashes, rejects invalid/credential/unsupported schemes, and ignores request Host", async () => {
  assert.equal(normalizeOrigin("https://aaharnest.com/shop"), "https://aaharnest.com");
  assert.equal(normalizeOrigin("https://aaharnest.com/"), "https://aaharnest.com");
  assert.equal(normalizeOrigin("https://aaharnest.com?source=admin"), "https://aaharnest.com");
  assert.equal(normalizeOrigin("http://shop.aaharnest.com:8080/a/b?x=1#top"), "http://shop.aaharnest.com:8080");

  for (const bad of [
    "",
    "aaharnest.com",
    "ftp://aaharnest.com",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://user:pass@aaharnest.com/shop",
    "https://user@aaharnest.com",
    "https://",
    "not a valid url",
  ]) {
    assert.equal(normalizeOrigin(bad), "", `Expected empty origin for ${JSON.stringify(bad)}`);
  }

  const state = await createMockState();
  await state.db.collection("app_config").updateOne(
    { key: "seo_studio" },
    { $set: { key: "seo_studio", live_site_url: "https://aaharnest.com/shop?source=admin" } },
    { upsert: true }
  );

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://fallback.aaharnest.com/ignored" },
  });
  try {
    // Path/query in configured live_site_url normalized cleanly; forged Host header ignored
    const robotsRes = await fetch(`${srv.baseUrl}/robots.txt`, {
      headers: { Host: "evil-attacker.example" },
    });
    const robotsBody = await robotsRes.text();
    assert.equal(robotsRes.status, 200);
    assert.ok(robotsBody.includes("Sitemap: https://aaharnest.com/sitemap.xml"));
    assert.ok(!robotsBody.includes("evil-attacker.example"));

    const sitemapRes = await fetch(`${srv.baseUrl}/sitemap.xml`, {
      headers: { Host: "evil-attacker.example" },
    });
    const sitemapBody = await sitemapRes.text();
    assert.equal(sitemapRes.status, 200);
    assert.ok(sitemapBody.includes("<loc>https://aaharnest.com/en/shop</loc>"));
    assert.ok(!sitemapBody.includes("https://aaharnest.com/shop/en"));
    assert.ok(!sitemapBody.includes("evil-attacker.example"));

    // Invalid live_site_url + invalid APP_URL safely falls back to DEFAULT_PROD_ORIGIN
    await state.db.collection("app_config").updateOne(
      { key: "seo_studio" },
      { $set: { key: "seo_studio", live_site_url: "https://user:secret@aaharnest.com/bad" } },
      { upsert: true }
    );
    const fallbackSrv = await startServer({
      dbState: state,
      envOverrides: { APP_ENV: "production", APP_URL: "ftp://invalid-scheme.example" },
    });
    try {
      const fbRobots = await rawGet(fallbackSrv.baseUrl, "/robots.txt");
      assert.ok(fbRobots.body.includes(`Sitemap: ${DEFAULT_PROD_ORIGIN}/sitemap.xml`));
      assert.ok(!fbRobots.body.includes("secret"));
      assert.ok(!fbRobots.body.includes("invalid-scheme"));
    } finally {
      await fallbackSrv.close();
    }
  } finally {
    await srv.close();
  }
});
