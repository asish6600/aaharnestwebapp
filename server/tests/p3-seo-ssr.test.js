const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { createApp } = require("../app");
const { loadConfig } = require("../config/env");
const { createRateLimiterStore } = require("../security/rate-limit");
const { createMockState } = require("./helpers/mock-db");
const { clearSeoHtmlCaches } = require("../services/seo-html");

const BUILD_DIR = path.resolve(__dirname, "../../frontend/build");

async function startServer({ dbState, envOverrides = {}, buildDir } = {}) {
  clearSeoHtmlCaches();
  const config = loadConfig({
    APP_ENV: "test",
    TRUSTED_PROXY_HOPS: "0",
    MONGO_URL: "mongodb://127.0.0.1:27017/aaharnest_test",
    DB_NAME: "aaharnest_test",
    STUDIO_SECRET_KEY: "test_studio_secret_key_for_aes_gcm_32bytes",
    ...envOverrides,
  });
  const app = createApp({
    config,
    getDbState: () => dbState,
    rateLimiter: createRateLimiterStore(),
    ...(buildDir ? { buildDir } : {}),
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

async function rawRequest(baseUrl, urlPath, { method = "GET", headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    redirect: "manual",
  });
  const body = await res.text();
  return { status: res.status, headers: res.headers, body };
}

function extractJsonLdBlocks(html) {
  const blocks = [];
  const re = /<script\s+type="application\/ld\+json"([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    blocks.push({
      attrs: m[1],
      raw: m[2],
      parsed: JSON.parse(m[2]),
    });
  }
  return blocks;
}

function countRegex(text, re) {
  const matches = text.match(re);
  return matches ? matches.length : 0;
}

test("Production build shell exists and supports SSR HTML metadata on / and /index.html", async () => {
  assert.ok(fs.existsSync(path.join(BUILD_DIR, "index.html")), "frontend/build/index.html must exist");
  const state = await createMockState();
  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    for (const target of ["/", "/index.html"]) {
      const res = await rawRequest(srv.baseUrl, target, {
        headers: {
          Host: "evil.attacker.example",
          "X-Forwarded-Host": "phishing.example",
        },
      });
      assert.equal(res.status, 200, `${target} should return 200`);
      assert.match(res.headers.get("content-type") || "", /text\/html/i);
      assert.equal(res.headers.get("cache-control"), "no-cache");
      assert.doesNotMatch(res.headers.get("x-robots-tag") || "", /noindex/i);

      assert.equal(countRegex(res.body, /<title>/gi), 1, "exactly one <title>");
      assert.equal(
        countRegex(res.body, /<meta\s+name="description"/gi),
        1,
        "exactly one meta description"
      );
      assert.equal(countRegex(res.body, /<link\s+rel="canonical"/gi), 1, "exactly one canonical link");
      assert.match(res.body, /<html\b[^>]*lang="en"/i);
      assert.match(res.body, /<title>[^<]*AaharNest[^<]*<\/title>/i);
      assert.match(res.body, /<link\s+rel="canonical"\s+href="https:\/\/aaharnest\.com\/en"\s*\/>/i);
      assert.match(res.body, /<meta\s+name="robots"\s+content="index, follow, max-image-preview:large"\s*\/>/i);
      assert.match(res.body, /<meta\s+property="og:locale"\s+content="en_IN"\s*\/>/i);
      assert.match(res.body, /<meta\s+name="twitter:card"\s+content="summary_large_image"\s*\/>/i);
      assert.doesNotMatch(res.body, /evil\.attacker\.example|phishing\.example|127\.0\.0\.1/i);

      const blocks = extractJsonLdBlocks(res.body);
      assert.ok(blocks.some((b) => b.parsed["@type"] === "Organization" && /data-ssr-seo-ld="1"/.test(b.attrs)));
    }
  } finally {
    await srv.close();
  }
});

test("Multilingual routes set html lang, og:locale, canonical, and per-document reviewed hreflang alternates", async () => {
  const state = await createMockState();
  await state.db.collection("products").updateOne(
    { slug: "ssr-i18n-turmeric" },
    {
      $set: {
        slug: "ssr-i18n-turmeric",
        name: "Kandhamal Haldi",
        category: "spices",
        description: "Single-origin turmeric.",
        price: 160,
        mrp: 190,
        stock: 20,
        status: "PUBLISHED",
        i18n: {
          hi: { reviewed: true, name: "कंधमाल हल्दी" },
          or: { reviewed: false, name: "Unreviewed draft" },
        },
      },
    },
    { upsert: true }
  );

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    // 1. Static /hi homepage emits all 7 supported locales
    const hiRes = await rawRequest(srv.baseUrl, "/hi");
    assert.equal(hiRes.status, 200);
    assert.match(hiRes.body, /<html\b[^>]*lang="hi"/i);
    assert.match(hiRes.body, /<meta\s+property="og:locale"\s+content="hi_IN"\s*\/>/i);
    assert.match(hiRes.body, /<link\s+rel="canonical"\s+href="https:\/\/aaharnest\.com\/hi"\s*\/>/i);
    for (const loc of ["en", "hi", "or", "bn", "gu", "ta", "te", "x-default"]) {
      assert.match(
        hiRes.body,
        new RegExp(`hreflang="${loc}"[^>]*data-seo-hreflang="1"`, "i"),
        `static page should emit hreflang ${loc}`
      );
    }

    // 2. Dynamic product emits hreflang ONLY for reviewed locales (en, hi) + x-default
    const prodHiRes = await rawRequest(srv.baseUrl, "/hi/product/ssr-i18n-turmeric");
    assert.equal(prodHiRes.status, 200);
    assert.match(prodHiRes.body, /<html\b[^>]*lang="hi"/i);
    assert.match(prodHiRes.body, /hreflang="hi"\s+href="https:\/\/aaharnest\.com\/hi\/product\/ssr-i18n-turmeric"/i);
    assert.match(prodHiRes.body, /hreflang="en"\s+href="https:\/\/aaharnest\.com\/en\/product\/ssr-i18n-turmeric"/i);
    assert.match(prodHiRes.body, /hreflang="x-default"\s+href="https:\/\/aaharnest\.com\/en\/product\/ssr-i18n-turmeric"/i);
    assert.doesNotMatch(prodHiRes.body, /hreflang="or"/i, "unreviewed i18n locale must not emit hreflang");

    // 3. Unreviewed locale view canonicalizes back to /en
    const prodOrRes = await rawRequest(srv.baseUrl, "/or/product/ssr-i18n-turmeric");
    assert.equal(prodOrRes.status, 200);
    assert.match(prodOrRes.body, /<html\b[^>]*lang="or"/i);
    assert.match(prodOrRes.body, /<meta\s+property="og:locale"\s+content="or_IN"\s*\/>/i);
    assert.match(
      prodOrRes.body,
      /<link\s+rel="canonical"\s+href="https:\/\/aaharnest\.com\/en\/product\/ssr-i18n-turmeric"\s*\/>/i
    );
  } finally {
    await srv.close();
  }
});

test("Product, category, recipe, and article SSR render live MongoDB metadata and JSON-LD", async () => {
  const state = await createMockState();
  await state.db.collection("categories").updateOne(
    { slug: "heritage-grains" },
    {
      $set: {
        slug: "heritage-grains",
        name: "Heritage Grains",
        note: "Stone-milled heirloom millets and rice.",
        image: "/images/cat-grains.webp",
        status: "PUBLISHED",
        seo: {
          seo_title: "Heritage Millets & Rice — AaharNest",
          meta_description: "Heirloom grains grown in Odisha.",
        },
      },
    },
    { upsert: true }
  );
  await state.db.collection("products").updateOne(
    { slug: "ssr-ragi-flour-500g" },
    {
      $set: {
        slug: "ssr-ragi-flour-500g",
        name: "Sprouted Ragi Flour",
        category: "heritage-grains",
        short_description: "Gently sprouted and stone-milled finger millet flour.",
        description: "Rich in natural calcium and iron.",
        image: "/images/products/ragi.webp",
        price: 185,
        mrp: 220,
        stock: 25,
        sku: "RAGI-500",
        status: "PUBLISHED",
        seo_title: "Sprouted Ragi Flour 500g — AaharNest",
        seo_description: "Stone-milled sprouted finger millet flour from Koraput.",
        seo_faqs: [
          { q: "Is this sprouted before milling?", a: "Yes, whole ragi is soaked, sprouted, and sun-dried." },
        ],
      },
    },
    { upsert: true }
  );
  await state.db.collection("recipes").updateOne(
    { slug: "koraput-ragi-malt" },
    {
      $set: {
        slug: "koraput-ragi-malt",
        title: "Koraput Ragi Malt",
        summary: "Warm roasted finger millet breakfast drink.",
        category: "breakfast",
        total: "25 mins",
        image: "/images/ragi-malt.webp",
        ingredients: ["3 tbsp Sprouted Ragi Flour", "2 cups water or milk"],
        status: "PUBLISHED",
        seo: {
          seo_title: "Koraput Ragi Malt Recipe — AaharNest Kitchen",
          meta_description: "Make traditional warm ragi malt in 25 minutes.",
        },
        updated_by: "internal-editor@aaharnest.local",
        admin_managed: true,
      },
    },
    { upsert: true }
  );
  await state.db.collection("articles").updateOne(
    { slug: "why-soak-millets" },
    {
      $set: {
        slug: "why-soak-millets",
        title: "Why Traditional Kitchens Soak Millets Overnight",
        summary: "Soaking reduces phytic acid and improves digestibility.",
        image: "/images/hero-idli.webp",
        status: "PUBLISHED",
        updated_at: "2026-11-10T10:00:00Z",
        seo_title: "Why Soak Millets Overnight — AaharNest Journal",
        seo_description: "Understand sprouting and soaking heritage grains.",
        updated_by: "internal-editor@aaharnest.local",
        admin_managed: true,
      },
    },
    { upsert: true }
  );

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    // 1. Product detail (Product + FAQPage + BreadcrumbList)
    const prodRes = await rawRequest(srv.baseUrl, "/en/product/ssr-ragi-flour-500g");
    assert.equal(prodRes.status, 200);
    assert.match(prodRes.body, /<title>Sprouted Ragi Flour 500g — AaharNest<\/title>/);
    assert.match(
      prodRes.body,
      /<meta\s+name="description"\s+content="Stone-milled sprouted finger millet flour from Koraput\."\s*\/>/
    );
    assert.match(prodRes.body, /<meta\s+property="og:type"\s+content="product"\s*\/>/);
    assert.match(
      prodRes.body,
      /<link\s+rel="canonical"\s+href="https:\/\/aaharnest\.com\/en\/product\/ssr-ragi-flour-500g"\s*\/>/
    );
    const prodBlocks = extractJsonLdBlocks(prodRes.body);
    const productLd = prodBlocks.find((b) => b.parsed["@type"] === "Product")?.parsed;
    assert.ok(productLd, "Product JSON-LD should be injected");
    assert.equal(productLd.name, "Sprouted Ragi Flour");
    assert.equal(productLd.offers["@type"], "Offer");
    assert.equal(productLd.offers.price, 185);
    assert.equal(productLd.offers.priceCurrency, "INR");
    assert.equal(productLd.offers.availability, "https://schema.org/InStock");
    assert.ok(prodBlocks.some((b) => b.parsed["@type"] === "FAQPage"));
    assert.ok(prodBlocks.some((b) => b.parsed["@type"] === "BreadcrumbList"));

    // 2. Category detail
    const catRes = await rawRequest(srv.baseUrl, "/en/categories/heritage-grains");
    assert.equal(catRes.status, 200);
    assert.match(catRes.body, /<title>Heritage Millets &amp; Rice — AaharNest<\/title>/);
    const catBlocks = extractJsonLdBlocks(catRes.body);
    assert.ok(catBlocks.some((b) => b.parsed["@type"] === "CollectionPage"));

    // 3. Recipe detail (and no admin metadata leak)
    const recRes = await rawRequest(srv.baseUrl, "/en/recipes/koraput-ragi-malt");
    assert.equal(recRes.status, 200);
    assert.match(recRes.body, /<title>Koraput Ragi Malt Recipe — AaharNest Kitchen<\/title>/);
    assert.doesNotMatch(recRes.body, /internal-editor@aaharnest\.local|admin_managed/i);
    const recBlocks = extractJsonLdBlocks(recRes.body);
    const recLd = recBlocks.find((b) => b.parsed["@type"] === "Recipe")?.parsed;
    assert.ok(recLd);
    assert.equal(recLd.totalTime, "25 mins");

    // 4. Article detail (plus hero-idli normalization & no admin metadata leak)
    const artRes = await rawRequest(srv.baseUrl, "/en/articles/why-soak-millets");
    assert.equal(artRes.status, 200);
    assert.match(artRes.body, /<title>Why Soak Millets Overnight — AaharNest Journal<\/title>/);
    assert.match(artRes.body, /dish-idli\.webp/);
    assert.doesNotMatch(artRes.body, /internal-editor@aaharnest\.local|admin_managed/i);
    const artBlocks = extractJsonLdBlocks(artRes.body);
    assert.ok(artBlocks.some((b) => b.parsed["@type"] === "Article"));
  } finally {
    await srv.close();
  }
});

