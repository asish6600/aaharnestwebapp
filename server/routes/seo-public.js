const express = require("express");

const LANGS = ["en", "hi", "or", "bn", "gu", "ta", "te"];
const LANG_RE_PART = LANGS.join("|");
const RETURNS_REDIRECT_RE = new RegExp(`^/(${LANG_RE_PART})/returns/?$`);
const PRIVATE_PAGE_RE = new RegExp(
  `^(?:/studio(?:/|$)|/(?:${LANG_RE_PART})/(?:auth|cart|checkout|order|account|admin)(?:/|$))`
);
const SEARCH_PAGE_RE = new RegExp(`^/(?:${LANG_RE_PART})/shop/?$`);

const DEFAULT_PROD_ORIGIN = "https://aaharnest.com";
const PRIVATE_DISALLOW = [
  "/studio",
  "/*/admin",
  "/*/account",
  "/*/checkout",
  "/*/cart",
  "/*/auth",
  "/*/order",
];

const STATIC_SITEMAP_PAGES = [
  { path: "", priority: "1.0", langs: LANGS },
  { path: "/shop", priority: "0.8", langs: LANGS },
  { path: "/categories", priority: "0.8", langs: LANGS },
  { path: "/daily-deals", priority: "0.8", langs: LANGS },
  { path: "/top-picks", priority: "0.8", langs: LANGS },
  { path: "/fresh-arrivals", priority: "0.8", langs: LANGS },
  { path: "/combo-packs", priority: "0.8", langs: LANGS },
  { path: "/build-your-combo", priority: "0.7", langs: LANGS },
  { path: "/recipes", priority: "0.8", langs: LANGS },
  { path: "/articles", priority: "0.8", langs: LANGS },
  { path: "/nutrition", priority: "0.7", langs: LANGS },
  { path: "/why-aaharnest", priority: "0.7", langs: LANGS },
  { path: "/made-in-india", priority: "0.7", langs: LANGS },
  { path: "/odisha-heritage", priority: "0.7", langs: LANGS },
  { path: "/farmers", priority: "0.7", langs: LANGS },
  { path: "/community", priority: "0.7", langs: LANGS },
  { path: "/about", priority: "0.7", langs: LANGS },
  { path: "/support", priority: "0.6", langs: LANGS },
  { path: "/faq", priority: "0.7", langs: LANGS },
  { path: "/grievance", priority: "0.6", langs: LANGS },
  { path: "/privacy", priority: "0.5", langs: LANGS, legalSlug: "privacy" },
  { path: "/terms", priority: "0.5", langs: LANGS, legalSlug: "terms" },
  { path: "/shipping", priority: "0.5", langs: LANGS, legalSlug: "shipping" },
  { path: "/refund-policy", priority: "0.5", langs: LANGS, legalSlug: "returns" },
  { path: "/cancellation", priority: "0.5", langs: LANGS, legalSlug: "cancellation" },
  { path: "/disclaimer", priority: "0.5", langs: LANGS, legalSlug: "disclaimer" },
];

const EMPTY_SITEMAP_XML =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"></urlset>\n';

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function normalizeOrigin(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    return "";
  }
  if (!["http:", "https:"].includes(parsed.protocol)) return "";
  if (parsed.username || parsed.password) return "";
  if (!parsed.hostname || parsed.origin === "null") return "";
  return parsed.origin;
}

function toLastmodDate(value) {
  if (!value) return null;
  const s = String(value).trim();
  const match = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!match) return null;
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return null;
  return match[1];
}

function reviewedLangs(doc) {
  const i18n = doc?.i18n && typeof doc.i18n === "object" ? doc.i18n : {};
  const out = ["en"];
  for (const lang of LANGS.slice(1)) {
    if (i18n[lang] && i18n[lang].reviewed === true) {
      out.push(lang);
    }
  }
  return out;
}

function hasPublicDetailRoute(product) {
  const slug = String(product?.slug || "").trim();
  if (!slug || /\s/.test(slug)) return false;
  if (product.has_detail_route === false) return false;
  const canonicalSlug = String(product?.seo?.canonical_slug || product?.canonical_slug || "").trim();
  if (canonicalSlug && canonicalSlug !== slug) return false;
  return true;
}

function normalizePublisherId(raw) {
  const clean = String(raw || "").trim();
  const match = clean.match(/^(?:ca-)?(pub-\d{10,20})$/i);
  if (!match) return null;
  const pub = match[1].toLowerCase();
  if (/^pub-0+$/.test(pub)) return null;
  return pub;
}

