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
    OTP_SECRET: "test_otp_secret_key_for_ssr_suite_32bytes",
    WEBHOOK_CRON_SECRET: "test_webhook_cron_secret_key_32bytes",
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
          hi: { reviewed: true, name: "कंधमाल हल्दी", description: "एकल-मूल कंधमाल हल्दी।" },
          or: { reviewed: false, name: "Unreviewed draft", description: "Draft" },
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
    assert.equal(recLd.totalTime, "PT25M");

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

test("P3 Phase 3 P0: Homepage SSR & client emit consistent Organization + distinct WebSite schema without duplicates", async () => {
  const { buildOrganizationSchema, buildWebSiteSchema } = require("../services/seo-html");
  assert.ok(fs.existsSync(path.resolve(__dirname, "../../frontend/public/icon-512.png")));

  const state = await createMockState();
  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    for (const [route, expectedLocale] of [
      ["/", "en"],
      ["/en", "en"],
      ["/hi", "hi"],
      ["/or", "or"],
    ]) {
      const res = await rawRequest(srv.baseUrl, route);
      assert.equal(res.status, 200);
      const blocks = extractJsonLdBlocks(res.body);
      const orgBlocks = blocks.filter((b) => b.parsed["@type"] === "Organization");
      const siteBlocks = blocks.filter((b) => b.parsed["@type"] === "WebSite");
      assert.equal(orgBlocks.length, 1, `${route} must emit exactly 1 Organization schema`);
      assert.equal(siteBlocks.length, 1, `${route} must emit exactly 1 WebSite schema`);

      assert.deepEqual(orgBlocks[0].parsed, buildOrganizationSchema("https://aaharnest.com"));
      assert.equal(orgBlocks[0].parsed.name, "AaharNest");
      assert.equal(orgBlocks[0].parsed.url, "https://aaharnest.com");
      assert.equal(orgBlocks[0].parsed.logo["@type"], "ImageObject");
      assert.equal(orgBlocks[0].parsed.logo.url, "https://aaharnest.com/icon-512.png");
      assert.equal(orgBlocks[0].parsed.contactPoint.email, "customercare@aaharnest.com");
      assert.equal(orgBlocks[0].parsed.contactPoint.contactType, "customer service");
      assert.equal(orgBlocks[0].parsed.telephone, undefined);
      assert.equal(orgBlocks[0].parsed.address, undefined);

      assert.deepEqual(siteBlocks[0].parsed, buildWebSiteSchema("https://aaharnest.com", expectedLocale));
      assert.equal(siteBlocks[0].parsed.name, "AaharNest");
      assert.equal(siteBlocks[0].parsed.url, "https://aaharnest.com");
      assert.equal(
        siteBlocks[0].parsed.potentialAction.target,
        `https://aaharnest.com/${expectedLocale}/shop?q={search_term_string}`
      );
    }

    // Verify frontend mirrored builder + Home.jsx mobile/desktop parity + built bundle
    const schemaSrc = fs.readFileSync(
      path.resolve(__dirname, "../../frontend/src/lib/seoSchema.js"),
      "utf8"
    );
    assert.ok(schemaSrc.includes("customercare@aaharnest.com"));
    assert.ok(schemaSrc.includes("/icon-512.png"));
    assert.ok(schemaSrc.includes('"@type": "WebSite"'));

    const homeSrc = fs.readFileSync(
      path.resolve(__dirname, "../../frontend/src/pages/Home.jsx"),
      "utf8"
    );
    assert.match(homeSrc, /function MobileHomePage\(\)\s*\{\s*useHomepageSEO\(\)/);
    assert.match(homeSrc, /function DesktopHome\(\)[\s\S]*?useHomepageSEO\(\)/);

    const staticJsDir = path.join(BUILD_DIR, "static", "js");
    const mainBundle = fs.readdirSync(staticJsDir).find((f) => /^main\..*\.js$/.test(f));
    const bundleContent = fs.readFileSync(path.join(staticJsDir, mainBundle), "utf8");
    assert.ok(bundleContent.includes("customercare@aaharnest.com"));
    assert.ok(bundleContent.includes("icon-512.png"));
    assert.ok(bundleContent.includes("WebSite"));
  } finally {
    await srv.close();
  }
});

test("P3 Phase 3 P0: Recipes & Articles API return reviewed-only langs, strip unreviewed/admin fields, and align SSR/client metadata", async () => {
  const state = await createMockState();
  await state.db.collection("recipes").insertOne({
    slug: "p0-english-only-pitha",
    title: "English Only Pitha",
    summary: "Steamed millet cake.",
    category: "Breakfast",
    image: "/images/pitha.webp",
    ingredients: ["1 cup ragi"],
    total: "20 min",
    status: "PUBLISHED",
    updated_by: "staff@aaharnest.local",
    admin_managed: true,
    i18n: {
      hi: { reviewed: false, title: "Unreviewed Hindi Draft" },
      ta: { reviewed: true, title: "" }, // reviewed true but empty required content must be excluded
    },
  });
  await state.db.collection("recipes").insertOne({
    slug: "p0-reviewed-hi-khichdi",
    title: "Millet Khichdi",
    summary: "Warm comfort food.",
    category: "Lunch",
    image: "/images/khichdi.webp",
    ingredients: ["1 cup millet"],
    total: "30 min",
    status: "PUBLISHED",
    updated_by: "staff@aaharnest.local",
    admin_managed: true,
    i18n: {
      hi: { reviewed: true, title: "मिलेट खिचड़ी", summary: "पौष्टिक खिचड़ी" },
      or: { reviewed: false, title: "Draft Odia Title" },
    },
  });
  await state.db.collection("articles").insertOne({
    slug: "p0-reviewed-hi-article",
    title: "Millet Benefits Guide",
    summary: "Guide to whole grains.",
    image: "/images/hero-idli.webp",
    status: "PUBLISHED",
    created_at: "2026-11-01T00:00:00Z",
    updated_by: "editor@aaharnest.local",
    admin_managed: true,
    i18n: {
      hi: { reviewed: true, title: "मिलेट के फायदे", summary: "साबुत अनाज गाइड" },
      te: { reviewed: false, title: "Unreviewed Telugu Draft" },
    },
  });

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    // 1. English-only recipe API strips internal fields & unreviewed/empty i18n drafts
    const recEnApi = await rawRequest(srv.baseUrl, "/api/recipes/p0-english-only-pitha");
    assert.equal(recEnApi.status, 200);
    const recEnData = JSON.parse(recEnApi.body);
    assert.deepEqual(recEnData.langs, ["en"]);
    assert.equal(recEnData.recipe.updated_by, undefined);
    assert.equal(recEnData.recipe.admin_managed, undefined);
    assert.equal(recEnData.recipe.i18n, undefined);

    // 2. Reviewed Hindi recipe API keeps hi, strips unreviewed or draft
    const recHiApi = await rawRequest(srv.baseUrl, "/api/recipes/p0-reviewed-hi-khichdi");
    assert.equal(recHiApi.status, 200);
    const recHiData = JSON.parse(recHiApi.body);
    assert.deepEqual(recHiData.langs, ["en", "hi"]);
    assert.equal(recHiData.recipe.updated_by, undefined);
    assert.equal(recHiData.recipe.admin_managed, undefined);
    assert.equal(recHiData.recipe.i18n?.hi?.title, "मिलेट खिचड़ी");
    assert.equal(recHiData.recipe.i18n?.or, undefined);

    // 3. Reviewed Hindi article API returns langs, normalizes hero-idli, strips unreviewed te
    const artApi = await rawRequest(srv.baseUrl, "/api/articles/p0-reviewed-hi-article");
    assert.equal(artApi.status, 200);
    const artData = JSON.parse(artApi.body);
    assert.deepEqual(artData.langs, ["en", "hi"]);
    assert.equal(artData.article.image, "/images/dish-idli.webp");
    assert.equal(artData.article.updated_by, undefined);
    assert.equal(artData.article.admin_managed, undefined);
    assert.equal(artData.article.i18n?.te, undefined);

    // 4. SSR canonical & hreflang on unreviewed /or/ preserves /en/ canonical and excludes or
    const ssrRecOr = await rawRequest(srv.baseUrl, "/or/recipes/p0-reviewed-hi-khichdi");
    assert.equal(ssrRecOr.status, 200);
    assert.match(ssrRecOr.body, /<html\b[^>]*lang="or"/i);
    assert.match(
      ssrRecOr.body,
      /<link\s+rel="canonical"\s+href="https:\/\/aaharnest\.com\/en\/recipes\/p0-reviewed-hi-khichdi"\s*\/>/
    );
    assert.doesNotMatch(ssrRecOr.body, /hreflang="or"/i);
    assert.match(ssrRecOr.body, /hreflang="hi"/i);

    const ssrArtOr = await rawRequest(srv.baseUrl, "/or/articles/p0-reviewed-hi-article");
    assert.equal(ssrArtOr.status, 200);
    assert.match(
      ssrArtOr.body,
      /<link\s+rel="canonical"\s+href="https:\/\/aaharnest\.com\/en\/articles\/p0-reviewed-hi-article"\s*\/>/
    );
    assert.doesNotMatch(ssrArtOr.body, /hreflang="or"/i);

    // 5. Client Recipes.jsx & Articles.jsx wire d.langs into useSEO
    const recipesSrc = fs.readFileSync(path.resolve(__dirname, "../../frontend/src/pages/Recipes.jsx"), "utf8");
    const articlesSrc = fs.readFileSync(path.resolve(__dirname, "../../frontend/src/pages/Articles.jsx"), "utf8");
    assert.match(recipesSrc, /langs:\s*recipeNoindex\s*\?\s*\[\]\s*:\s*recipeLangs/);
    assert.match(articlesSrc, /langs:\s*articleNoindex\s*\?\s*\[\]\s*:\s*articleLangs/);
  } finally {
    await srv.close();
  }
});