test("Public static/legal/listing pages return 200 metadata, search queries noindex, and legal aliases return 301", async () => {
  const state = await createMockState();
  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    const pages = [
      ["/en/shop", "Shop · Organic Indian Food Products | AaharNest"],
      ["/en/categories", "Categories · AaharNest"],
      ["/en/recipes", "Authentic Odia Recipes · AaharNest"],
      ["/en/articles", "Articles · AaharNest"],
      ["/en/about", "About · AaharNest"],
      ["/en/odisha-heritage", "A Taste of Odisha · AaharNest"],
      ["/en/faq", "FAQ · AaharNest"],
      ["/en/grievance", "Grievance Redressal · AaharNest"],
      ["/en/privacy", "Privacy Policy · AaharNest"],
      ["/en/terms", "Terms &amp; Conditions · AaharNest"],
      ["/en/refund-policy", "Return &amp; Refund Policy · AaharNest"],
      ["/en/shipping", "Shipping &amp; Delivery Policy · AaharNest"],
      ["/en/cancellation", "Cancellation Policy · AaharNest"],
      ["/en/disclaimer", "Health &amp; Content Disclaimer · AaharNest"],
    ];
    for (const [route, expectedTitle] of pages) {
      const res = await rawRequest(srv.baseUrl, route);
      assert.equal(res.status, 200, `${route} should return 200`);
      assert.ok(res.body.includes(`<title>${expectedTitle}</title>`), `${route} should render ${expectedTitle}`);
      assert.match(res.body, /<meta\s+name="robots"\s+content="index, follow, max-image-preview:large"\s*\/>/);
      assert.equal(res.headers.get("cache-control"), "no-cache");
    }

    const searchRes = await rawRequest(srv.baseUrl, "/en/shop?q=ragi");
    assert.equal(searchRes.status, 200);
    assert.match(searchRes.headers.get("x-robots-tag") || "", /noindex/i);
    assert.match(searchRes.body, /<meta\s+name="robots"\s+content="noindex, follow"\s*\/>/);
    assert.equal(searchRes.headers.get("cache-control"), "no-store");

    const returnsRedirect = await rawRequest(srv.baseUrl, "/en/returns");
    assert.equal(returnsRedirect.status, 301);
    assert.equal(returnsRedirect.headers.get("location"), "/en/refund-policy");
  } finally {
    await srv.close();
  }
});

