const fs = require("fs");
const path = require("path");
const { presentProduct } = require("../catalog-logic");
const {
  LANGS,
  OG_LOCALE,
  DEFAULT_PROD_ORIGIN,
  normalizeOrigin,
  reviewedLangs,
} = require("./seo-origin");

const DB_TIMEOUT_MS = 1500;
const CONFIG_CACHE_TTL_MS = 15000;

const HOME_TITLE = "AaharNest — Know Your Food. Choose with Confidence.";
const HOME_DESC_DESKTOP =
  "A trusted Indian marketplace to discover thoughtfully sourced Indian pantry staples from Odisha — millets, dals, flours, spices and cold-pressed oils — with clear labels, honest ingredients and traditional recipes.";
const CUSTOMER_CARE_EMAIL = "customercare@aaharnest.com";

function buildOrganizationSchema(origin) {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "AaharNest",
    slogan: "Know your food. Choose with confidence.",
    url: origin,
    logo: {
      "@type": "ImageObject",
      url: `${origin}/icon-512.png`,
    },
    contactPoint: {
      "@type": "ContactPoint",
      email: CUSTOMER_CARE_EMAIL,
      contactType: "customer service",
    },
  };
}

function buildWebSiteSchema(origin, lang = "en") {
  const safeLang = LANGS.includes(lang) ? lang : "en";
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "AaharNest",
    url: origin,
    potentialAction: {
      "@type": "SearchAction",
      target: `${origin}/${safeLang}/shop?q={search_term_string}`,
      "query-input": "required name=search_term_string",
    },
  };
}

const STATIC_PUBLIC_ROUTES = {
  "/shop": {
    title: "Shop · Organic Indian Food Products | AaharNest",
    description:
      "Shop organic Indian food — millets, dals, flours, spices, seeds, cold-pressed oils, teas and healthy snacks from AaharNest.",
  },
  "/categories": {
    title: "Categories · AaharNest",
  },
  "/daily-deals": {
    title: "Today's Deals · AaharNest",
    description:
      "A small, hand-picked set of flash prices chosen by our team. These deal prices are exclusive to this page — you won't find them on Shop or Categories.",
  },
  "/top-picks": {
    title: "Customer Favourites · AaharNest",
    description:
      "The staples our customers reorder every month. Only products our team has marked as genuine top sellers appear here — this is not the full catalogue.",
  },
  "/fresh-arrivals": {
    title: "Fresh Arrivals · AaharNest",
    description:
      "Only the newest additions to the AaharNest shelves — small-batch sourcing and seasonal picks you haven't tried yet.",
  },
  "/combo-packs": {
    title: "Combo Boxes · AaharNest",
    description:
      "Every item on this page is a complete bundle, never a single product. Each box groups complementary staples at a kinder price than buying each one separately.",
  },
  "/build-your-combo": {
    title: "Build Your Combo Box · AaharNest",
    description: "Pick millets, dals and spices for your own combo box — 5% off with 3 items, 10% off with 5.",
  },
  "/recipes": {
    title: "Authentic Odia Recipes · AaharNest",
    description:
      "Traditional recipes from Odisha — chakuli pitha, ghuguni, dahi pakhala, dalma, santula, besara, khechedi, chhena poda — grouped by breakfast, lunch, dinner and snacks.",
  },
  "/articles": {
    title: "Articles · AaharNest",
    description: "Nutrition, wellness and Indian food guides from AaharNest.",
  },
  "/nutrition": { title: "Nutrition · AaharNest" },
  "/why-aaharnest": { title: "Why AaharNest · AaharNest" },
  "/made-in-india": { title: "Made in India · AaharNest" },
  "/odisha-heritage": {
    title: "A Taste of Odisha · AaharNest",
    description: "A short illustrated story of Odisha's everyday food staples — mandia, rice, dals, mustard and more.",
  },
  "/farmers": {
    title: "Our Farmers in Odisha · AaharNest",
    description:
      "Every AaharNest product is sourced from organic farms in Odisha — Koraput, Kandhamal, Rayagada, Kalahandi, Mayurbhanj and Sundargarh. See where your food grows.",
  },
  "/community": { title: "Community · AaharNest" },
  "/about": {
    title: "About · AaharNest",
    description:
      "AaharNest helps you discover organic Indian pantry staples with clear labels, verified sourcing from Odisha and traditional recipes to cook with confidence.",
  },
  "/support": { title: "Support · AaharNest" },
  "/faq": {
    title: "FAQ · AaharNest",
    description:
      "Answers on AaharNest orders, payment, pan-India delivery, returns, refunds, cancellations, account privacy, Odisha sourcing and our health-tip policy.",
  },
  "/grievance": {
    title: "Grievance Redressal · AaharNest",
    description:
      "How to escalate a complaint at AaharNest: support chat, support desk, Grievance Officer and the National Consumer Helpline, with published response timelines.",
  },
};