test("P3 Phase 3 P0: Product & Offer JSON-LD URLs match canonical URL on reviewed and unreviewed locales", async () => {
  const state = await createMockState();
  await state.db.collection("products").insertOne({
    slug: "p0-canonical-parity-dal",
    name: "Kalahandi Moong Dal",
    category: "organic-pulses-dals",
    short_description: "Unpolished organic moong dal.",
    description: "Unpolished green moong dal from Kalahandi.",
    price: 175,
    mrp: 200,
    stock: 30,
    sku: "DAL-P0-01",
    status: "PUBLISHED",
    i18n: {
      hi: { reviewed: true, name: "कालाहांडी मूंग दाल", description: "बिना पॉलिश की मूंग दाल" },
      ta: { reviewed: false, name: "Draft Tamil" },
    },
  });

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    // 1. Reviewed Hindi route uses /hi/product/... canonical across link, og:url, Product.url, Offer.url
    const hiRes = await rawRequest(srv.baseUrl, "/hi/product/p0-canonical-parity-dal");
    assert.equal(hiRes.status, 200);
    const hiUrl = "https://aaharnest.com/hi/product/p0-canonical-parity-dal";
    assert.match(hiRes.body, new RegExp(`<link\\s+rel="canonical"\\s+href="${hiUrl}"\\s*/>`));
    assert.match(hiRes.body, new RegExp(`<meta\\s+property="og:url"\\s+content="${hiUrl}"\\s*/>`));
    const hiProd = extractJsonLdBlocks(hiRes.body).find((b) => b.parsed["@type"] === "Product")?.parsed;
    assert.equal(hiProd.url, hiUrl);
    assert.equal(hiProd.offers.url, hiUrl);

    // 2. Unreviewed Tamil route falls back to /en/product/... canonical across link, og:url, Product.url, Offer.url
    const taRes = await rawRequest(srv.baseUrl, "/ta/product/p0-canonical-parity-dal");
    assert.equal(taRes.status, 200);
    const enUrl = "https://aaharnest.com/en/product/p0-canonical-parity-dal";
    assert.match(taRes.body, new RegExp(`<link\\s+rel="canonical"\\s+href="${enUrl}"\\s*/>`));
    assert.match(taRes.body, new RegExp(`<meta\\s+property="og:url"\\s+content="${enUrl}"\\s*/>`));
    const taProd = extractJsonLdBlocks(taRes.body).find((b) => b.parsed["@type"] === "Product")?.parsed;
    assert.equal(taProd.url, enUrl);
    assert.equal(taProd.offers.url, enUrl);

    // 3. Client hook uses canonLang (not raw window.location.pathname) for Product & Offer urls
    const hookSrc = fs.readFileSync(
      path.resolve(__dirname, "../../frontend/src/hooks/useProductSEO.js"),
      "utf8"
    );
    assert.ok(hookSrc.includes("canonLang"));
    assert.ok(hookSrc.includes("`${origin}/${canonLang}/product/${encodeURIComponent(p.slug || slug)}`"));
    assert.ok(!hookSrc.includes("`${origin}${window.location.pathname}`"));
  } finally {
    await srv.close();
  }
});