test("Genuine HTTP 404 for unknown/unpublished entities, invalid locales, and unknown SPA routes", async () => {
  const state = await createMockState();
  await state.db.collection("products").insertOne({
    slug: "unpublished-test-product",
    name: "Hidden Draft SKU",
    category: "heritage-grains",
    status: "DRAFT",
  });
  await state.db.collection("categories").insertOne({
    slug: "hidden-draft-category",
    name: "Hidden Draft Category",
    status: "DRAFT",
  });
  await state.db.collection("recipes").insertOne({
    slug: "hidden-draft-recipe",
    title: "Hidden Draft Recipe",
    status: "DRAFT",
  });
  await state.db.collection("articles").insertOne({
    slug: "hidden-draft-article",
    title: "Hidden Draft Article",
    status: "DRAFT",
  });

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    const paths404 = [
      "/en/product/nonexistent-sku-404",
      "/en/product/unpublished-test-product",
      "/en/categories/nonexistent-cat-404",
      "/en/categories/hidden-draft-category",
      "/en/recipes/nonexistent-recipe-404",
      "/en/recipes/hidden-draft-recipe",
      "/en/articles/nonexistent-article-404",
      "/en/articles/hidden-draft-article",
      "/xx",
      "/xx/shop",
      "/en/nonexistent-route-xyz",
    ];
    for (const p of paths404) {
      const res = await rawRequest(srv.baseUrl, p);
      assert.equal(res.status, 404, `${p} must return genuine HTTP 404`);
      assert.match(res.headers.get("x-robots-tag") || "", /noindex, nofollow/i);
      assert.match(res.body, /<meta\s+name="robots"\s+content="noindex, nofollow"\s*\/>/);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.doesNotMatch(res.body, /Hidden Draft/i, "unpublished entity fields must not leak on 404");
      assert.equal(extractJsonLdBlocks(res.body).length, 0, "404 responses should omit JSON-LD");
    }
  } finally {
    await srv.close();
  }
});