const LEGAL_ROUTE_DEFAULTS = {
  "/privacy": {
    dbSlug: "privacy",
    title: "Privacy Policy · AaharNest",
    description:
      "This policy explains what AaharNest collects, why, how long we keep it and what you can ask us to do with it.",
  },
  "/terms": {
    dbSlug: "terms",
    title: "Terms & Conditions · AaharNest",
    description: "These terms govern your use of AaharNest. By browsing the site or placing an order you accept them.",
  },
  "/shipping": {
    dbSlug: "shipping",
    title: "Shipping & Delivery Policy · AaharNest",
    description: "Everything we sell is sourced in Odisha, packed in India and shipped pan-India through our courier partners.",
  },
  "/refund-policy": {
    dbSlug: "returns",
    title: "Return & Refund Policy · AaharNest",
    description: "Read AaharNest's 48-hour food return window, replacement options, and refund initiation timelines.",
  },
  "/cancellation": {
    dbSlug: "cancellation",
    title: "Cancellation Policy · AaharNest",
    description: "You can cancel an AaharNest order yourself right up to the moment it is packed, at no cost.",
  },
  "/disclaimer": {
    dbSlug: "disclaimer",
    title: "Health & Content Disclaimer · AaharNest",
    description:
      "AaharNest sells food, not medicine. General nutrition information is not medical advice or a treatment claim.",
  },
};

const PRIVATE_STATIC_TITLES = {
  "/auth": "Sign in · AaharNest",
  "/cart": "Your Cart · AaharNest",
  "/checkout": "Confirm Details · AaharNest",
  "/admin": "Admin Studio · AaharNest",
};

const ACCOUNT_SUBROUTES = new Set([
  "profile",
  "payments",
  "coins",
  "orders",
  "wishlist",
  "saved",
  "addresses",
  "notifications",
  "security",
  "privacy",
]);

const PRODUCT_SSR_PROJECTION = {
  _id: 0,
  slug: 1,
  name: 1,
  short_description: 1,
  description: 1,
  image: 1,
  images: 1,
  price: 1,
  mrp: 1,
  stock: 1,
  out_of_stock: 1,
  deal_price: 1,
  deal_start_at: 1,
  deal_end_at: 1,
  deal_badge: 1,
  deal_stock: 1,
  sku: 1,
  gtin: 1,
  brand: 1,
  category: 1,
  seo: 1,
  seo_noindex: 1,
  seo_title: 1,
  seo_description: 1,
  seo_faqs: 1,
  canonical_slug: 1,
  has_detail_route: 1,
  variant_group: 1,
  variant_primary: 1,
  i18n: 1,
};

const CATEGORY_SSR_PROJECTION = {
  _id: 0,
  slug: 1,
  name: 1,
  note: 1,
  image: 1,
  seo: 1,
};

const RECIPE_SSR_PROJECTION = {
  _id: 0,
  slug: 1,
  title: 1,
  summary: 1,
  image: 1,
  ingredients: 1,
  total: 1,
  category: 1,
  author: 1,
  seo: 1,
  i18n: 1,
};

const ARTICLE_SSR_PROJECTION = {
  _id: 0,
  slug: 1,
  title: 1,
  summary: 1,
  image: 1,
  author: 1,
  seo_title: 1,
  seo_description: 1,
  created_at: 1,
  updated_at: 1,
  seo: 1,
  i18n: 1,
};

const templateCache = new Map();
let siteConfigCache = new WeakMap();

