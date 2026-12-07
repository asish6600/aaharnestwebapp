/* Generates frontend/public/robots.txt at build/start time based on build environment.
 * Staging / development builds disallow all crawling and never emit a production sitemap.
 * Production builds allow public storefront indexing while disallowing private/admin routes,
 * and include Allow: /api/sitemap.xml + Sitemap only when the Node.js sitemap endpoint is
 * explicitly implemented, verified, and paired with a valid production site URL.
 */
const fs = require("fs");
const path = require("path");

const FRONTEND_DIR = path.join(__dirname, "..");
const ROOT_DIR = path.join(FRONTEND_DIR, "..");
const ROBOTS_PATH = path.join(FRONTEND_DIR, "public", "robots.txt");

// Sitemap endpoints (/sitemap.xml and /api/sitemap.xml) are implemented in server/routes/seo-public.js.
// Express serves /robots.txt dynamically ahead of static build assets so staging/prod rules never drift.
const SITEMAP_ENDPOINT_IMPLEMENTED = true;

for (const envPath of [
  path.join(FRONTEND_DIR, ".env"),
  path.join(ROOT_DIR, ".env"),
]) {
  try {
    if (fs.existsSync(envPath)) {
      require("dotenv").config({ path: envPath });
    }
  } catch {
    /* dotenv is optional outside frontend package context */
  }
}

function cleanVal(v) {
  return String(v || "").split("#")[0].trim();
}

function detectBuildEnv() {
  const explicit = cleanVal(process.env.REACT_APP_ENV || process.env.APP_ENV).toLowerCase();
  if (explicit) return explicit;
  // CRA sets NODE_ENV=production on all `build` runs, so default safely to staging
  // unless REACT_APP_ENV or APP_ENV explicitly declares production.
  return "staging";
}

function hasVerifiedNodeSitemapRoute() {
  if (!SITEMAP_ENDPOINT_IMPLEMENTED) return false;
  const candidates = [
    path.join(ROOT_DIR, "server", "routes", "seo-public.js"),
    path.join(ROOT_DIR, "server.js"),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, "utf8");
    if (/\.(?:get|all)\(\s*["']\/(?:api\/)?sitemap\.xml["']/.test(src)) {
      return true;
    }
  }
  return false;
}

const buildEnv = detectBuildEnv();
const isProd = buildEnv === "production" || buildEnv === "prod";

let lines;
let summary;

if (!isProd) {
  lines = ["User-agent: *", "Disallow: /"];
  summary = `[gen-robots] env=${buildEnv} (non-production): wrote Disallow: / with no sitemap`;
} else {
  const rawBase = cleanVal(process.env.REACT_APP_SITE_URL || process.env.REACT_APP_BACKEND_URL);
  const base = /^https?:\/\//i.test(rawBase) ? rawBase.replace(/\/+$/, "") : "";
  const sitemapReady = Boolean(base) && hasVerifiedNodeSitemapRoute();

  lines = [
    "User-agent: *",
    "Allow: /",
    "Disallow: /studio",
    "Disallow: /*/admin",
    "Disallow: /*/account",
    "Disallow: /*/checkout",
    "Disallow: /*/cart",
    "Disallow: /*/auth",
    "Disallow: /*/order",
    "Disallow: /api/",
    "Allow: /api/merchant/feed.xml",
    "Allow: /api/files/",
  ];

  if (sitemapReady) {
    lines.push("Allow: /api/sitemap.xml", `Sitemap: ${base}/sitemap.xml`);
    summary = `[gen-robots] env=${buildEnv}: wrote production rules with Sitemap: ${base}/sitemap.xml`;
  } else if (!base) {
    summary = `[gen-robots] env=${buildEnv}: wrote production rules (no production site URL configured — sitemap omitted)`;
  } else {
    summary = `[gen-robots] env=${buildEnv}: wrote production rules (Node.js /sitemap.xml endpoint not verified — sitemap omitted)`;
  }
}

fs.writeFileSync(ROBOTS_PATH, lines.join("\n") + "\n", "utf8");
console.log(summary);