test("Private/auth/order/studio routes emit noindex, no-store, zero JSON-LD, and never enumerate orders", async () => {
  const state = await createMockState();
  await state.db.collection("orders").insertOne({
    order_number: "ORD-SECRET-2026",
    customer_name: "Secret Customer",
    customer_email: "secret.pii@example.com",
    customer_phone: "9999988888",
    status: "confirmed",
    total: 599,
  });

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    for (const p of [
      "/en/cart",
      "/en/checkout",
      "/en/auth",
      "/en/account",
      "/en/account/orders",
      "/en/order/ORD-SECRET-2026",
      "/studio",
      "/studio/growth",
      "/en/admin",
    ]) {
      const res = await rawRequest(srv.baseUrl, p);
      assert.equal(res.status, 200, `${p} loads SPA shell with 200`);
      assert.match(res.headers.get("x-robots-tag") || "", /noindex, nofollow/i);
      assert.match(res.body, /<meta\s+name="robots"\s+content="noindex, nofollow"\s*\/>/);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(extractJsonLdBlocks(res.body).length, 0, `${p} must not inject JSON-LD`);
      assert.doesNotMatch(res.body, /Secret Customer|secret\.pii@example\.com|9999988888/i);
    }
  } finally {
    await srv.close();
  }
});

test("Verification meta tags inject safely with DOM IDs matching SiteIntegrations and reject XSS payloads", async () => {
  const state = await createMockState();
  await state.db.collection("app_config").updateOne(
    { key: "site_integrations" },
    {
      $set: {
        key: "site_integrations",
        search_console_verification: '<meta name="google-site-verification" content="ValidGscToken_123-abc"/>',
        bing_verification: "ValidBingToken_456XYZ",
      },
    },
    { upsert: true }
  );

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    const res = await rawRequest(srv.baseUrl, "/");
    assert.equal(res.status, 200);
    assert.match(
      res.body,
      /<meta\s+id="runtime-google-verification"\s+name="google-site-verification"\s+content="ValidGscToken_123-abc"\s*\/>/
    );
    assert.match(
      res.body,
      /<meta\s+id="runtime-bing-verification"\s+name="msvalidate\.01"\s+content="ValidBingToken_456XYZ"\s*\/>/
    );

    clearSeoHtmlCaches();
    await state.db.collection("app_config").updateOne(
      { key: "site_integrations" },
      {
        $set: {
          search_console_verification: 'bad"><script>alert(1)</script>',
          bing_verification: "javascript:alert(1)",
        },
      }
    );
    const badRes = await rawRequest(srv.baseUrl, "/en");
    assert.equal(badRes.status, 200);
    assert.doesNotMatch(badRes.body, /runtime-google-verification|runtime-bing-verification|alert\(1\)/i);
  } finally {
    await srv.close();
  }
});