test("M1 Remediation: Entity-specific reviewedLangs rules reject incomplete translations across API, SSR, sitemap, and frontend", async () => {
  const vm = require("vm");
  const { reviewedLangs } = require("../services/seo-origin");

  // Extract and execute deriveReviewedLangs from frontend/src/hooks/useProductSEO.js for parity checks
  const hookSrc = fs.readFileSync(
    path.resolve(__dirname, "../../frontend/src/hooks/useProductSEO.js"),
    "utf8"
  );
  const fnMatch = hookSrc.match(/function deriveReviewedLangs\(i18n\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch, "deriveReviewedLangs helper must exist in useProductSEO.js");
  const sandbox = { SEO_LANGS: ["en", "hi", "or", "bn", "gu", "ta", "te"] };
  vm.runInNewContext(`${fnMatch[0]}; this.deriveReviewedLangs = deriveReviewedLangs;`, sandbox);
  const frontendDeriveProductLangs = sandbox.deriveReviewedLangs;

  // 1. Direct Product unit rules (positive & negative)
  const productDoc = {
    slug: "m1-product-rules",
    i18n: {
      hi: { reviewed: true, name: "हिन्दी नाम", description: "विवरण" }, // complete -> accepted
      or: { reviewed: true, name: "ଓଡ଼ିଆ ନାମ" }, // name only -> rejected
      bn: { reviewed: true, description: "শুধু বিবরণ" }, // description only -> rejected
      gu: { reviewed: true, name: "ગુજરાતી નામ", description: "   \t\n " }, // whitespace desc -> rejected
      ta: { reviewed: false, name: "தமிழ் பெயர்", description: "விளக்கம்" }, // unreviewed -> rejected
      te: { reviewed: true, name: "తెలుగు పేరు", short_description: "సంక్షిప్త వివరణ" }, // name + short_description -> accepted
    },
  };
  assert.deepEqual(reviewedLangs(productDoc, "product"), ["en", "hi", "te"]);
  assert.deepEqual(Array.from(frontendDeriveProductLangs(productDoc.i18n)), ["en", "hi", "te"]);

  // 2. Direct Recipe unit rules
  const recipeDoc = {
    slug: "m1-recipe-rules",
    i18n: {
      hi: { reviewed: true, title: "रागी माल्ट", summary: "पौष्टिक पेय" }, // title + summary -> accepted
      or: { reviewed: true, title: "ମାଣ୍ଡିଆ ଜାଉ", steps: ["ପାଣି ଗରମ କରନ୍ତୁ"] }, // title + steps -> accepted
      bn: { reviewed: true, title: "শিরোনাম মাত্র" }, // title only -> rejected
      gu: { reviewed: true, name: "માત્ર નામ" }, // name only -> rejected
      ta: { reviewed: true, title: "தலைப்பு", summary: "   ", steps: ["   "] }, // whitespace only -> rejected
      te: { reviewed: false, title: "తెలుగు", summary: "పూర్తి వివరణ" }, // unreviewed -> rejected
    },
  };
  assert.deepEqual(reviewedLangs(recipeDoc, "recipe"), ["en", "hi", "or"]);

  // 3. Direct Article unit rules
  const articleDoc = {
    slug: "m1-article-rules",
    i18n: {
      hi: { reviewed: true, title: "मिलेट गाइड", summary: "साबुत अनाज" }, // title + summary -> accepted
      or: { reviewed: true, title: "ମିଲେଟ୍ ଗାଇଡ୍", sections: [{ type: "p", text: "ସମ୍ପୂର୍ଣ୍ଣ ବିବରଣୀ" }] }, // title + sections -> accepted
      bn: { reviewed: true, title: "শুধু শিরোনাম" }, // title only -> rejected
      gu: { reviewed: true, name: "માત્ર નામ" }, // name only -> rejected
      ta: { reviewed: true, title: "தலைப்பு", summary: "  ", sections: [{ type: "p", text: "   " }] }, // empty sections/summary -> rejected
    },
  };
  assert.deepEqual(reviewedLangs(articleDoc, "article"), ["en", "hi", "or"]);

  // 4. End-to-end HTTP checks across /api, /sitemap.xml, and SSR HTML
  const state = await createMockState();
  await state.db.collection("products").insertOne({
    slug: "m1-e2e-product",
    name: "M1 E2E Product",
    category: "spices",
    description: "Valid English description.",
    price: 150,
    mrp: 180,
    stock: 10,
    status: "PUBLISHED",
    i18n: {
      hi: { reviewed: true, name: "हिन्दी मसाला", description: "शुद्ध मसाला विवरण।" }, // accepted
      or: { reviewed: true, name: "ଓଡ଼ିଆ ନାମ" }, // name only -> rejected
      bn: { reviewed: true, description: "শুধু বিবরণ" }, // description only -> rejected
      gu: { reviewed: true, name: "નામ", description: "   " }, // whitespace desc -> rejected
      ta: { reviewed: false, name: "தமிழ்", description: "முழு விவரம்" }, // reviewed: false -> rejected
    },
  });
  await state.db.collection("recipes").insertOne({
    slug: "m1-e2e-recipe",
    title: "M1 E2E Recipe",
    summary: "English summary.",
    category: "Breakfast",
    image: "/images/r.webp",
    ingredients: ["1 cup millet"],
    total: "15 min",
    status: "PUBLISHED",
    i18n: {
      hi: { reviewed: true, title: "हिन्दी रेसिपी", summary: "रेसिपी सारांश" }, // accepted
      or: { reviewed: true, title: "କେବଳ ଶୀର୍ଷକ" }, // title only -> rejected
      bn: { reviewed: true, name: "শুধু নাম", summary: "সারাংশ" }, // wrong field (name instead of title) -> rejected
      gu: { reviewed: true, title: "શીર્ષક", summary: "   ", steps: [] }, // empty content -> rejected
    },
  });
  await state.db.collection("articles").insertOne({
    slug: "m1-e2e-article",
    title: "M1 E2E Article",
    summary: "English article summary.",
    image: "/images/a.webp",
    status: "PUBLISHED",
    i18n: {
      hi: { reviewed: true, title: "हिन्दी लेख", sections: [{ type: "p", text: "पूर्ण लेख।" }] }, // accepted
      or: { reviewed: true, title: "କେବଳ ଶୀର୍ଷକ" }, // title only -> rejected
      bn: { reviewed: true, name: "শুধু নাম", body: "বিস্তারিত" }, // name only -> rejected
      gu: { reviewed: true, title: "શીર્ષક", summary: "  ", sections: [] }, // empty content -> rejected
    },
  });

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    // API endpoints
    const seoProd = JSON.parse((await rawRequest(srv.baseUrl, "/api/seo/product/m1-e2e-product?lang=or")).body);
    assert.deepEqual(seoProd.langs, ["en", "hi"]);
    assert.equal(seoProd.translation, null, "name-only rejected locale must not return translation");

    const recList = JSON.parse((await rawRequest(srv.baseUrl, "/api/recipes")).body);
    const listedRec = recList.recipes.find((r) => r.slug === "m1-e2e-recipe");
    assert.ok(listedRec);
    assert.deepEqual(Object.keys(listedRec.i18n || {}), ["hi"]);

    const recDet = JSON.parse((await rawRequest(srv.baseUrl, "/api/recipes/m1-e2e-recipe")).body);
    assert.deepEqual(recDet.langs, ["en", "hi"]);
    assert.deepEqual(Object.keys(recDet.recipe.i18n || {}), ["hi"]);

    const artList = JSON.parse((await rawRequest(srv.baseUrl, "/api/articles")).body);
    const listedArt = artList.articles.find((a) => a.slug === "m1-e2e-article");
    assert.ok(listedArt);
    assert.deepEqual(Object.keys(listedArt.i18n || {}), ["hi"]);

    const artDet = JSON.parse((await rawRequest(srv.baseUrl, "/api/articles/m1-e2e-article")).body);
    assert.deepEqual(artDet.langs, ["en", "hi"]);
    assert.deepEqual(Object.keys(artDet.article.i18n || {}), ["hi"]);

    // SSR hreflang & canonical fallback for incomplete translations (/or/ must fall back to /en/)
    for (const [kind, slug] of [
      ["product", "m1-e2e-product"],
      ["recipes", "m1-e2e-recipe"],
      ["articles", "m1-e2e-article"],
    ]) {
      const orRes = await rawRequest(srv.baseUrl, `/or/${kind}/${slug}`);
      assert.equal(orRes.status, 200);
      assert.match(
        orRes.body,
        new RegExp(`<link\\s+rel="canonical"\\s+href="https://aaharnest\\.com/en/${kind}/${slug}"\\s*/>`)
      );
      assert.match(orRes.body, /hreflang="hi"/i);
      for (const badLoc of ["or", "bn", "gu", "ta", "te"]) {
        assert.doesNotMatch(orRes.body, new RegExp(`hreflang="${badLoc}"`, "i"));
      }
      if (kind === "product") {
        const prodLd = extractJsonLdBlocks(orRes.body).find((b) => b.parsed["@type"] === "Product")?.parsed;
        assert.equal(prodLd.url, `https://aaharnest.com/en/product/${slug}`);
        assert.equal(prodLd.offers.url, `https://aaharnest.com/en/product/${slug}`);
      }
    }

    // Sitemap parity: includes en & hi only, excludes incomplete or/bn/gu/ta/te
    const sitemap = await rawRequest(srv.baseUrl, "/sitemap.xml");
    assert.equal(sitemap.status, 200);
    for (const [kind, slug] of [
      ["product", "m1-e2e-product"],
      ["recipes", "m1-e2e-recipe"],
      ["articles", "m1-e2e-article"],
    ]) {
      assert.ok(sitemap.body.includes(`https://aaharnest.com/en/${kind}/${slug}`));
      assert.ok(sitemap.body.includes(`https://aaharnest.com/hi/${kind}/${slug}`));
      for (const badLoc of ["or", "bn", "gu", "ta", "te"]) {
        assert.ok(!sitemap.body.includes(`https://aaharnest.com/${badLoc}/${kind}/${slug}`));
      }
    }
  } finally {
    await srv.close();
  }
});