async function resolveProductionOrigin(config, db) {
  if (db) {
    try {
      const seoStudio = await db
        .collection("app_config")
        .findOne({ key: "seo_studio" }, { projection: { _id: 0, live_site_url: 1 } });
      const liveUrl = normalizeOrigin(seoStudio?.live_site_url);
      if (liveUrl) return liveUrl;
    } catch {
      /* fall through to config.appUrl / default */
    }
  }
  return normalizeOrigin(config?.appUrl) || DEFAULT_PROD_ORIGIN;
}

function buildRobotsTxt({ isProd, origin }) {
  if (!isProd) {
    return "User-agent: *\nDisallow: /\n";
  }
  const base = normalizeOrigin(origin) || DEFAULT_PROD_ORIGIN;
  return [
    "User-agent: *",
    "Allow: /",
    ...PRIVATE_DISALLOW.map((p) => `Disallow: ${p}`),
    "Disallow: /api/",
    "Allow: /api/sitemap.xml",
    "Allow: /api/merchant/feed.xml",
    "Allow: /api/files/",
    `Sitemap: ${base}/sitemap.xml`,
  ].join("\n") + "\n";
}

function buildSitemapXml({ base, entries }) {
  const parts = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
  ];
  for (const entry of entries) {
    for (const lang of entry.langs) {
      const loc = `${base}/${lang}${entry.path}`;
      parts.push(`<url><loc>${escapeXml(loc)}</loc>`);
      if (entry.lastmod) {
        parts.push(`<lastmod>${escapeXml(entry.lastmod)}</lastmod>`);
      }
      if (entry.langs.length > 1) {
        for (const alt of entry.langs) {
          parts.push(
            `<xhtml:link rel="alternate" hreflang="${escapeXml(alt)}" href="${escapeXml(`${base}/${alt}${entry.path}`)}" />`
          );
        }
        parts.push(
          `<xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(`${base}/en${entry.path}`)}" />`
        );
      }
      parts.push(`<priority>${escapeXml(entry.priority)}</priority></url>`);
    }
  }
  parts.push("</urlset>");
  return `${parts.join("\n")}\n`;
}

/**
 * Create shared public SEO handlers (/robots.txt, /sitemap.xml, /ads.txt) and,
 * when mounted at app root, X-Robots-Tag headers + 301 legal URL canonical redirects.
 */