test("XSS and </script> breakout characters in DB content are safely escaped in HTML and JSON-LD", async () => {
  const state = await createMockState();
  await state.db.collection("products").insertOne({
    slug: "xss-test-spice",
    name: 'Organic Haldi </script><script>alert("xss")</script>',
    category: "spices",
    short_description: 'Quote " onclick="alert(1)" <img src=x>',
    image: "javascript:alert(1)",
    price: 99,
    mrp: 120,
    stock: 5,
    status: "PUBLISHED",
  });

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    const res = await rawRequest(srv.baseUrl, "/en/product/xss-test-spice");
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.body, /<script>alert/i);
    assert.doesNotMatch(res.body, /onclick="alert/i);
    assert.doesNotMatch(res.body, /javascript:alert/i);
    assert.doesNotMatch(res.body, /<\/script><script>/i);
    const blocks = extractJsonLdBlocks(res.body);
    const prod = blocks.find((b) => b.parsed["@type"] === "Product");
    assert.ok(prod);
    assert.equal(prod.parsed.name, 'Organic Haldi </script><script>alert("xss")</script>');
    assert.ok(!prod.raw.includes("</script>"), "JSON-LD raw script body must escape < as \\u003c");
  } finally {
    await srv.close();
  }
});

test("Staging and development force noindex + no-store on public routes; DB outage returns 503", async () => {
  const state = await createMockState();
  const stagingSrv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "staging", APP_URL: "https://staging.aaharnest.com" },
  });
  try {
    const res = await rawRequest(stagingSrv.baseUrl, "/en");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("x-robots-tag") || "", /noindex, nofollow/i);
    assert.match(res.body, /<meta\s+name="robots"\s+content="noindex, nofollow"\s*\/>/);
    assert.equal(res.headers.get("cache-control"), "no-store");
  } finally {
    await stagingSrv.close();
  }

  const downSrv = await startServer({
    dbState: { connected: false, db: null },
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    for (const p of [
      "/en/product/koraput-black-rice",
      "/en/categories/heritage-grains",
      "/en/recipes/koraput-ragi-malt",
      "/en/articles/why-soak-millets",
    ]) {
      const res = await rawRequest(downSrv.baseUrl, p);
      assert.equal(res.status, 503, `${p} must fail closed with 503 instead of false 404 when DB is down`);
      assert.equal(res.headers.get("retry-after"), "30");
      assert.match(res.headers.get("x-robots-tag") || "", /noindex, nofollow/i);
      assert.match(res.body, /<meta\s+name="robots"\s+content="noindex, nofollow"\s*\/>/);
      assert.equal(res.headers.get("cache-control"), "no-store");
    }
  } finally {
    await downSrv.close();
  }
});