function clearSeoHtmlCaches() {
  templateCache.clear();
  siteConfigCache = new WeakMap();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonLd(data) {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function sanitizeVerificationToken(raw) {
  let s = String(raw || "").trim();
  if (!s) return null;
  const contentMatch = s.match(/content=["']([^"']+)["']/i);
  if (contentMatch) {
    s = contentMatch[1].trim();
  }
  if (!s || s.length > 256 || !/^[A-Za-z0-9_\-=.]+$/.test(s)) {
    return null;
  }
  return s;
}

function sanitizeImageUrl(raw, origin) {
  const s = String(raw || "").trim();
  if (!s) return `${origin}/og.jpg`;
  if (s.startsWith("/") && !s.startsWith("//")) {
    return `${origin}${s}`;
  }
  try {
    const parsed = new URL(s);
    if (!["http:", "https:"].includes(parsed.protocol)) return `${origin}/og.jpg`;
    if (parsed.username || parsed.password) return `${origin}/og.jpg`;
    if (!parsed.hostname || parsed.origin === "null") return `${origin}/og.jpg`;
    return parsed.href;
  } catch {
    return `${origin}/og.jpg`;
  }
}

function ensureBrandTitle(raw) {
  const t = String(raw || "").trim();
  if (!t) return "AaharNest";
  return t.includes("AaharNest") ? t : `${t} · AaharNest`;
}

function decodeSlugSegment(seg) {
  try {
    const decoded = decodeURIComponent(String(seg || "")).trim();
    if (!decoded || decoded.includes("/") || decoded.includes("\\")) return null;
    return decoded;
  } catch {
    return null;
  }
}

function sanitizeSlugCandidate(raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > 200) return null;
  if (/[\s\/\\?#:\u0000-\u001f\u007f@]|\.\./.test(s)) return null;
  return s;
}

function buildSafeRedirectQuery(originalUrl) {
  const rawUrl = String(originalUrl || "");
  const qIndex = rawUrl.indexOf("?");
  if (qIndex < 0) return "";
  const rawQuery = rawUrl.slice(qIndex + 1);
  if (!rawQuery || rawQuery.length > 512 || /[\r\n\u0000-\u001f\u007f]/.test(rawQuery)) {
    return "";
  }
  const sp = new URLSearchParams(rawQuery);
  const serialized = sp.toString();
  if (!serialized || serialized.length > 512) return "";
  return `?${serialized}`;
}

async function resolveProductRouting(db, raw) {
  const rawCanonical = String(raw?.seo?.canonical_slug || raw?.canonical_slug || "").trim();
  const hasDistinctCanonical = Boolean(rawCanonical && rawCanonical !== raw.slug);
  const isNoRoute = raw?.has_detail_route === false;

  if (!hasDistinctCanonical && !isNoRoute) {
    return { action: "render" };
  }

  let candidateSlug = null;
  if (hasDistinctCanonical) {
    candidateSlug = sanitizeSlugCandidate(rawCanonical);
    if (!candidateSlug) {
      return { action: "notFound" };
    }
  } else if (isNoRoute && raw?.variant_primary === false && raw?.variant_group && raw.variant_group !== raw.slug) {
    const parent = await withDbTimeout(
      db.collection("products").findOne(
        {
          status: "PUBLISHED",
          slug: { $ne: raw.slug },
          $or: [
            { variant_group: raw.variant_group, variant_primary: { $ne: false } },
            { slug: raw.variant_group },
          ],
        },
        { projection: { _id: 0, slug: 1, has_detail_route: 1, canonical_slug: 1, seo: 1 } }
      )
    );
    if (parent) {
      const parentCanon = String(parent.seo?.canonical_slug || parent.canonical_slug || "").trim();
      if (parent.has_detail_route !== false && (!parentCanon || parentCanon === parent.slug)) {
        return { action: "redirect", targetSlug: parent.slug };
      }
    }
    return { action: "notFound" };
  } else {
    return { action: "notFound" };
  }

  const target = await withDbTimeout(
    db
      .collection("products")
      .findOne(
        { slug: candidateSlug, status: "PUBLISHED" },
        { projection: { _id: 0, slug: 1, has_detail_route: 1, canonical_slug: 1, seo: 1 } }
      )
  );
  if (!target || target.has_detail_route === false) {
    return { action: "notFound" };
  }
  const targetCanon = String(target.seo?.canonical_slug || target.canonical_slug || "").trim();
  if (targetCanon && targetCanon !== target.slug) {
    return { action: "notFound" };
  }
  return { action: "redirect", targetSlug: target.slug };
}

function withDbTimeout(promise, ms = DB_TIMEOUT_MS) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error("Database query timed out");
      err.code = "SEO_DB_TIMEOUT";
      reject(err);
    }, ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function prepareTemplateHtml(rawHtml) {
  return String(rawHtml)
    .replace(/<title>[\s\S]*?<\/title>/gi, "")
    .replace(/<meta\b[^>]*\bname=["']description["'][^>]*\/?>/gi, "")
    .replace(/<meta\b[^>]*\bproperty=["']og:title["'][^>]*\/?>/gi, "")
    .replace(/<meta\b[^>]*\bproperty=["']og:description["'][^>]*\/?>/gi, "");
}

function getPreparedTemplate(buildDir) {
  const indexPath = path.join(buildDir, "index.html");
  let stat;
  try {
    stat = fs.statSync(indexPath);
  } catch {
    return null;
  }
  const cached = templateCache.get(indexPath);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return cached.preparedHtml;
  }
  const rawHtml = fs.readFileSync(indexPath, "utf8");
  const preparedHtml = prepareTemplateHtml(rawHtml);
  templateCache.set(indexPath, { mtimeMs: stat.mtimeMs, preparedHtml });
  return preparedHtml;
}

async function getPublicSiteConfig(config, db) {
  const fallbackOrigin = normalizeOrigin(config?.appUrl) || DEFAULT_PROD_ORIGIN;
  if (!db) {
    return {
      origin: fallbackOrigin,
      googleVerification: null,
      bingVerification: null,
      degraded: true,
    };
  }

  const now = Date.now();
  const cached = siteConfigCache.get(db);
  if (cached && cached.expiresAt > now && cached.fallbackOrigin === fallbackOrigin) {
    return cached.value;
  }

  try {
    const rows = await withDbTimeout(
      db
        .collection("app_config")
        .find(
          { key: { $in: ["site_integrations", "seo_studio"] } },
          {
            projection: {
              _id: 0,
              key: 1,
              search_console_verification: 1,
              bing_verification: 1,
              live_site_url: 1,
            },
          }
        )
        .toArray()
    );

    const byKey = new Map(rows.map((r) => [r.key, r]));
    const integrations = byKey.get("site_integrations") || {};
    const seoStudio = byKey.get("seo_studio") || {};
    const origin = normalizeOrigin(seoStudio.live_site_url) || fallbackOrigin;

    const value = {
      origin,
      googleVerification: sanitizeVerificationToken(integrations.search_console_verification),
      bingVerification: sanitizeVerificationToken(integrations.bing_verification),
      degraded: false,
    };
    siteConfigCache.set(db, {
      expiresAt: now + CONFIG_CACHE_TTL_MS,
      fallbackOrigin,
      value,
    });
    return value;
  } catch {
    return {
      origin: fallbackOrigin,
      googleVerification: null,
      bingVerification: null,
      degraded: true,
    };
  }
}

function buildHeadTags(meta) {
  const tags = [];
  const fullTitle = ensureBrandTitle(meta.title);
  tags.push(`<title>${escapeHtml(fullTitle)}</title>`);

  const robots = meta.robots || "index, follow, max-image-preview:large";
  tags.push(`<meta name="robots" content="${escapeHtml(robots)}"/>`);

  if (meta.description) {
    tags.push(`<meta name="description" content="${escapeHtml(meta.description)}"/>`);
  }

  if (meta.canonical) {
    tags.push(`<link rel="canonical" href="${escapeHtml(meta.canonical)}"/>`);
  }

  if (Array.isArray(meta.langs) && meta.langs.length > 1 && meta.subPath !== undefined) {
    for (const h of [...meta.langs, "x-default"]) {
      const targetLang = h === "x-default" ? "en" : h;
      const href = `${meta.origin}/${targetLang}${meta.subPath}`;
      tags.push(
        `<link rel="alternate" hreflang="${escapeHtml(h)}" href="${escapeHtml(href)}" data-seo-hreflang="1"/>`
      );
    }
  }

  if (meta.googleVerification) {
    tags.push(
      `<meta id="runtime-google-verification" name="google-site-verification" content="${escapeHtml(meta.googleVerification)}"/>`
    );
  }
  if (meta.bingVerification) {
    tags.push(
      `<meta id="runtime-bing-verification" name="msvalidate.01" content="${escapeHtml(meta.bingVerification)}"/>`
    );
  }

  const ogUrl = meta.canonical || `${meta.origin}${meta.reqPath || "/"}`;
  const ogImg = sanitizeImageUrl(meta.image, meta.origin);
  const ogType = meta.type || "website";
  const ogLocale = OG_LOCALE[meta.lang] || "en_IN";

  tags.push(`<meta property="og:title" content="${escapeHtml(fullTitle)}"/>`);
  tags.push(`<meta name="twitter:title" content="${escapeHtml(fullTitle)}"/>`);
  if (meta.description) {
    tags.push(`<meta property="og:description" content="${escapeHtml(meta.description)}"/>`);
    tags.push(`<meta name="twitter:description" content="${escapeHtml(meta.description)}"/>`);
  }
  tags.push(`<meta property="og:url" content="${escapeHtml(ogUrl)}"/>`);
  tags.push(`<meta property="og:type" content="${escapeHtml(ogType)}"/>`);
  tags.push(`<meta property="og:image" content="${escapeHtml(ogImg)}"/>`);
  tags.push(`<meta property="og:site_name" content="AaharNest"/>`);
  tags.push(`<meta property="og:locale" content="${escapeHtml(ogLocale)}"/>`);
  tags.push(`<meta name="twitter:card" content="summary_large_image"/>`);
  tags.push(`<meta name="twitter:image" content="${escapeHtml(ogImg)}"/>`);

  const ldList = Array.isArray(meta.jsonLd) ? meta.jsonLd.filter(Boolean) : meta.jsonLd ? [meta.jsonLd] : [];
  for (const item of ldList) {
    tags.push(`<script type="application/ld+json" data-ssr-seo-ld="1">${safeJsonLd(item)}</script>`);
  }

  return tags.join("");
}

function renderHtmlDocument(templateHtml, meta) {
  const htmlLang = LANGS.includes(meta.lang) ? meta.lang : "en";
  const headMarkup = buildHeadTags(meta);
  const withLang = templateHtml.replace(
    /<html\b([^>]*?)\blang=["'][^"']*["']([^>]*)>/i,
    (_m, before, after) => `<html${before}lang="${escapeHtml(htmlLang)}"${after}>`
  );
  return withLang.replace(/<\/head>/i, () => `${headMarkup}</head>`);
}

function normalizeArticleImage(img) {
  return img === "/images/hero-idli.webp" ? "/images/dish-idli.webp" : img;
}

function buildBreadcrumbs(origin, lang, items) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      name: item.name,
      item: `${origin}/${lang}${item.path}`,
    })),
  };
}

async function resolveHtmlPageRaw({ req, config, db }) {
  const site = await getPublicSiteConfig(config, db);
  const { origin, googleVerification, bingVerification } = site;
  const reqPath = req.path || "/";

  const baseMeta = (overrides = {}) => ({
    status: 200,
    noStore: !config.isProd,
    lang: "en",
    origin,
    reqPath,
    googleVerification,
    bingVerification,
    robots: "index, follow, max-image-preview:large",
    langs: [],
    ...overrides,
  });

  const notFoundMeta = (lang = "en") =>
    baseMeta({
      status: 404,
      noStore: true,
      lang,
      title: "Not found · AaharNest",
      robots: "noindex, nofollow",
      canonical: null,
      langs: [],
    });

  const unavailableMeta = (lang = "en") =>
    baseMeta({
      status: 503,
      noStore: true,
      retryAfter: "30",
      lang,
      title: "Service temporarily unavailable · AaharNest",
      robots: "noindex, nofollow",
      canonical: null,
      langs: [],
    });

  // 1. Admin Studio routes (/studio, /studio/*)
  if (reqPath === "/studio" || reqPath.startsWith("/studio/")) {
    return baseMeta({
      status: 200,
      noStore: true,
      title: "AaharNest Admin Studio",
      robots: "noindex, nofollow",
      canonical: null,
      langs: [],
    });
  }

  // 2. Root / and /index.html resolve with /en Homepage metadata & canonical
  if (reqPath === "/" || reqPath === "/index.html") {
    return baseMeta({
      status: 200,
      lang: "en",
      subPath: "",
      canonical: `${origin}/en`,
      langs: LANGS,
      title: HOME_TITLE,
      description: HOME_DESC_DESKTOP,
      jsonLd: [buildOrganizationSchema(origin), buildWebSiteSchema(origin, "en")],
    });
  }

  const parts = reqPath.split("/").filter(Boolean);
  const lang = parts[0];
  if (!LANGS.includes(lang)) {
    return notFoundMeta("en");
  }

  const subParts = parts.slice(1);
  const subPath = subParts.length ? `/${subParts.join("/")}` : "";

  // 3. Localized Homepage /:lang
  if (subParts.length === 0) {
    return baseMeta({
      status: 200,
      lang,
      subPath: "",
      canonical: `${origin}/${lang}`,
      langs: LANGS,
      title: HOME_TITLE,
      description: HOME_DESC_DESKTOP,
      jsonLd: [buildOrganizationSchema(origin), buildWebSiteSchema(origin, lang)],
    });
  }

  // 4. Internal Shop Search / Shop Landing /:lang/shop
  if (subPath === "/shop") {
    const hasSearchQuery = Boolean(String(req.query?.q || "").trim());
    return baseMeta({
      status: 200,
      noStore: !config.isProd || hasSearchQuery,
      lang,
      subPath,
      canonical: `${origin}/${lang}/shop`,
      langs: hasSearchQuery ? [] : LANGS,
      robots: hasSearchQuery ? "noindex, follow" : "index, follow, max-image-preview:large",
      ...STATIC_PUBLIC_ROUTES["/shop"],
    });
  }

  // 5. Private & Transactional Routes (zero DB lookups; never enumerate users/orders)
  if (PRIVATE_STATIC_TITLES[subPath]) {
    return baseMeta({
      status: 200,
      noStore: true,
      lang,
      subPath,
      canonical: `${origin}/${lang}${subPath}`,
      title: PRIVATE_STATIC_TITLES[subPath],
      robots: "noindex, nofollow",
      langs: [],
    });
  }
  if (subParts.length === 2 && subParts[0] === "order" && subParts[1].length > 0) {
    return baseMeta({
      status: 200,
      noStore: true,
      lang,
      subPath,
      canonical: `${origin}/${lang}${subPath}`,
      title: "Order Details · AaharNest",
      robots: "noindex, nofollow",
      langs: [],
    });
  }
  if (
    subParts[0] === "account" &&
    (subParts.length === 1 || (subParts.length === 2 && ACCOUNT_SUBROUTES.has(subParts[1])))
  ) {
    return baseMeta({
      status: 200,
      noStore: true,
      lang,
      subPath,
      canonical: `${origin}/${lang}${subPath}`,
      title: "My Account · AaharNest",
      robots: "noindex, nofollow",
      langs: [],
    });
  }

  // 6. Public Static Informational Pages
  if (STATIC_PUBLIC_ROUTES[subPath]) {
    return baseMeta({
      status: 200,
      noStore: !config.isProd || site.degraded,
      lang,
      subPath,
      canonical: `${origin}/${lang}${subPath}`,
      langs: LANGS,
      ...STATIC_PUBLIC_ROUTES[subPath],
    });
  }

  // 7. Public Legal Pages (with optional CMS override title/intro)
  if (LEGAL_ROUTE_DEFAULTS[subPath]) {
    const def = LEGAL_ROUTE_DEFAULTS[subPath];
    let title = def.title;
    let description = def.description;
    let degraded = site.degraded;
    if (db) {
      try {
        const doc = await withDbTimeout(
          db.collection("legal_pages").findOne({ slug: def.dbSlug }, { projection: { _id: 0, "published.title": 1, "published.intro": 1 } })
        );
        if (doc?.published?.title) {
          title = `${doc.published.title} · AaharNest`;
        }
        if (doc?.published?.intro) {
          description = String(doc.published.intro).slice(0, 180);
        }
      } catch {
        degraded = true;
      }
    }
    return baseMeta({
      status: 200,
      noStore: !config.isProd || degraded,
      lang,
      subPath,
      canonical: `${origin}/${lang}${subPath}`,
      langs: LANGS,
      title,
      description,
    });
  }

  // 8. Dynamic DB-Resolved Public Detail Pages
  if (subParts.length === 2 && ["product", "categories", "recipes", "articles"].includes(subParts[0])) {
    const kind = subParts[0];
    const slug = decodeSlugSegment(subParts[1]);
    if (!slug) return notFoundMeta(lang);
    if (!db) return unavailableMeta(lang);

    try {
      if (kind === "product") {
        const raw = await withDbTimeout(
          db.collection("products").findOne({ slug, status: "PUBLISHED" }, { projection: PRODUCT_SSR_PROJECTION })
        );
        if (!raw) return notFoundMeta(lang);

        const routing = await resolveProductRouting(db, raw);
        if (routing.action === "notFound") {
          return notFoundMeta(lang);
        }
        if (routing.action === "redirect") {
          const safeQuery = buildSafeRedirectQuery(req.originalUrl);
          return baseMeta({
            status: 301,
            noStore: !config.isProd,
            lang,
            redirectLocation: `/${lang}/product/${encodeURIComponent(routing.targetSlug)}${safeQuery}`,
          });
        }

        const p = presentProduct(raw, new Date());
        const langs = reviewedLangs(raw, "product");
        const tr = lang !== "en" && langs.includes(lang) && raw.i18n?.[lang]?.reviewed ? raw.i18n[lang] : null;
        const name = tr?.name || p.name;
        const desc =
          raw.seo?.meta_description ||
          raw.seo_description ||
          tr?.description ||
          tr?.short_description ||
          raw.short_description ||
          String(p.description || "").slice(0, 160);
        const noindex = Boolean(raw.seo?.noindex || raw.seo_noindex);
        const canonLang = langs.includes(lang) ? lang : "en";
        const canonical = `${origin}/${canonLang}/product/${encodeURIComponent(p.slug)}`;

        let categoryName = p.category || "";
        if (p.category) {
          const catDoc = await withDbTimeout(
            db.collection("categories").findOne({ slug: p.category, status: "PUBLISHED" }, { projection: { _id: 0, name: 1 } })
          );
          if (catDoc?.name) categoryName = catDoc.name;
        }

        const images = (Array.isArray(p.images) && p.images.length ? p.images : [p.image])
          .filter(Boolean)
          .map((u) => sanitizeImageUrl(u, origin));
        const productLd = {
          "@context": "https://schema.org",
          "@type": "Product",
          name,
          url: canonical,
          image: images.length ? images : [`${origin}/og.jpg`],
          description: tr?.description || p.description || desc,
          ...(p.sku ? { sku: p.sku } : {}),
          ...(p.gtin ? { gtin: p.gtin } : {}),
          brand: { "@type": "Brand", name: p.brand || "AaharNest" },
          offers: {
            "@type": "Offer",
            url: canonical,
            price: p.price,
            priceCurrency: "INR",
            itemCondition: "https://schema.org/NewCondition",
            availability: !p.out_of_stock && p.stock > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
          },
        };
        const ldBlocks = [productLd];
        if (Array.isArray(raw.seo_faqs) && raw.seo_faqs.length) {
          ldBlocks.push({
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: raw.seo_faqs.map((f) => ({
              "@type": "Question",
              name: f.q,
              acceptedAnswer: { "@type": "Answer", text: f.a },
            })),
          });
        }
        ldBlocks.push(
          buildBreadcrumbs(origin, lang, [
            { name: "Home", path: "" },
            ...(p.category ? [{ name: categoryName, path: `/categories/${encodeURIComponent(p.category)}` }] : []),
            { name, path: `/product/${encodeURIComponent(p.slug)}` },
          ])
        );

        return baseMeta({
          status: 200,
          noStore: !config.isProd || noindex,
          lang,
          subPath: `/product/${encodeURIComponent(p.slug)}`,
          canonical,
          title: raw.seo?.seo_title || raw.seo_title || `${name} · AaharNest`,
          description: desc,
          robots: noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large",
          langs: noindex ? [] : langs,
          image: p.image,
          type: "product",
          jsonLd: ldBlocks,
        });
      }

      if (kind === "categories") {
        const cat = await withDbTimeout(
          db.collection("categories").findOne({ slug, status: "PUBLISHED" }, { projection: CATEGORY_SSR_PROJECTION })
        );
        if (!cat) return notFoundMeta(lang);
        const noindex = Boolean(cat.seo?.noindex);
        const canonical = `${origin}/${lang}/categories/${encodeURIComponent(cat.slug)}`;
        return baseMeta({
          status: 200,
          noStore: !config.isProd || noindex,
          lang,
          subPath: `/categories/${encodeURIComponent(cat.slug)}`,
          canonical,
          title: cat.seo?.seo_title || `${cat.name} · AaharNest`,
          description: cat.seo?.meta_description || cat.note || "",
          robots: noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large",
          langs: noindex ? [] : LANGS,
          image: cat.image,
          jsonLd: [
            {
              "@context": "https://schema.org",
              "@type": "CollectionPage",
              name: cat.name,
              ...(cat.note ? { description: cat.note } : {}),
              url: canonical,
            },
            buildBreadcrumbs(origin, lang, [
              { name: "Home", path: "" },
              { name: "Categories", path: "/categories" },
              { name: cat.name, path: `/categories/${encodeURIComponent(cat.slug)}` },
            ]),
          ],
        });
      }

      if (kind === "recipes") {
        const recipe = await withDbTimeout(
          db.collection("recipes").findOne({ slug, status: "PUBLISHED" }, { projection: RECIPE_SSR_PROJECTION })
        );
        if (!recipe) return notFoundMeta(lang);
        const noindex = Boolean(recipe.seo?.noindex);
        const langs = noindex ? [] : reviewedLangs(recipe, "recipe");
        const canonLang = langs.includes(lang) ? lang : "en";
        const canonical = `${origin}/${canonLang}/recipes/${encodeURIComponent(recipe.slug)}`;
        const recipeLd = {
          "@context": "https://schema.org",
          "@type": "Recipe",
          name: recipe.title,
          image: sanitizeImageUrl(recipe.image, origin),
          ...(recipe.summary ? { description: recipe.summary } : {}),
          ...(Array.isArray(recipe.ingredients) && recipe.ingredients.length ? { recipeIngredient: recipe.ingredients } : {}),
          ...(recipe.total ? { totalTime: recipe.total } : {}),
        };
        return baseMeta({
          status: 200,
          noStore: !config.isProd || noindex,
          lang,
          subPath: `/recipes/${encodeURIComponent(recipe.slug)}`,
          canonical,
          title: recipe.seo?.seo_title || `${recipe.title} · AaharNest`,
          description: recipe.seo?.meta_description || recipe.summary || "",
          robots: noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large",
          langs,
          image: recipe.image,
          type: "article",
          jsonLd: [
            recipeLd,
            buildBreadcrumbs(origin, lang, [
              { name: "Home", path: "" },
              { name: "Recipes", path: "/recipes" },
              { name: recipe.title, path: `/recipes/${encodeURIComponent(recipe.slug)}` },
            ]),
          ],
        });
      }

      if (kind === "articles") {
        const article = await withDbTimeout(
          db.collection("articles").findOne({ slug, status: "PUBLISHED" }, { projection: ARTICLE_SSR_PROJECTION })
        );
        if (!article) return notFoundMeta(lang);
        const image = normalizeArticleImage(article.image);
        const noindex = Boolean(article.seo?.noindex);
        const langs = noindex ? [] : reviewedLangs(article, "article");
        const canonLang = langs.includes(lang) ? lang : "en";
        const canonical = `${origin}/${canonLang}/articles/${encodeURIComponent(article.slug)}`;
        const title = article.seo?.seo_title || article.seo_title || `${article.title} · AaharNest`;
        const desc = article.seo?.meta_description || article.seo_description || article.summary || "";
        const articleLd = {
          "@context": "https://schema.org",
          "@type": "Article",
          headline: article.seo_title || article.title,
          ...(desc ? { description: desc } : {}),
          ...(image ? { image: sanitizeImageUrl(image, origin) } : {}),
          author: { "@type": "Organization", name: article.author || "AaharNest Editorial Team" },
          publisher: {
            "@type": "Organization",
            name: "AaharNest",
            logo: { "@type": "ImageObject", url: `${origin}/icon-512.png` },
          },
          ...(article.created_at ? { datePublished: article.created_at } : {}),
          ...(article.updated_at || article.created_at ? { dateModified: article.updated_at || article.created_at } : {}),
          mainEntityOfPage: canonical,
        };
        return baseMeta({
          status: 200,
          noStore: !config.isProd || noindex,
          lang,
          subPath: `/articles/${encodeURIComponent(article.slug)}`,
          canonical,
          title,
          description: desc,
          robots: noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large",
          langs,
          image,
          type: "article",
          jsonLd: [
            articleLd,
            buildBreadcrumbs(origin, lang, [
              { name: "Home", path: "" },
              { name: "Articles", path: "/articles" },
              { name: article.title, path: `/articles/${encodeURIComponent(article.slug)}` },
            ]),
          ],
        });
      }
    } catch {
      return unavailableMeta(lang);
    }
  }

  // 9. Unknown routes under /:lang -> genuine HTTP 404 + noindex, nofollow
  return notFoundMeta(lang);
}

async function resolveHtmlPage({ req, config, db }) {
  const meta = await resolveHtmlPageRaw({ req, config, db });
  if (!config?.isProd) {
    return {
      ...meta,
      noStore: true,
      robots: "noindex, nofollow",
    };
  }
  return meta;
}

function createSsrHtmlHandler({ config, getDbState, buildDir }) {
  return async function handleSsrHtml(req, res, next) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return next();
    }
    const templateHtml = getPreparedTemplate(buildDir);
    if (!templateHtml) {
      return res
        .status(503)
        .type("text/plain; charset=utf-8")
        .send("Frontend build not found. Run `yarn --cwd frontend build` to build the AaharNest storefront.");
    }

    try {
      const state = typeof getDbState === "function" ? getDbState() : null;
      const db = state && state.connected && state.db ? state.db : null;
      const meta = await resolveHtmlPage({ req, config, db });

      if (meta.redirectLocation) {
        res.setHeader("Cache-Control", meta.noStore ? "no-store" : "public, max-age=300");
        if (meta.robots && meta.robots.startsWith("noindex")) {
          res.setHeader("X-Robots-Tag", meta.robots);
        }
        res.setHeader("Location", meta.redirectLocation);
        return res.status(meta.status || 301).end();
      }

      if (meta.noStore) {
        res.setHeader("Cache-Control", "no-store");
      } else {
        res.setHeader("Cache-Control", "no-cache");
      }
      if (meta.retryAfter) {
        res.setHeader("Retry-After", meta.retryAfter);
      }
      if (meta.robots && meta.robots.startsWith("noindex")) {
        res.setHeader("X-Robots-Tag", meta.robots);
      }

      const html = renderHtmlDocument(templateHtml, meta);
      res.status(meta.status).type("text/html; charset=utf-8");
      if (req.method === "HEAD") {
        return res.end();
      }
      return res.send(html);
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = {
  createSsrHtmlHandler,
  resolveHtmlPage,
  renderHtmlDocument,
  buildOrganizationSchema,
  buildWebSiteSchema,
  escapeHtml,
  safeJsonLd,
  sanitizeImageUrl,
  sanitizeVerificationToken,
  clearSeoHtmlCaches,
};