test("M1-R1 & L4: Article section-type rules reject heading-only sections and Product server/client agree on whitespace description fallback", async () => {
  const vm = require("vm");
  const { reviewedLangs } = require("../services/seo-origin");

  // Extract deriveReviewedLangs from frontend/src/hooks/useProductSEO.js
  const hookSrc = fs.readFileSync(
    path.resolve(__dirname, "../../frontend/src/hooks/useProductSEO.js"),
    "utf8"
  );
  const fnMatch = hookSrc.match(/function deriveReviewedLangs\(i18n\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch, "deriveReviewedLangs helper must exist in useProductSEO.js");
  const sandbox = { SEO_LANGS: ["en", "hi", "or", "bn", "gu", "ta", "te"] };
  vm.runInNewContext(`${fnMatch[0]}; this.deriveReviewedLangs = deriveReviewedLangs;`, sandbox);
  const frontendDeriveProductLangs = sandbox.deriveReviewedLangs;

  // L4: Whitespace-only description + meaningful short_description must match identically on server & frontend
  const l4ProductDoc = {
    slug: "l4-whitespace-desc-product",
    i18n: {
      hi: { reviewed: true, name: "कंधमाल हल्दी", description: "   \t\n ", short_description: "सुगंधित मसाला" }, // accepted
      or: { reviewed: true, name: "ଓଡ଼ିଆ ନାମ", description: "   ", short_description: "\t " }, // both whitespace -> rejected
      bn: { reviewed: true, name: "   ", description: "", short_description: "সংক্ষিপ্ত বিবরণ" }, // whitespace name -> rejected
    },
  };
  assert.deepEqual(reviewedLangs(l4ProductDoc, "product"), ["en", "hi"]);
  assert.deepEqual(Array.from(frontendDeriveProductLangs(l4ProductDoc.i18n)), ["en", "hi"]);

  // M1-R1 Unit assertions covering all Article negative & positive rules
  const unitNegArticle = {
    slug: "m1-r1-neg-unit",
    i18n: {
      hi: { reviewed: true, title: "केवल शीर्षक", sections: [{ type: "h", text: "Article heading" }] }, // heading only -> rejected
      or: {
        reviewed: true,
        title: "ଶୀର୍ଷକ ଏବଂ ଖାଲି ପାରା",
        sections: [{ type: "h", text: "Article heading" }, { type: "p", text: "   \t " }],
      }, // heading + empty p -> rejected
      bn: {
        reviewed: true,
        title: "শিরোনাম ও খালি তালিকা",
        sections: [{ type: "h", text: "Article heading" }, { type: "ul", items: ["", "   "] }],
      }, // heading + empty ul -> rejected
      gu: {
        reviewed: true,
        title: "શીર્ષક અને ખાલી સારાંશ",
        summary: "  \n ",
        sections: [{ type: "h", text: "Article heading" }],
      }, // heading + whitespace summary -> rejected
      ta: {
        reviewed: false,
        title: "முழு கட்டுரை",
        summary: "முழுமையான சுருக்கம்",
        sections: [{ type: "p", text: "முழு பத்தி." }],
      }, // complete content but reviewed: false -> rejected
      te: {
        reviewed: true,
        title: "తెలియని విభాగం",
        sections: [{ type: "blockquote", text: "Unknown section type" }],
      }, // unknown section type -> rejected
    },
  };
  assert.deepEqual(reviewedLangs(unitNegArticle, "article"), ["en"]);

  const unitPosArticle = {
    slug: "m1-r1-pos-unit",
    i18n: {
      hi: { reviewed: true, title: "पारा लेख", sections: [{ type: "h", text: "शीर्षक" }, { type: "p", text: "सार्थक अनुच्छेद।" }] }, // p section -> accepted
      or: { reviewed: true, title: "ତାଲିକା ଲେଖା", sections: [{ type: "h", text: "ଶୀର୍ଷକ" }, { type: "ul", items: ["   ", "ପ୍ରଥମ ବିନ୍ଦୁ"] }] }, // ul with meaningful item -> accepted
      bn: { reviewed: true, title: "সারাংশ নিবন্ধ", summary: "নিবন্ধের মূল সারসংক্ষেপ।" }, // summary -> accepted
      gu: { reviewed: true, title: "વર્ણન લેખ", description: "લેખનું સંપૂર્ણ વર્ણન." }, // description -> accepted
    },
  };
  assert.deepEqual(reviewedLangs(unitPosArticle, "article"), ["en", "hi", "or", "bn", "gu"]);

  // End-to-end HTTP checks across /api/articles, /api/articles/:slug, SSR HTML, and /sitemap.xml
  const state = await createMockState();
  await state.db.collection("articles").insertOne({
    slug: "m1-r1-negative-article",
    title: "M1-R1 Negative Article",
    summary: "English summary.",
    image: "/images/a-neg.webp",
    status: "PUBLISHED",
    updated_by: "editor@aaharnest.com",
    admin_managed: true,
    i18n: {
      hi: { reviewed: true, title: "केवल शीर्षक", sections: [{ type: "h", text: "Article heading" }] },
      or: {
        reviewed: true,
        title: "ଶୀର୍ଷକ + ଖାଲି ପାରା",
        sections: [{ type: "h", text: "Article heading" }, { type: "p", text: "   " }],
      },
      bn: {
        reviewed: true,
        title: "শিরোনাম + খালি তালিকা",
        sections: [{ type: "h", text: "Article heading" }, { type: "ul", items: ["", "  "] }],
      },
      gu: {
        reviewed: true,
        title: "શીર્ષક + ખાલી સારાંશ",
        summary: "   \n ",
        sections: [{ type: "h", text: "Article heading" }],
      },
      ta: {
        reviewed: false,
        title: "தமிழ் கட்டுரை",
        summary: "முழு சுருக்கம்",
        sections: [{ type: "p", text: "முழு உரை." }],
      },
    },
  });
  await state.db.collection("articles").insertOne({
    slug: "m1-r1-positive-article",
    title: "M1-R1 Positive Article",
    summary: "English summary.",
    image: "/images/a-pos.webp",
    status: "PUBLISHED",
    updated_by: "editor@aaharnest.com",
    admin_managed: true,
    i18n: {
      hi: { reviewed: true, title: "हिन्दी पारा", sections: [{ type: "h", text: "शीर्षक" }, { type: "p", text: "मुख्य पाठ।" }] }, // p -> accepted
      or: { reviewed: true, title: "ଓଡ଼ିଆ ତାଲିକା", sections: [{ type: "h", text: "ଶୀର୍ଷକ" }, { type: "ul", items: ["  ", "ବିନ୍ଦୁ ୧"] }] }, // ul -> accepted
      bn: { reviewed: true, title: "বাংলা সারাংশ", summary: "সার্থক সারাংশ।" }, // summary -> accepted
      gu: { reviewed: true, title: "ગુજરાતી વર્ણન", description: "સાર્થક વર્ણન." }, // description -> accepted
      ta: { reviewed: true, title: "தலைப்பு மட்டும்", sections: [{ type: "h", text: "Article heading" }] }, // heading-only in mixed article -> rejected
    },
  });

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    // 1. /api/articles listing excludes rejected locales and internal metadata
    const listRes = JSON.parse((await rawRequest(srv.baseUrl, "/api/articles")).body);
    const listedNeg = listRes.articles.find((a) => a.slug === "m1-r1-negative-article");
    assert.ok(listedNeg);
    assert.equal(listedNeg.i18n, undefined);
    assert.equal(listedNeg.updated_by, undefined);
    assert.equal(listedNeg.admin_managed, undefined);

    const listedPos = listRes.articles.find((a) => a.slug === "m1-r1-positive-article");
    assert.ok(listedPos);
    assert.deepEqual(Object.keys(listedPos.i18n || {}), ["hi", "or", "bn", "gu"]);
    assert.equal(listedPos.updated_by, undefined);
    assert.equal(listedPos.admin_managed, undefined);

    // 2. /api/articles/:slug detail langs + sanitized i18n
    const detNeg = JSON.parse((await rawRequest(srv.baseUrl, "/api/articles/m1-r1-negative-article")).body);
    assert.deepEqual(detNeg.langs, ["en"]);
    assert.equal(detNeg.article.i18n, undefined);

    const detPos = JSON.parse((await rawRequest(srv.baseUrl, "/api/articles/m1-r1-positive-article")).body);
    assert.deepEqual(detPos.langs, ["en", "hi", "or", "bn", "gu"]);
    assert.deepEqual(Object.keys(detPos.article.i18n || {}), ["hi", "or", "bn", "gu"]);

    // 3. SSR canonical & hreflang verification
    const negHiSsr = await rawRequest(srv.baseUrl, "/hi/articles/m1-r1-negative-article");
    assert.equal(negHiSsr.status, 200);
    assert.match(
      negHiSsr.body,
      /<link\s+rel="canonical"\s+href="https:\/\/aaharnest\.com\/en\/articles\/m1-r1-negative-article"\s*\/>/
    );
    assert.doesNotMatch(negHiSsr.body, /hreflang="/i);

    const posOrSsr = await rawRequest(srv.baseUrl, "/or/articles/m1-r1-positive-article");
    assert.equal(posOrSsr.status, 200);
    assert.match(
      posOrSsr.body,
      /<link\s+rel="canonical"\s+href="https:\/\/aaharnest\.com\/or\/articles\/m1-r1-positive-article"\s*\/>/
    );
    for (const okLoc of ["en", "hi", "or", "bn", "gu"]) {
      assert.match(posOrSsr.body, new RegExp(`hreflang="${okLoc}"`, "i"));
    }
    assert.doesNotMatch(posOrSsr.body, /hreflang="ta"/i);
    assert.doesNotMatch(posOrSsr.body, /hreflang="te"/i);

    const posTaSsr = await rawRequest(srv.baseUrl, "/ta/articles/m1-r1-positive-article");
    assert.equal(posTaSsr.status, 200);
    assert.match(
      posTaSsr.body,
      /<link\s+rel="canonical"\s+href="https:\/\/aaharnest\.com\/en\/articles\/m1-r1-positive-article"\s*\/>/
    );

    // 4. Production /sitemap.xml alternates
    const sitemap = await rawRequest(srv.baseUrl, "/sitemap.xml");
    assert.equal(sitemap.status, 200);
    assert.ok(sitemap.body.includes("https://aaharnest.com/en/articles/m1-r1-negative-article"));
    for (const loc of ["hi", "or", "bn", "gu", "ta", "te"]) {
      assert.ok(!sitemap.body.includes(`https://aaharnest.com/${loc}/articles/m1-r1-negative-article`));
    }
    for (const okLoc of ["en", "hi", "or", "bn", "gu"]) {
      assert.ok(sitemap.body.includes(`https://aaharnest.com/${okLoc}/articles/m1-r1-positive-article`));
    }
    for (const badLoc of ["ta", "te"]) {
      assert.ok(!sitemap.body.includes(`https://aaharnest.com/${badLoc}/articles/m1-r1-positive-article`));
    }
  } finally {
    await srv.close();
  }
});

function loadFrontendSeoSchemaExports() {
  const vm = require("vm");
  const rawSrc = fs.readFileSync(
    path.resolve(__dirname, "../../frontend/src/lib/seoSchema.js"),
    "utf8"
  );
  const transformed = rawSrc
    .replace(/import\s+\{[^}]*\}\s+from\s+["']@\/lib\/i18n["'];?\s*/, 'const LOCALE_CODES = ["en", "hi", "or", "bn", "gu", "ta", "te"];\n')
    .replace(/export\s+const\s+/g, "const ")
    .replace(/export\s+function\s+/g, "function ");
  const exportedNames = [
    "HOME_SEO_TITLE",
    "HOME_SEO_DESCRIPTION",
    "CUSTOMER_CARE_EMAIL",
    "CATEGORIES_INDEX_TITLE",
    "CATEGORIES_INDEX_DESCRIPTION",
    "resolveValidImageUrl",
    "sanitizeImageUrl",
    "normalizeArticleImage",
    "hasPublicDetailRoute",
    "deriveProductReviewedLangs",
    "buildOrganizationSchema",
    "buildWebSiteSchema",
    "buildAggregateRating",
    "toIsoDuration",
    "buildNutritionSchema",
    "buildRecipeSchema",
    "buildArticleSchema",
    "buildCategorySchema",
    "buildCategoriesIndexSchema",
    "buildCategoriesIndexSeoArgs",
  ];
  const sandbox = {};
  vm.runInNewContext(
    `${transformed}\n;Object.assign(this, { ${exportedNames.join(", ")} });`,
    sandbox
  );
  return sandbox;
}

test("P3 Phase 3 P1 (Task 1): Product AggregateRating emits only for genuine positive integer reviewCount and rating 1..5", async () => {
  const { createReviewRepo } = require("../repositories/review-repo");
  const serverSchema = require("../services/seo-schema");
  const clientSchema = loadFrontendSeoSchemaExports();

  // 1. Unit & server/client parity checks for valid & invalid cases
  for (const [doc, expected] of [
    [{ rating: 4.6, rating_count: 3 }, { "@type": "AggregateRating", ratingValue: 4.6, reviewCount: 3 }],
    [{ rating: 5, rating_count: 1 }, { "@type": "AggregateRating", ratingValue: 5, reviewCount: 1 }],
    [{ rating: 1, rating_count: 12 }, { "@type": "AggregateRating", ratingValue: 1, reviewCount: 12 }],
    [{ rating: 4.5, rating_count: 0 }, undefined],
    [{ rating: null, rating_count: 4 }, undefined],
    [{ rating: undefined, rating_count: 4 }, undefined],
    [{ rating: "NaN", rating_count: 4 }, undefined],
    [{ rating: 0.9, rating_count: 4 }, undefined],
    [{ rating: 5.1, rating_count: 4 }, undefined],
    [{ rating: 4.5, rating_count: 2.5 }, undefined],
    [{ rating: 4.5, rating_count: -1 }, undefined],
    [{ rating: 4.5, rating_count: false }, undefined],
    [{ rating: true, rating_count: 2 }, undefined],
  ]) {
    assert.deepEqual(serverSchema.buildAggregateRating(doc), expected);
    assert.deepEqual(
      clientSchema.buildAggregateRating(doc) ? JSON.parse(JSON.stringify(clientSchema.buildAggregateRating(doc))) : undefined,
      expected
    );
  }

  // 2. End-to-end review-repo -> MongoDB -> SSR HTML & /api/seo/product/:slug
  const state = await createMockState();
  await state.db.collection("products").insertOne({
    slug: "p1-zero-reviews-ragi",
    name: "Unreviewed Rating Ragi",
    category: "organic-millets-grains",
    description: "No reviews yet.",
    price: 150,
    mrp: 180,
    stock: 20,
    rating: null,
    rating_count: 0,
    status: "PUBLISHED",
  });
  await state.db.collection("products").insertOne({
    slug: "p1-invalid-rating-dal",
    name: "Invalid Rating Dal",
    category: "organic-pulses-dals",
    description: "Out of bounds rating test.",
    price: 190,
    mrp: 220,
    stock: 15,
    rating: 5.8,
    rating_count: 2,
    status: "PUBLISHED",
  });
  await state.db.collection("products").insertOne({
    slug: "p1-verified-reviewed-turmeric",
    name: "Verified Reviewed Turmeric",
    category: "organic-spices",
    description: "Pure Kandhamal turmeric.",
    price: 220,
    mrp: 260,
    stock: 30,
    rating: null,
    rating_count: 0,
    status: "PUBLISHED",
  });
  await state.db.collection("orders").insertOne({
    order_number: "ORD-P1-REV-1",
    user_id: "user-rev-1",
    items: [{ slug: "p1-verified-reviewed-turmeric", qty: 1 }],
  });
  await state.db.collection("orders").insertOne({
    order_number: "ORD-P1-REV-2",
    user_id: "user-rev-2",
    items: [{ slug: "p1-verified-reviewed-turmeric", qty: 1 }],
  });
  const reviewRepo = createReviewRepo({ db: state.db });
  await reviewRepo.upsertReview(
    "p1-verified-reviewed-turmeric",
    { id: "user-rev-1", display_name: "Aditi" },
    { rating: 5, title: "Fresh aroma", body: "Great quality." }
  );
  await reviewRepo.upsertReview(
    "p1-verified-reviewed-turmeric",
    { id: "user-rev-2", display_name: "Rohan" },
    { rating: 4, title: "Good", body: "Clean packaging." }
  );

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    const zeroSsr = await rawRequest(srv.baseUrl, "/en/product/p1-zero-reviews-ragi");
    assert.equal(zeroSsr.status, 200);
    const zeroLd = extractJsonLdBlocks(zeroSsr.body).find((b) => b.parsed["@type"] === "Product")?.parsed;
    assert.equal(zeroLd.aggregateRating, undefined);

    const invalidSsr = await rawRequest(srv.baseUrl, "/en/product/p1-invalid-rating-dal");
    assert.equal(invalidSsr.status, 200);
    const invalidLd = extractJsonLdBlocks(invalidSsr.body).find((b) => b.parsed["@type"] === "Product")?.parsed;
    assert.equal(invalidLd.aggregateRating, undefined);

    const ratedSsr = await rawRequest(srv.baseUrl, "/en/product/p1-verified-reviewed-turmeric");
    assert.equal(ratedSsr.status, 200);
    const ratedLd = extractJsonLdBlocks(ratedSsr.body).find((b) => b.parsed["@type"] === "Product")?.parsed;
    assert.deepEqual(ratedLd.aggregateRating, {
      "@type": "AggregateRating",
      ratingValue: 4.5,
      reviewCount: 2,
    });

    const seoApi = JSON.parse((await rawRequest(srv.baseUrl, "/api/seo/product/p1-verified-reviewed-turmeric?lang=en")).body);
    assert.equal(seoApi.rating, 4.5);
    assert.equal(seoApi.rating_count, 2);
  } finally {
    await srv.close();
  }
});

test("P3 Phase 3 P1 (Task 2): Recipe structured data converts ISO durations, omits ranges/No cooking, emits HowToStep & NutritionInformation with SSR/client parity", async () => {
  const serverSchema = require("../services/seo-schema");
  const clientSchema = loadFrontendSeoSchemaExports();

  // 1. Duration conversion unit checks across server & client
  for (const [raw, expected] of [
    ["35 min", "PT35M"],
    ["60 min", "PT1H"],
    ["75 min", "PT1H15M"],
    ["90 min", "PT1H30M"],
    ["20 min (plus soaking)", "PT20M"],
    ["10 min (plus 8-10 hours fermenting)", "PT10M"],
    ["1 hr 15 min", "PT1H15M"],
    ["60-70 min", null],
    ["10-15 min", null],
    ["No cooking", null],
    ["about 20 min", null],
    ["0 min", null],
    ["", null],
  ]) {
    assert.equal(serverSchema.toIsoDuration(raw), expected, `server toIsoDuration(${raw})`);
    assert.equal(clientSchema.toIsoDuration(raw), expected, `client toIsoDuration(${raw})`);
  }

  // 2. Seed-data sample contract verification (plus ambiguity omission & heading/empty step exclusion)
  const sampleRecipe = {
    slug: "p1-chhena-poda",
    title: "Traditional Odia Chhena Poda",
    summary: "Baked caramelised cottage cheese dessert.",
    image: "/images/rec-chhena-poda.webp",
    author: "AaharNest Kitchen",
    created_at: "2026-12-04T16:57:38.604950+00:00",
    updated_at: "2026-12-06T09:00:00Z",
    prep: "20 min (plus soaking)",
    cook: "60-70 min", // ambiguous range -> cookTime must be omitted
    total: "75 min",
    servings: "6",
    category: "Sweets",
    cuisine: "Odia",
    ingredients: ["500g fresh chhena", "   ", "4 tbsp jaggery powder"],
    steps: [
      { type: "h", text: "Preparation Heading" }, // heading object -> excluded
      "Knead chhena with jaggery until smooth.",
      "   ", // whitespace -> excluded
      { type: "step", text: "Bake slowly in a greased pan." },
    ],
    nutrition: [
      { label: "Energy", value: "260 kcal" },
      { label: "Protein", value: "9 g" },
      { label: "Fibre", value: "1 g" },
      { label: "Carbs", value: "34 g" },
      { label: "InvalidMetric", value: "approx" },
    ],
  };

  const srvLd = serverSchema.buildRecipeSchema({ recipe: sampleRecipe, origin: "https://aaharnest.com" });
  const cliLd = JSON.parse(
    JSON.stringify(clientSchema.buildRecipeSchema({ recipe: sampleRecipe, origin: "https://aaharnest.com" }))
  );
  assert.deepEqual(cliLd, srvLd);
  assert.equal(srvLd.prepTime, "PT20M");
  assert.equal(srvLd.cookTime, undefined);
  assert.equal(srvLd.totalTime, "PT1H15M");
  assert.equal(srvLd.recipeYield, "6");
  assert.equal(srvLd.recipeCategory, "Sweets");
  assert.equal(srvLd.recipeCuisine, "Odia");
  assert.deepEqual(srvLd.author, { "@type": "Organization", name: "AaharNest Kitchen" });
  assert.equal(srvLd.datePublished, "2026-12-04T16:57:38.604950+00:00");
  assert.equal(srvLd.dateModified, "2026-12-06T09:00:00Z");
  assert.deepEqual(srvLd.recipeIngredient, ["500g fresh chhena", "4 tbsp jaggery powder"]);
  assert.deepEqual(srvLd.recipeInstructions, [
    { "@type": "HowToStep", position: 1, text: "Knead chhena with jaggery until smooth." },
    { "@type": "HowToStep", position: 2, text: "Bake slowly in a greased pan." },
  ]);
  assert.deepEqual(srvLd.nutrition, {
    "@type": "NutritionInformation",
    calories: "260 calories",
    proteinContent: "9 g",
    fiberContent: "1 g",
    carbohydrateContent: "34 g",
  });

  // Minimal recipe with "No cooking" & missing optional fields must omit instead of fabricating
  const minimalRecipe = {
    slug: "p1-no-cook-chuda",
    title: "Chuda Kadali",
    summary: "Quick flattened rice bowl.",
    cook: "No cooking",
    nutrition: [{ label: "Energy", value: "unknown" }],
    steps: [],
    status: "PUBLISHED",
  };
  const minLd = serverSchema.buildRecipeSchema({ recipe: minimalRecipe, origin: "https://aaharnest.com" });
  assert.equal(minLd.cookTime, undefined);
  assert.equal(minLd.author, undefined);
  assert.equal(minLd.datePublished, undefined);
  assert.equal(minLd.nutrition, undefined);
  assert.equal(minLd.recipeInstructions, undefined);

  // 3. End-to-end SSR HTTP verification
  const state = await createMockState();
  await state.db.collection("recipes").insertOne({ ...sampleRecipe, status: "PUBLISHED" });
  await state.db.collection("recipes").insertOne({
    ...minimalRecipe,
    slug: "p1-draft-recipe",
    status: "DRAFT",
  });
  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    const res = await rawRequest(srv.baseUrl, "/en/recipes/p1-chhena-poda");
    assert.equal(res.status, 200);
    const blocks = extractJsonLdBlocks(res.body);
    const recBlock = blocks.find((b) => b.parsed["@type"] === "Recipe")?.parsed;
    assert.deepEqual(recBlock, srvLd);
    assert.ok(blocks.some((b) => b.parsed["@type"] === "BreadcrumbList"));

    const draftRes = await rawRequest(srv.baseUrl, "/en/recipes/p1-draft-recipe");
    assert.equal(draftRes.status, 404);
    assert.equal(extractJsonLdBlocks(draftRes.body).length, 0);
  } finally {
    await srv.close();
  }
});

