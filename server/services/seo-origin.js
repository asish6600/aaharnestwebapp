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

function hasNonEmptyText(val) {
  return Boolean(String(val ?? "").trim());
}

function hasRecipeContent(entry) {
  if (!hasNonEmptyText(entry.title)) return false;
  if (hasNonEmptyText(entry.summary) || hasNonEmptyText(entry.description)) return true;
  if (Array.isArray(entry.steps)) {
    return entry.steps.some((step) =>
      hasNonEmptyText(typeof step === "string" ? step : step?.text)
    );
  }
  return false;
}

function hasArticleContent(entry) {
  if (!hasNonEmptyText(entry.title)) return false;
  if (
    hasNonEmptyText(entry.summary) ||
    hasNonEmptyText(entry.description) ||
    hasNonEmptyText(entry.body)
  ) {
    return true;
  }
  if (Array.isArray(entry.sections)) {
    return entry.sections.some((sec) => {
      if (!sec || typeof sec !== "object") return false;
      if (sec.type === "p") return hasNonEmptyText(sec.text);
      if (sec.type === "ul") {
        return Array.isArray(sec.items) && sec.items.some((item) => hasNonEmptyText(item));
      }
      return false;
    });
  }
  return false;
}

function hasProductContent(entry) {
  return (
    hasNonEmptyText(entry.name) &&
    (hasNonEmptyText(entry.description) || hasNonEmptyText(entry.short_description))
  );
}

function hasLocalizedContent(entry, contentType = null) {
  if (!entry || typeof entry !== "object") return false;
  if (contentType === "product") return hasProductContent(entry);
  if (contentType === "recipe") return hasRecipeContent(entry);
  if (contentType === "article") return hasArticleContent(entry);
  return hasProductContent(entry) || hasRecipeContent(entry) || hasArticleContent(entry);
}

function reviewedLangs(doc, contentType = null) {
  const i18n = doc?.i18n && typeof doc.i18n === "object" ? doc.i18n : {};
  const resolvedType =
    contentType || (doc && !doc.title && doc.name ? "product" : null);
  const out = ["en"];
  for (const lang of LANGS.slice(1)) {
    const entry = i18n[lang];
    if (entry && entry.reviewed === true && hasLocalizedContent(entry, resolvedType)) {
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
  hasLocalizedContent,
  reviewedLangs,
  resolveProductionOrigin,
};
