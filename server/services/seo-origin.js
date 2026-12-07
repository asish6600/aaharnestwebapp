const LANGS = ["en", "hi", "or", "bn", "gu", "ta", "te"];
const OG_LOCALE = {
  en: "en_IN",
  hi: "hi_IN",
  or: "or_IN",
  bn: "bn_IN",
  gu: "gu_IN",
  ta: "ta_IN",
  te: "te_IN",
};

const DEFAULT_PROD_ORIGIN = "https://aaharnest.com";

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

module.exports = {
  LANGS,
  OG_LOCALE,
  DEFAULT_PROD_ORIGIN,
  normalizeOrigin,
  reviewedLangs,
  resolveProductionOrigin,
};