test("P3 Phase 3 P1 (Task 3): Category CollectionPage + ItemList localize reviewed product URLs, exclude variants/drafts, and match client parity", async () => {
  const serverSchema = require("../services/seo-schema");
  const clientSchema = loadFrontendSeoSchemaExports();

  const state = await createMockState();
  await state.db.collection("categories").insertOne({
    slug: "p1-millets-cat",
    name: "P1 Millets",
    note: "Heirloom Koraput grains.",
    image: "/images/c-millets.webp",
    status: "PUBLISHED",
  });
  const catProds = [
    {
      slug: "p1-ragi-hi",
      name: "Finger Millet",
      category: "p1-millets-cat",
      price: 120,
      mrp: 150,
      stock: 10,
      featured: true,
      sales_count: 50,
      status: "PUBLISHED",
      i18n: { hi: { reviewed: true, name: "रागी", description: "शुद्ध रागी।" } },
    },
    {
      slug: "p1-foxtail-en-only",
      name: "Foxtail Millet",
      category: "p1-millets-cat",
      price: 140,
      mrp: 160,
      stock: 10,
      featured: false,
      sales_count: 20,
      status: "PUBLISHED",
      i18n: { hi: { reviewed: true, name: "नाम केवल" } }, // incomplete name-only Hindi -> must fall back to /en/
    },
    {
      slug: "p1-hidden-noroute-variant",
      name: "Pack Variant No Route",
      category: "p1-millets-cat",
      price: 200,
      stock: 5,
      has_detail_route: false,
      status: "PUBLISHED",
    },
    {
      slug: "p1-canonical-redirect-variant",
      name: "Redirect Variant",
      category: "p1-millets-cat",
      price: 200,
      stock: 5,
      canonical_slug: "p1-ragi-hi",
      status: "PUBLISHED",
    },
    {
      slug: "p1-secondary-variant",
      name: "Secondary Variant",
      category: "p1-millets-cat",
      price: 200,
      stock: 5,
      variant_primary: false,
      status: "PUBLISHED",
    },
    {
      slug: "p1-draft-millet",
      name: "Draft Millet",
      category: "p1-millets-cat",
      price: 180,
      stock: 5,
      status: "DRAFT",
    },
  ];
  for (const prod of catProds) {
    await state.db.collection("products").insertOne(prod);
  }

  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    // 1. /hi/categories/p1-millets-cat uses /hi/product/... for reviewed Hindi & /en/product/... for unreviewed
    const hiCatRes = await rawRequest(srv.baseUrl, "/hi/categories/p1-millets-cat");
    assert.equal(hiCatRes.status, 200);
    const hiBlocks = extractJsonLdBlocks(hiCatRes.body);
    const colLd = hiBlocks.find((b) => b.parsed["@type"] === "CollectionPage")?.parsed;
    assert.ok(colLd);
    assert.equal(colLd.url, "https://aaharnest.com/hi/categories/p1-millets-cat");
    assert.equal(colLd.mainEntity["@type"], "ItemList");
    assert.deepEqual(colLd.mainEntity.itemListElement, [
      {
        "@type": "ListItem",
        position: 1,
        url: "https://aaharnest.com/hi/product/p1-ragi-hi",
        name: "रागी",
      },
      {
        "@type": "ListItem",
        position: 2,
        url: "https://aaharnest.com/en/product/p1-foxtail-en-only",
        name: "Foxtail Millet",
      },
    ]);
    assert.ok(hiBlocks.some((b) => b.parsed["@type"] === "BreadcrumbList"));

    // Verify client buildCategorySchema matches SSR identically even when given unfiltered list
    const cliCol = JSON.parse(
      JSON.stringify(
        clientSchema.buildCategorySchema({
          origin: "https://aaharnest.com",
          lang: "hi",
          category: { slug: "p1-millets-cat", name: "P1 Millets", note: "Heirloom Koraput grains." },
          products: catProds.filter((p) => p.status === "PUBLISHED" && p.variant_primary !== false),
          canonicalUrl: "https://aaharnest.com/hi/categories/p1-millets-cat",
        })
      )
    );
    assert.deepEqual(cliCol, colLd);

    // 2. Categories Index (/en/categories) matches shared Desktop/Mobile index title, desc & CollectionPage + BreadcrumbList
    const idxRes = await rawRequest(srv.baseUrl, "/en/categories");
    assert.equal(idxRes.status, 200);
    assert.match(idxRes.body, /<title>Categories · AaharNest<\/title>/);
    assert.ok(idxRes.body.includes(clientSchema.CATEGORIES_INDEX_DESCRIPTION));
    const idxBlocks = extractJsonLdBlocks(idxRes.body);
    const idxCol = idxBlocks.find((b) => b.parsed["@type"] === "CollectionPage")?.parsed;
    assert.ok(idxCol);
    assert.equal(idxCol.mainEntity["@type"], "ItemList");
    assert.ok(idxCol.mainEntity.numberOfItems <= 30);
    assert.ok(idxBlocks.some((b) => b.parsed["@type"] === "BreadcrumbList"));

    const shopSrc = fs.readFileSync(path.resolve(__dirname, "../../frontend/src/pages/Shop.jsx"), "utf8");
    const mobileCatSrc = fs.readFileSync(
      path.resolve(__dirname, "../../frontend/src/components/mobile/MobileCategories.jsx"),
      "utf8"
    );
    assert.ok(shopSrc.includes("buildCategoriesIndexSeoArgs"));
    assert.ok(mobileCatSrc.includes("buildCategoriesIndexSeoArgs"));
    assert.ok(!shopSrc.includes("/en/product/${p.slug}"));
  } finally {
    await srv.close();
  }
});