function createSeoPublicRouter({ config, getDbState, mountRootDirectives = true }) {
  const router = express.Router();

  function activeDb() {
    const state = typeof getDbState === "function" ? getDbState() : null;
    if (!state || !state.connected || !state.db) return null;
    return state.db;
  }

  if (mountRootDirectives) {
    router.use((req, res, next) => {
      if (PRIVATE_PAGE_RE.test(req.path)) {
        res.setHeader("X-Robots-Tag", "noindex, nofollow");
      } else if (SEARCH_PAGE_RE.test(req.path) && String(req.query?.q || "").trim()) {
        res.setHeader("X-Robots-Tag", "noindex, follow");
      }
      next();
    });

    router.get(RETURNS_REDIRECT_RE, (req, res) => {
      const match = req.path.match(RETURNS_REDIRECT_RE);
      const lang = match[1];
      const qIndex = req.originalUrl.indexOf("?");
      const querySuffix = qIndex >= 0 ? req.originalUrl.slice(qIndex) : "";
      return res.redirect(301, `/${lang}/refund-policy${querySuffix}`);
    });
  }

  router.get("/robots.txt", async (_req, res, next) => {
    try {
      const db = activeDb();
      const origin = config.isProd ? await resolveProductionOrigin(config, db) : "";
      const body = buildRobotsTxt({ isProd: Boolean(config.isProd), origin });
      res.setHeader("Cache-Control", config.isProd ? "public, max-age=300" : "no-store");
      return res.type("text/plain; charset=utf-8").send(body);
    } catch (err) {
      return next(err);
    }
  });

  router.get("/sitemap.xml", async (_req, res, next) => {
    try {
      if (!config.isProd) {
        res.setHeader("X-Robots-Tag", "noindex, nofollow");
        res.setHeader("Cache-Control", "no-store");
        return res.type("application/xml; charset=utf-8").send(EMPTY_SITEMAP_XML);
      }

      const db = activeDb();
      if (!db) {
        return res.status(503).type("text/plain; charset=utf-8").send("Database unavailable");
      }

      const base = await resolveProductionOrigin(config, db);
      const [categories, products, recipes, articles, legalDocs] = await Promise.all([
        db
          .collection("categories")
          .find({ status: "PUBLISHED", "seo.noindex": { $ne: true } }, { projection: { _id: 0, slug: 1, updated_at: 1 } })
          .toArray(),
        db
          .collection("products")
          .find(
            { status: "PUBLISHED", "seo.noindex": { $ne: true }, seo_noindex: { $ne: true } },
            {
              projection: {
                _id: 0,
                slug: 1,
                updated_at: 1,
                i18n: 1,
                seo: 1,
                canonical_slug: 1,
                has_detail_route: 1,
              },
            }
          )
          .toArray(),
        db
          .collection("recipes")
          .find(
            { status: "PUBLISHED", "seo.noindex": { $ne: true } },
            { projection: { _id: 0, slug: 1, updated_at: 1, i18n: 1 } }
          )
          .toArray(),
        db
          .collection("articles")
          .find(
            { status: "PUBLISHED", "seo.noindex": { $ne: true } },
            { projection: { _id: 0, slug: 1, updated_at: 1, i18n: 1 } }
          )
          .toArray(),
        db
          .collection("legal_pages")
          .find({}, { projection: { _id: 0, slug: 1, "published.published_at": 1 } })
          .toArray(),
      ]);

      const legalModBySlug = new Map(
        legalDocs.map((d) => [d.slug, toLastmodDate(d?.published?.published_at)])
      );

      const seenPaths = new Set();
      const entries = [];
      const addEntry = (pathSuffix, lastmod, priority, langs) => {
        if (seenPaths.has(pathSuffix)) return;
        seenPaths.add(pathSuffix);
        entries.push({ path: pathSuffix, lastmod: lastmod || null, priority, langs });
      };

      for (const page of STATIC_SITEMAP_PAGES) {
        const legalLastmod = page.legalSlug ? legalModBySlug.get(page.legalSlug) || null : null;
        addEntry(page.path, legalLastmod, page.priority, page.langs);
      }

      for (const c of categories) {
        const slug = String(c?.slug || "").trim();
        if (!slug) continue;
        addEntry(`/categories/${encodeURIComponent(slug)}`, toLastmodDate(c.updated_at), "0.7", LANGS);
      }

      for (const p of products) {
        if (!hasPublicDetailRoute(p)) continue;
        const slug = String(p.slug).trim();
        addEntry(`/product/${encodeURIComponent(slug)}`, toLastmodDate(p.updated_at), "0.9", reviewedLangs(p));
      }

      for (const r of recipes) {
        const slug = String(r?.slug || "").trim();
        if (!slug) continue;
        addEntry(`/recipes/${encodeURIComponent(slug)}`, toLastmodDate(r.updated_at), "0.7", reviewedLangs(r));
      }

      for (const a of articles) {
        const slug = String(a?.slug || "").trim();
        if (!slug) continue;
        addEntry(`/articles/${encodeURIComponent(slug)}`, toLastmodDate(a.updated_at), "0.6", reviewedLangs(a));
      }

      res.setHeader("Cache-Control", "public, max-age=300");
      return res.type("application/xml; charset=utf-8").send(buildSitemapXml({ base, entries }));
    } catch (err) {
      return next(err);
    }
  });

  router.get("/ads.txt", async (_req, res, next) => {
    try {
      const db = activeDb();
      if (!db) {
        return res.status(503).type("text/plain; charset=utf-8").send("Database unavailable");
      }
      const row = await db
        .collection("app_config")
        .findOne({ key: "site_integrations" }, { projection: { _id: 0, adsense_publisher_id: 1 } });
      const pub = normalizePublisherId(row?.adsense_publisher_id);
      if (!pub) {
        res.setHeader("Cache-Control", "no-store");
        return res.status(404).type("text/plain; charset=utf-8").end();
      }
      res.setHeader("Cache-Control", "public, max-age=300");
      return res.type("text/plain; charset=utf-8").send(`google.com, ${pub}, DIRECT, f08c47fec0942fa0\n`);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = {
  LANGS,
  DEFAULT_PROD_ORIGIN,
  createSeoPublicRouter,
  reviewedLangs,
  hasPublicDetailRoute,
  normalizeOrigin,
  normalizePublisherId,
  toLastmodDate,
  buildRobotsTxt,
  buildSitemapXml,
};
