import { LOCALE_CODES } from "@/lib/i18n";

export const HOME_SEO_TITLE = "AaharNest — Know Your Food. Choose with Confidence.";
export const HOME_SEO_DESCRIPTION =
  "A trusted Indian marketplace to discover thoughtfully sourced Indian pantry staples from Odisha — millets, dals, flours, spices and cold-pressed oils — with clear labels, honest ingredients and traditional recipes.";
export const CUSTOMER_CARE_EMAIL = "customercare@aaharnest.com";
export const CATEGORIES_INDEX_TITLE = "Categories · AaharNest";
export const CATEGORIES_INDEX_DESCRIPTION =
  "Explore authentic foods from Odisha's rich heritage — millets, dals, spices, oils, flours and more.";

export function resolveValidImageUrl(raw, origin) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.startsWith("/") && !s.startsWith("//")) {
    if (/[\r\n\u0000-\u001f\u007f]/.test(s)) return null;
    return `${origin}${s}`;
  }
  try {
    const parsed = new URL(s);
    if (!["http:", "https:"].includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname || parsed.origin === "null") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function sanitizeImageUrl(raw, origin) {
  return resolveValidImageUrl(raw, origin) || `${origin}/og.jpg`;
}

export function normalizeArticleImage(img) {
  return img === "/images/hero-idli.webp" ? "/images/dish-idli.webp" : img;
}

export function hasPublicDetailRoute(product) {
  const slug = String(product?.slug || "").trim();
  if (!slug || /\s/.test(slug)) return false;
  if (product.has_detail_route === false) return false;
  const canonicalSlug = String(product?.seo?.canonical_slug || product?.canonical_slug || "").trim();
  if (canonicalSlug && canonicalSlug !== slug) return false;
  return true;
}

export function deriveProductReviewedLangs(i18n) {
  const map = i18n && typeof i18n === "object" ? i18n : {};
  const out = ["en"];
  for (const code of LOCALE_CODES.slice(1)) {
    const entry = map[code];
    if (
      entry &&
      entry.reviewed === true &&
      Boolean(String(entry.name ?? "").trim()) &&
      (Boolean(String(entry.description ?? "").trim()) ||
        Boolean(String(entry.short_description ?? "").trim()))
    ) {
      out.push(code);
    }
  }
  return out;
}

/**
 * Pure Schema.org Organization builder (mirrored by server/services/seo-schema.js).
 */
export function buildOrganizationSchema(origin) {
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

/**
 * Pure Schema.org WebSite builder (mirrored by server/services/seo-schema.js).
 */
export function buildWebSiteSchema(origin, lang = "en") {
  const safeLang = LOCALE_CODES.includes(lang) ? lang : "en";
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

export function buildAggregateRating(product) {
  const rawCount = product?.rating_count;
  if (rawCount === null || rawCount === undefined || rawCount === "" || typeof rawCount === "boolean") {
    return undefined;
  }
  const count = Number(rawCount);
  if (!Number.isInteger(count) || count <= 0) return undefined;

  const rawRating = product?.rating;
  if (rawRating === null || rawRating === undefined || rawRating === "" || typeof rawRating === "boolean") {
    return undefined;
  }
  const rating = Number(rawRating);
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) return undefined;

  return {
    "@type": "AggregateRating",
    ratingValue: rating,
    reviewCount: count,
  };
}

function formatIsoMinutes(totalMins) {
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return `PT${hours ? `${hours}H` : ""}${mins ? `${mins}M` : ""}`;
}

export function toIsoDuration(raw) {
  if (raw === null || raw === undefined || typeof raw === "boolean") return null;
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw > 0 ? formatIsoMinutes(raw) : null;
  }
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s) return null;

  const isoMatch = s.match(/^PT(?=\d)(?:(\d+)H)?(?:(\d+)M)?$/i);
  if (isoMatch) {
    const hours = Number(isoMatch[1] || 0);
    const mins = Number(isoMatch[2] || 0);
    const total = hours * 60 + mins;
    return total > 0 ? formatIsoMinutes(total) : null;
  }

  const hmMatch = s.match(
    /^(\d+)\s*(?:h|hr|hrs|hour|hours)(?:\s*(\d+)\s*(?:m|min|mins|minutes?))?(?:\s*\(\s*plus\b[^)]*\))?$/i
  );
  if (hmMatch) {
    const hours = Number(hmMatch[1]);
    const mins = Number(hmMatch[2] || 0);
    const total = hours * 60 + mins;
    return total > 0 ? formatIsoMinutes(total) : null;
  }

  const minMatch = s.match(/^(\d+)\s*(?:m|min|mins|minutes?)(?:\s*\(\s*plus\b[^)]*\))?$/i);
  if (minMatch) {
    const mins = Number(minMatch[1]);
    return mins > 0 ? formatIsoMinutes(mins) : null;
  }

  return null;
}