test("P3 Phase 3 P1 (Task 4 & 5): Article schema parity, unsafe image rejection, no fabricated author/date, and hydration SSR preservation", async () => {
  const serverSchema = require("../services/seo-schema");
  const clientSchema = loadFrontendSeoSchemaExports();

  const fullArticle = {
    slug: "p1-soaking-grains",
    title: "Why We Soak Grains",
    seo_title: "Soaking Heritage Grains — AaharNest",
    summary: "Ancient soaking practice explained.",
    image: "/images/hero-idli.webp",
    author: "AaharNest Editorial Team",
    created_at: "2026-10-01T00:00:00Z",
    updated_at: "2026-11-15T12:00:00Z",
    status: "PUBLISHED",
    i18n: { hi: { reviewed: true, title: "अनाज भिगोना", summary: "संपूर्ण विवरण।" } },
  };
  const srvArtLd = serverSchema.buildArticleSchema({
    article: fullArticle,
    origin: "https://aaharnest.com",
    canonicalUrl: "https://aaharnest.com/hi/articles/p1-soaking-grains",
  });
  const cliArtLd = JSON.parse(
    JSON.stringify(
      clientSchema.buildArticleSchema({
        article: fullArticle,
        origin: "https://aaharnest.com",
        canonicalUrl: "https://aaharnest.com/hi/articles/p1-soaking-grains",
      })
    )
  );
  assert.deepEqual(cliArtLd, srvArtLd);
  assert.equal(srvArtLd.headline, "Soaking Heritage Grains — AaharNest");
  assert.equal(srvArtLd.image, "https://aaharnest.com/images/dish-idli.webp");
  assert.deepEqual(srvArtLd.author, { "@type": "Organization", name: "AaharNest Editorial Team" });
  assert.equal(srvArtLd.publisher.logo.url, "https://aaharnest.com/icon-512.png");
  assert.equal(srvArtLd.mainEntityOfPage, "https://aaharnest.com/hi/articles/p1-soaking-grains");

  // Unsafe image URL and missing author/dates must be omitted cleanly without fabrication
  const unsafeArticle = {
    slug: "p1-unsafe-img-article",
    title: "Minimal Safe Article",
    summary: "Clean summary.",
    image: "javascript:alert(1)",
  };
  const unsafeArtLd = serverSchema.buildArticleSchema({
    article: unsafeArticle,
    origin: "https://aaharnest.com",
    canonicalUrl: "https://aaharnest.com/en/articles/p1-unsafe-img-article",
  });
  assert.equal(unsafeArtLd.image, undefined);
  assert.equal(unsafeArtLd.author, undefined);
  assert.equal(unsafeArtLd.datePublished, undefined);
  assert.equal(unsafeArtLd.dateModified, undefined);

  // SSR integration check + draft exclusion + useSEO async SSR preservation check
  const state = await createMockState();
  await state.db.collection("articles").insertOne(fullArticle);
  await state.db.collection("articles").insertOne({
    slug: "p1-draft-article",
    title: "Draft Article",
    summary: "Hidden.",
    status: "DRAFT",
  });
  const srv = await startServer({
    dbState: state,
    envOverrides: { APP_ENV: "production", APP_URL: "https://aaharnest.com" },
  });
  try {
    const hiRes = await rawRequest(srv.baseUrl, "/hi/articles/p1-soaking-grains");
    assert.equal(hiRes.status, 200);
    const hiArtLd = extractJsonLdBlocks(hiRes.body).find((b) => b.parsed["@type"] === "Article")?.parsed;
    assert.deepEqual(hiArtLd, srvArtLd);

    const draftRes = await rawRequest(srv.baseUrl, "/en/articles/p1-draft-article");
    assert.equal(draftRes.status, 404);
    assert.equal(extractJsonLdBlocks(draftRes.body).length, 0);

    const commonSrc = fs.readFileSync(path.resolve(__dirname, "../../frontend/src/components/common.jsx"), "utf8");
    assert.ok(commonSrc.includes("if (!title && !description && !blocks.length && !noindex) return;"));
  } finally {
    await srv.close();
  }
});