test("Dynamic SEO routes, API health, static assets, HEAD requests, and React hydration marker are intact", async () => {
  const state = await createMockState();
  await state.db.collection("app_config").updateOne(
    { key: "site_integrations" },
    { $set: { key: "site_integrations", adsense_publisher_id: "pub-0000000000000001" } },
    { upsert: true }
  );

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    const health = await rawRequest(srv.baseUrl, "/api/health");
    assert.equal(health.status, 200);
    assert.match(health.headers.get("content-type") || "", /application\/json/);

    const robots = await rawRequest(srv.baseUrl, "/robots.txt");
    assert.equal(robots.status, 200);
    assert.match(robots.headers.get("content-type") || "", /text\/plain/);

    const sitemap = await rawRequest(srv.baseUrl, "/sitemap.xml");
    assert.equal(sitemap.status, 200);
    assert.match(sitemap.headers.get("content-type") || "", /application\/xml/);

    const ads = await rawRequest(srv.baseUrl, "/ads.txt");
    assert.equal(ads.status, 200);
    assert.match(ads.headers.get("content-type") || "", /text\/plain/);

    const manifest = await rawRequest(srv.baseUrl, "/manifest.json");
    assert.equal(manifest.status, 200);
    assert.match(manifest.headers.get("content-type") || "", /application\/json/);

    const missingAsset = await rawRequest(srv.baseUrl, "/static/js/does-not-exist.js");
    assert.equal(missingAsset.status, 404);
    assert.equal(missingAsset.body, "Asset not found");

    const headRoot = await rawRequest(srv.baseUrl, "/", { method: "HEAD" });
    assert.equal(headRoot.status, 200);
    assert.match(headRoot.headers.get("content-type") || "", /text\/html/);

    const staticJsDir = path.join(BUILD_DIR, "static", "js");
    const mainBundle = fs.readdirSync(staticJsDir).find((f) => /^main\..*\.js$/.test(f));
    assert.ok(mainBundle, "built main JS bundle must exist");
    const bundleContent = fs.readFileSync(path.join(staticJsDir, mainBundle), "utf8");
    assert.ok(
      bundleContent.includes("data-ssr-seo-ld"),
      "built React bundle must contain SSR JSON-LD hydration cleanup selector"
    );
  } finally {
    await srv.close();
  }
});