const NUTRITION_MAP = {
  energy: { prop: "calories", kind: "energy" },
  calories: { prop: "calories", kind: "energy" },
  protein: { prop: "proteinContent", kind: "mass" },
  fibre: { prop: "fiberContent", kind: "mass" },
  fiber: { prop: "fiberContent", kind: "mass" },
  "dietary fiber": { prop: "fiberContent", kind: "mass" },
  "dietary fibre": { prop: "fiberContent", kind: "mass" },
  carbs: { prop: "carbohydrateContent", kind: "mass" },
  carb: { prop: "carbohydrateContent", kind: "mass" },
  carbohydrates: { prop: "carbohydrateContent", kind: "mass" },
  carbohydrate: { prop: "carbohydrateContent", kind: "mass" },
  fat: { prop: "fatContent", kind: "mass" },
  "total fat": { prop: "fatContent", kind: "mass" },
  sugar: { prop: "sugarContent", kind: "mass" },
  sugars: { prop: "sugarContent", kind: "mass" },
  sodium: { prop: "sodiumContent", kind: "mass" },
};

export function buildNutritionSchema(rawNutrition) {
  if (!Array.isArray(rawNutrition) || !rawNutrition.length) return undefined;
  const out = {};
  for (const item of rawNutrition) {
    if (!item || typeof item !== "object") continue;
    const labelKey = String(item.label || "").trim().toLowerCase();
    const spec = NUTRITION_MAP[labelKey];
    if (!spec) continue;
    const valStr = String(item.value || "").trim();
    if (!valStr) continue;
    if (spec.kind === "energy") {
      const m = valStr.match(/^(\d+(?:\.\d+)?)\s*(kcal|cal|calories)$/i);
      if (!m) continue;
      const num = Number(m[1]);
      if (!Number.isFinite(num) || num < 0) continue;
      out[spec.prop] = `${num} calories`;
    } else if (spec.kind === "mass") {
      const m = valStr.match(/^(\d+(?:\.\d+)?)\s*(g|mg)$/i);
      if (!m) continue;
      const num = Number(m[1]);
      if (!Number.isFinite(num) || num < 0) continue;
      out[spec.prop] = `${num} ${m[2].toLowerCase()}`;
    }
  }
  if (!Object.keys(out).length) return undefined;
  return {
    "@type": "NutritionInformation",
    ...out,
  };
}

function buildAuthorEntity(rawAuthor) {
  const name = String(rawAuthor || "").trim();
  if (!name) return undefined;
  return {
    "@type": /aaharnest|kitchen|team|editorial/i.test(name) ? "Organization" : "Person",
    name,
  };
}

function parseValidDate(raw) {
  const s = String(raw || "").trim();
  if (!s) return undefined;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return undefined;
  return s;
}

export function buildRecipeSchema({ recipe, origin }) {
  if (!recipe || typeof recipe !== "object") return null;
  const name = String(recipe.title || "").trim();
  if (!name) return null;

  const description = String(recipe.summary || recipe.description || "").trim();
  const image = resolveValidImageUrl(recipe.image, origin);
  const author = buildAuthorEntity(recipe.author);
  const datePublished = parseValidDate(recipe.created_at);
  const dateModified = parseValidDate(recipe.updated_at || recipe.created_at);
  const prepTime = toIsoDuration(recipe.prep);
  const cookTime = toIsoDuration(recipe.cook);
  const hasExplicitTotal = Boolean(String(recipe.total ?? "").trim());
  const totalTime = hasExplicitTotal
    ? toIsoDuration(recipe.total)
    : typeof recipe.minutes === "number"
      ? toIsoDuration(recipe.minutes)
      : null;

  const recipeYield = String(recipe.servings ?? "").trim() || undefined;
  const recipeCategory = String(recipe.category ?? "").trim() || undefined;
  const recipeCuisine = String(recipe.cuisine ?? "").trim() || undefined;

  const recipeIngredient = (Array.isArray(recipe.ingredients) ? recipe.ingredients : [])
    .map((i) => String(i ?? "").trim())
    .filter(Boolean);

  const stepTexts = [];
  for (const s of Array.isArray(recipe.steps) ? recipe.steps : []) {
    if (s && typeof s === "object") {
      if (s.type === "h") continue;
      const txt = String(s.text ?? "").trim();
      if (txt) stepTexts.push(txt);
    } else {
      const txt = String(s ?? "").trim();
      if (txt) stepTexts.push(txt);
    }
  }
  const recipeInstructions = stepTexts.map((text, idx) => ({
    "@type": "HowToStep",
    position: idx + 1,
    text,
  }));

  const nutrition = buildNutritionSchema(recipe.nutrition);

  return {
    "@context": "https://schema.org",
    "@type": "Recipe",
    name,
    ...(description ? { description } : {}),
    ...(image ? { image } : {}),
    ...(author ? { author } : {}),
    ...(datePublished ? { datePublished } : {}),
    ...(dateModified ? { dateModified } : {}),
    ...(prepTime ? { prepTime } : {}),
    ...(cookTime ? { cookTime } : {}),
    ...(totalTime ? { totalTime } : {}),
    ...(recipeYield ? { recipeYield } : {}),
    ...(recipeCategory ? { recipeCategory } : {}),
    ...(recipeCuisine ? { recipeCuisine } : {}),
    ...(recipeIngredient.length ? { recipeIngredient } : {}),
    ...(recipeInstructions.length ? { recipeInstructions } : {}),
    ...(nutrition ? { nutrition } : {}),
  };
}