test("H1: Dollar replacement patterns ($&, $', $`, $$) and </head> XSS payloads remain inert without corrupting DOM", async () => {
  const state = await createMockState();
  const payload = "Special $$50 $& $' $` </head></script><script>alert(1)</script> \"><img src=x onerror=alert(1)>";
  await state.db.collection("products").insertOne({
    slug: "h1-dollar-xss",
    name: payload,
    category: "spices",
    short_description: "Desc $$99 $& $' $` </head>",
    description: "Long $$199 $' $` </head></script><script>alert(1)</script>",
    price: 120,
    mrp: 150,
    stock: 10,
    status: "PUBLISHED",
    seo_title: "SEO Title $$50 $& $' $` </head>",
    seo_description: "SEO Desc $$75 $& $' $` </head> \"><img src=x onerror=alert(1)>",
  });

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    const res = await rawRequest(srv.baseUrl, "/en/product/h1-dollar-xss");
    assert.equal(res.status, 200);
    assert.equal(countRegex(res.body, /<\/head>/gi), 1, "must have strictly one </head>");
    assert.equal(countRegex(res.body, /<body>/gi), 1, "must have strictly one <body>");
    assert.ok(res.body.includes("</head><body>"), "</head> must immediately precede <body> cleanly");
    assert.doesNotMatch(res.body, /<script>alert\(1\)<\/script>/i);
    assert.doesNotMatch(res.body, /<img\s+src=x/i);
    assert.ok(res.body.includes("SEO Title $$50 $&amp; $&#39; $` &lt;/head&gt;"));
    assert.ok(res.body.includes("SEO Desc $$75 $&amp; $&#39; $` &lt;/head&gt; &quot;&gt;&lt;img src=x onerror=alert(1)&gt;"));

    const blocks = extractJsonLdBlocks(res.body);
    const prod = blocks.find((b) => b.parsed["@type"] === "Product");
    assert.ok(prod);
    assert.equal(prod.parsed.name, payload);
    assert.equal(prod.parsed.description, "Long $$199 $' $` </head></script><script>alert(1)</script>");
    assert.ok(!prod.raw.includes("<body>"), "JSON-LD must never expand $' into trailing <body> HTML");
  } finally {
    await srv.close();
  }
});

test("M1: Variant has_detail_route and canonical_slug redirect 301 safely, prevent loops/external redirects, and match sitemap", async () => {
  const state = await createMockState();
  for (const prod of [
    {
      slug: "canon-parent-millet",
      name: "Canon Parent Millet",
      category: "heritage-grains",
      price: 200,
      mrp: 240,
      stock: 15,
      status: "PUBLISHED",
      variant_group: "canon-parent-millet",
      variant_primary: true,
    },
    {
      slug: "canon-self-millet",
      name: "Canon Self Millet",
      category: "heritage-grains",
      price: 210,
      mrp: 250,
      stock: 12,
      status: "PUBLISHED",
      canonical_slug: "canon-self-millet",
    },
    {
      slug: "no-route-with-canon",
      name: "Variant With Explicit Canonical",
      category: "heritage-grains",
      price: 380,
      mrp: 420,
      stock: 8,
      status: "PUBLISHED",
      has_detail_route: false,
      canonical_slug: "canon-parent-millet",
    },
    {
      slug: "no-route-group-sibling",
      name: "Variant Linked via variant_group",
      category: "heritage-grains",
      price: 390,
      mrp: 430,
      stock: 5,
      status: "PUBLISHED",
      has_detail_route: false,
      variant_group: "canon-parent-millet",
      variant_primary: false,
    },
    {
      slug: "no-route-orphan",
      name: "Orphan No Route Variant",
      category: "heritage-grains",
      price: 150,
      stock: 3,
      status: "PUBLISHED",
      has_detail_route: false,
    },
    {
      slug: "canon-missing-target",
      name: "Missing Target Variant",
      price: 150,
      stock: 3,
      status: "PUBLISHED",
      canonical_slug: "does-not-exist-anywhere",
    },
    {
      slug: "draft-target-sku",
      name: "Hidden Draft Parent",
      price: 150,
      stock: 3,
      status: "DRAFT",
    },
    {
      slug: "canon-draft-target",
      name: "Points To Draft Variant",
      price: 150,
      stock: 3,
      status: "PUBLISHED",
      canonical_slug: "draft-target-sku",
    },
    {
      slug: "canon-ext-url",
      name: "External Redirect Probe",
      price: 150,
      stock: 3,
      status: "PUBLISHED",
      canonical_slug: "https://evil.example/phish",
    },
    {
      slug: "canon-proto-rel",
      name: "Protocol Relative Redirect Probe",
      price: 150,
      stock: 3,
      status: "PUBLISHED",
      seo: { canonical_slug: "//evil.example/phish" },
    },
    {
      slug: "canon-loop-a",
      name: "Loop A",
      price: 150,
      stock: 3,
      status: "PUBLISHED",
      canonical_slug: "canon-loop-b",
    },
    {
      slug: "canon-loop-b",
      name: "Loop B",
      price: 150,
      stock: 3,
      status: "PUBLISHED",
      canonical_slug: "canon-loop-a",
    },
  ]) {
    await state.db.collection("products").insertOne(prod);
  }

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    // 1. Normal published product returns 200
    const parentRes = await rawRequest(srv.baseUrl, "/en/product/canon-parent-millet");
    assert.equal(parentRes.status, 200);
    assert.match(parentRes.body, /<meta\s+name="robots"\s+content="index, follow, max-image-preview:large"\s*\/>/);

    // 2 & 6. Self-canonical product does NOT redirect to itself
    const selfRes = await rawRequest(srv.baseUrl, "/en/product/canon-self-millet");
    assert.equal(selfRes.status, 200);
    assert.match(
      selfRes.body,
      /<link\s+rel="canonical"\s+href="https:\/\/aaharnest\.com\/en\/product\/canon-self-millet"\s*\/>/
    );

    // 3 & 7. Variants with valid published canonical targets redirect 301 across all 7 locales + preserve safe query
    for (const loc of ["en", "hi", "or", "bn", "gu", "ta", "te"]) {
      const r1 = await rawRequest(srv.baseUrl, `/${loc}/product/no-route-with-canon?utm_source=seo`);
      assert.equal(r1.status, 301, `/${loc} should 301 redirect`);
      assert.equal(r1.headers.get("location"), `/${loc}/product/canon-parent-millet?utm_source=seo`);
      assert.equal(r1.body, "", "301 redirect must not render HTML body");

      const r2 = await rawRequest(srv.baseUrl, `/${loc}/product/no-route-group-sibling`);
      assert.equal(r2.status, 301);
      assert.equal(r2.headers.get("location"), `/${loc}/product/canon-parent-millet`);
    }

    // 4, 5, 8, 9. Missing/orphan, unpublished draft, external URL, and loop targets fail closed with 404 + noindex
    for (const badSlug of [
      "no-route-orphan",
      "canon-missing-target",
      "canon-draft-target",
      "canon-ext-url",
      "canon-proto-rel",
      "canon-loop-a",
      "canon-loop-b",
    ]) {
      const res = await rawRequest(srv.baseUrl, `/en/product/${badSlug}`);
      assert.equal(res.status, 404, `${badSlug} must return 404 instead of unsafe 200 or redirect`);
      assert.match(res.headers.get("x-robots-tag") || "", /noindex, nofollow/i);
      assert.match(res.body, /<meta\s+name="robots"\s+content="noindex, nofollow"\s*\/>/);
      assert.doesNotMatch(res.body, /Hidden Draft Parent|evil\.example/i);
    }

    // 10. Sitemap excludes non-canonical and has_detail_route=false slugs consistently
    const sitemap = await rawRequest(srv.baseUrl, "/sitemap.xml");
    assert.equal(sitemap.status, 200);
    assert.ok(sitemap.body.includes("/en/product/canon-parent-millet"));
    assert.ok(sitemap.body.includes("/en/product/canon-self-millet"));
    for (const excluded of ["no-route-with-canon", "no-route-group-sibling", "no-route-orphan", "draft-target-sku", "canon-ext-url"]) {
      assert.ok(!sitemap.body.includes(excluded), `sitemap must exclude ${excluded}`);
    }
  } finally {
    await srv.close();
  }
});