export function buildArticleSchema({ article, origin, canonicalUrl }) {
  if (!article || typeof article !== "object") return null;
  const headline = String(article.seo?.seo_title || article.seo_title || article.title || "").trim();
  if (!headline) return null;
  const description = String(
    article.seo?.meta_description || article.seo_description || article.summary || ""
  ).trim();
  const image = resolveValidImageUrl(normalizeArticleImage(article.image), origin);
  const author = buildAuthorEntity(article.author);
  const datePublished = parseValidDate(article.created_at);
  const dateModified = parseValidDate(article.updated_at || article.created_at);

  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline,
    ...(description ? { description } : {}),
    ...(image ? { image } : {}),
    ...(author ? { author } : {}),
    publisher: {
      "@type": "Organization",
      name: "AaharNest",
      logo: {
        "@type": "ImageObject",
        url: `${origin}/icon-512.png`,
      },
    },
    ...(datePublished ? { datePublished } : {}),
    ...(dateModified ? { dateModified } : {}),
    mainEntityOfPage: canonicalUrl,
  };
}

export function buildCategorySchema({ origin, lang = "en", category, products = [], canonicalUrl }) {
  const safeLang = LOCALE_CODES.includes(lang) ? lang : "en";
  const routable = (Array.isArray(products) ? products : []).filter(hasPublicDetailRoute).slice(0, 30);
  const itemListElement = routable.map((p, idx) => {
    const langs = deriveProductReviewedLangs(p?.i18n);
    const itemLang = langs.includes(safeLang) ? safeLang : "en";
    const trName =
      itemLang !== "en" && p.i18n?.[itemLang]?.reviewed
        ? String(p.i18n[itemLang].name ?? "").trim()
        : "";
    return {
      "@type": "ListItem",
      position: idx + 1,
      url: `${origin}/${itemLang}/product/${encodeURIComponent(String(p.slug).trim())}`,
      name: trName || String(p.name || p.slug).trim(),
    };
  });

  const name = String(category?.name || "").trim();
  const description = String(category?.note || "").trim();
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    url: canonicalUrl,
    ...(itemListElement.length
      ? {
          mainEntity: {
            "@type": "ItemList",
            numberOfItems: itemListElement.length,
            itemListElement,
          },
        }
      : {}),
  };
}

export function buildCategoriesIndexSchema({ origin, lang = "en", categories = [], canonicalUrl }) {
  const safeLang = LOCALE_CODES.includes(lang) ? lang : "en";
  const itemListElement = (Array.isArray(categories) ? categories : [])
    .filter((c) => c && String(c.slug || "").trim())
    .slice(0, 30)
    .map((c, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      url: `${origin}/${safeLang}/categories/${encodeURIComponent(String(c.slug).trim())}`,
      name: String(c.name || c.slug).trim(),
    }));

  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: CATEGORIES_INDEX_TITLE,
    description: CATEGORIES_INDEX_DESCRIPTION,
    url: canonicalUrl,
    ...(itemListElement.length
      ? {
          mainEntity: {
            "@type": "ItemList",
            numberOfItems: itemListElement.length,
            itemListElement,
          },
        }
      : {}),
  };
}

export function buildCategoriesIndexSeoArgs({ categories, origin, lang = "en" }) {
  if (!Array.isArray(categories)) return {};
  const safeLang = LOCALE_CODES.includes(lang) ? lang : "en";
  const canonicalUrl = `${origin}/${safeLang}/categories`;
  return {
    title: CATEGORIES_INDEX_TITLE,
    description: CATEGORIES_INDEX_DESCRIPTION,
    breadcrumbs: [
      { name: "Home", path: "" },
      { name: "Categories", path: "/categories" },
    ],
    jsonLd: buildCategoriesIndexSchema({ origin, lang: safeLang, categories, canonicalUrl }),
  };
}
