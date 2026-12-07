const {
  COMBO_CATEGORIES,
  COMBO_TIERS,
  presentProduct,
  availableStock,
  isLiveDeal,
  comboPricing,
} = require("../catalog-logic");
const { reviewedLangs } = require("../services/seo-origin");

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function parseCampaignTime(val) {
  if (!val) return null;
  const s = String(val).trim();
  if (!s) return null;
  const hasTz = /(?:Z|[+-]\d{2}:\d{2})$/i.test(s);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  if (!hasTz) {
    // Naive datetime strings in Studio are Asia/Kolkata
    const utcGuess = new Date(`${s}Z`);
    if (!Number.isNaN(utcGuess.getTime())) {
      return new Date(utcGuess.getTime() - IST_OFFSET_MS);
    }
  }
  return d;
}

function isCampaignLive(c, now = new Date()) {
  if (!c || c.status !== "active") return false;
  const s = parseCampaignTime(c.start_at);
  const e = parseCampaignTime(c.end_at);
  return (!s || s <= now) && (!e || e >= now);
}

function campaignYear(c, now = new Date()) {
  const start = parseCampaignTime(c.start_at) || now;
  const ist = new Date(start.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth() + 1;
  return c.festival === "new-year" && m === 12 ? y + 1 : y;
}

const FESTIVAL_PUBLIC_FIELDS = [
  "campaign_slug",
  "campaign_name",
  "festival",
  "animation_preset",
  "animation_intensity",
  "heading",
  "subtitle",
  "discount_type",
  "discount_value",
  "max_discount_label",
  "cta_text",
  "banner_image",
  "emoji",
  "priority",
  "target_category",
  "start_at",
  "end_at",
];

function createCatalogRepo({ db, searchService }) {
  async function listCategories() {
    const cats = await db
      .collection("categories")
      .find({ status: "PUBLISHED" }, { projection: { _id: 0 } })
      .toArray();
    const agg = await db
      .collection("products")
      .aggregate([
        { $match: { status: "PUBLISHED", variant_primary: { $ne: false } } },
        { $group: { _id: "$category", n: { $sum: 1 } } },
      ])
      .toArray();
    const counts = new Map(agg.map((r) => [r._id, r.n]));
    const categories = cats.map((c) => ({ ...c, product_count: counts.get(c.slug) || 0 }));

    const cfg =
      (await db.collection("app_config").findOne({ key: "featured_categories" }, { projection: { _id: 0 } })) ||
      {};
    const liveSlugs = new Set(categories.map((c) => c.slug));
    const configured = Array.isArray(cfg.value)
      ? cfg.value
      : ["organic-millets-grains", "organic-pulses-dals", "cold-pressed-oils"];
    const featured = configured.filter((s) => liveSlugs.has(s)).slice(0, 3);
    return { categories, featured };
  }

  async function listProducts(q = {}) {
    const now = new Date();

    if (q.slugs) {
      const wanted = String(q.slugs)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 20);
      const docs = await db
        .collection("products")
        .find({ status: "PUBLISHED", slug: { $in: wanted } }, { projection: { _id: 0 } })
        .toArray();
      const bySlug = new Map(docs.map((d) => [d.slug, d]));
      return wanted.filter((s) => bySlug.has(s)).map((s) => presentProduct(bySlug.get(s), now));
    }

    const wantCombo = q.combo === "true" || q.combo === "1";
    const wantDeal = q.todays_deal === "true" || q.todays_deal === "1";
    const wantFeatured =
      q.featured === "true" || q.featured === "1" || q.bestseller === "true" || q.bestseller === "1";
    const wantOffers = q.offers === "true" || q.offers === "1";
    const wantNew = q.new_arrival === "true" || q.new_arrival === "1";
    const wantInStock = q.in_stock === "true" || q.in_stock === "1";
    const wantOrganic = q.organic === "true" || q.organic === "1";

    const filter = {
      status: "PUBLISHED",
      variant_primary: { $ne: false },
      is_combo: wantCombo ? true : { $ne: true },
    };

    if (q.category) filter.category = String(q.category);
    if (q.subcategory) {
      filter.subcategory = { $in: String(q.subcategory).split(",").filter(Boolean) };
    }
    if (wantFeatured) filter.featured = true;
    if (wantOffers) filter.campaign_slug = { $ne: null };
    if (q.campaign) filter.campaign_slug = String(q.campaign);
    if (wantDeal) {
      filter.is_todays_deal = true;
      filter.deal_visible = true;
    }
    if (wantNew) filter.is_new = true;
    if (wantInStock) {
      filter.stock = { $gt: 0 };
      filter.out_of_stock = { $ne: true };
    }
    if (q.min_price != null || q.max_price != null) {
      filter.price = {};
      if (q.min_price != null && q.min_price !== "" && Number.isFinite(Number(q.min_price))) {
        filter.price.$gte = Number(q.min_price);
      }
      if (q.max_price != null && q.max_price !== "" && Number.isFinite(Number(q.max_price))) {
        filter.price.$lte = Number(q.max_price);
      }
      if (!Object.keys(filter.price).length) delete filter.price;
    }
    if (q.min_discount != null && q.min_discount !== "" && Number.isFinite(Number(q.min_discount))) {
      filter.discount = { $gte: Number(q.min_discount) };
    }
    if (q.pack_size) filter.pack_size = { $in: String(q.pack_size).split(",").filter(Boolean) };
    if (q.brand) filter.brand = { $in: String(q.brand).split(",").filter(Boolean) };
    if (q.min_rating != null && q.min_rating !== "" && Number.isFinite(Number(q.min_rating))) {
      filter.rating = { $gte: Number(q.min_rating) };
    }
    if (q.dietary) filter.dietary = { $all: String(q.dietary).split(",").filter(Boolean) };
    if (wantOrganic) filter.organic_status = true;
    if (q.product_type) filter.product_type = { $in: String(q.product_type).split(",").filter(Boolean) };

    let list;
    if (q.q && String(q.q).trim()) {
      list = await searchService.rankProducts(String(q.q), filter, 400);
    } else {
      list = await db
        .collection("products")
        .find(filter, { projection: { _id: 0 } })
        .toArray();
    }

    if (!wantDeal) {
      list = list.filter((p) => !isLiveDeal(p, now));
    }

    let products = list.map((p) => presentProduct(p, now));

    const sort = q.sort;
    if (sort === "price_asc") {
      products.sort((a, b) => a.price - b.price);
    } else if (sort === "price_desc") {
      products.sort((a, b) => b.price - a.price);
    } else if (sort === "newest") {
      products.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    } else if (sort === "popular") {
      products.sort((a, b) => (b.sales_count || 0) - (a.sales_count || 0));
    } else if (sort === "discount") {
      products.sort((a, b) => (b.discount || 0) - (a.discount || 0));
    } else if (sort === "rating") {
      products.sort(
        (a, b) => (b.rating || 0) - (a.rating || 0) || (b.rating_count || 0) - (a.rating_count || 0)
      );
    } else if (wantDeal) {
      products.sort((a, b) => (a.deal_order || 0) - (b.deal_order || 0));
    } else if (wantFeatured && !sort) {
      products.sort(
        (a, b) =>
          (a.top_seller_rank || 999) - (b.top_seller_rank || 999) ||
          (b.sales_count || 0) - (a.sales_count || 0)
      );
    } else if (!q.q) {
      products.sort(
        (a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)) || (b.sales_count || 0) - (a.sales_count || 0)
      );
    }

    if (q.limit) {
      const lim = Math.max(1, Math.min(200, Number(q.limit) || 20));
      products = products.slice(0, lim);
    }
    return products;
  }

  async function getCatalogFacets(category) {
    const base = { status: "PUBLISHED", is_combo: { $ne: true } };
    if (category) base.category = String(category);
    const docs = await db
      .collection("products")
      .find(base, {
        projection: { _id: 0, subcategory: 1, pack_size: 1, brand: 1, dietary: 1, product_type: 1 },
      })
      .toArray();
    const distinct = (fn) => {
      const set = new Set();
      for (const p of docs) {
        const val = fn(p);
        if (Array.isArray(val)) val.forEach((v) => v && set.add(v));
        else if (val) set.add(val);
      }
      return Array.from(set).sort();
    };
    return {
      subcategories: distinct((p) => p.subcategory),
      pack_sizes: distinct((p) => p.pack_size),
      brands: distinct((p) => p.brand),
      dietary: distinct((p) => p.dietary),
      product_types: distinct((p) => p.product_type),
    };
  }

  async function getProductDetail(slug) {
    const raw = await db
      .collection("products")
      .findOne({ slug, status: "PUBLISHED" }, { projection: { _id: 0 } });
    if (!raw) return null;
    const now = new Date();
    const p = presentProduct(raw, now);

    let related_recipes = [];
    if (Array.isArray(p.recipe_slugs) && p.recipe_slugs.length) {
      const recs = await db
        .collection("recipes")
        .find(
          { slug: { $in: p.recipe_slugs } },
          { projection: { _id: 0, title: 1, slug: 1, image: 1, minutes: 1, summary: 1 } }
        )
        .toArray();
      const bySlug = new Map(recs.map((r) => [r.slug, r]));
      related_recipes = p.recipe_slugs.map((s) => bySlug.get(s)).filter(Boolean);
    }
    if (!related_recipes.length) {
      const skip = new Set(["organic", "pure", "whole", "cold", "pressed", "powder", "with", "from"]);
      const tokens = (String(p.name || "").toLowerCase().match(/[a-z]+/g) || []).filter(
        (w) => w.length > 3 && !skip.has(w)
      );
      if (tokens.length) {
        const pubRecipes = await db
          .collection("recipes")
          .find(
            { status: "PUBLISHED" },
            { projection: { _id: 0, title: 1, slug: 1, image: 1, minutes: 1, summary: 1, ingredients: 1 } }
          )
          .toArray();
        related_recipes = pubRecipes
          .filter((r) =>
            (r.ingredients || []).some((ing) =>
              tokens.some((t) => String(ing).toLowerCase().includes(t))
            )
          )
          .slice(0, 4)
          .map(({ title, slug: rs, image, minutes, summary }) => ({ title, slug: rs, image, minutes, summary }));
      }
    }

    const relCandidates = await db
      .collection("products")
      .find(
        {
          category: p.category,
          slug: { $ne: slug },
          status: "PUBLISHED",
          variant_primary: { $ne: false },
        },
        { projection: { _id: 0 } }
      )
      .toArray();
    const related_products = relCandidates
      .filter((x) => !isLiveDeal(x, now))
      .slice(0, 4)
      .map((x) => presentProduct(x, now));

    const group = p.variant_group || p.slug;
    const sibs = await db
      .collection("products")
      .find({ variant_group: group, status: "PUBLISHED" }, { projection: { _id: 0 } })
      .toArray();
    const variants = sibs
      .map((s) => {
        const v = presentProduct(s, now);
        return {
          slug: s.slug,
          pack_size: s.pack_size,
          price: v.price,
          mrp: v.mrp,
          discount: v.discount,
          stock: availableStock(s, now),
          sku: s.sku,
          is_primary: s.variant_primary !== false,
        };
      })
      .sort((a, b) => a.price - b.price);

    let combo = null;
    if (p.is_combo && Array.isArray(p.combo_items) && p.combo_items.length) {
      const mSlugs = p.combo_items.map((ci) => ci.slug);
      const mDocs = await db
        .collection("products")
        .find({ slug: { $in: mSlugs } }, { projection: { _id: 0 } })
        .toArray();
      const bySlug = new Map(mDocs.map((m) => [m.slug, m]));
      const members = p.combo_items
        .map((ci) => {
          const m = bySlug.get(ci.slug);
          if (!m) return null;
          const pm = presentProduct(m, now);
          return {
            slug: pm.slug,
            name: pm.name,
            pack_size: pm.pack_size,
            price: pm.price,
            mrp: pm.mrp,
            image: pm.image,
            qty: ci.qty || 1,
          };
        })
        .filter(Boolean);
      combo = { members, ...comboPricing(members, p.combo_discount_pct || 0) };
    }

    return {
      product: p,
      related_recipes,
      related_products,
      combo,
      variants: variants.length > 1 ? variants : [],
    };
  }

  async function comboBuilderCatalog() {
    const now = new Date();
    const docs = await db
      .collection("products")
      .find(
        {
          status: "PUBLISHED",
          is_combo: { $ne: true },
          category: { $in: COMBO_CATEGORIES },
        },
        { projection: { _id: 0 } }
      )
      .sort({ category: 1, name: 1, price: 1 })
      .toArray();
    return {
      products: docs.filter((p) => availableStock(p, now) > 0).map((p) => presentProduct(p, now)),
      categories: COMBO_CATEGORIES,
      tiers: [...COMBO_TIERS].reverse().map(([min_items, pct]) => ({ min_items, pct })),
    };
  }

  async function getActiveCampaign() {
    const now = new Date();
    const all = await db
      .collection("campaigns")
      .find({ status: "active" }, { projection: { _id: 0 } })
      .toArray();
    const live = all
      .filter((c) => isCampaignLive(c, now))
      .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));
    return live[0] || null;
  }

  async function getFestivalCampaign() {
    const now = new Date();
    const all = await db
      .collection("campaigns")
      .find({ status: "active", festival: { $nin: [null, ""] } }, { projection: { _id: 0 } })
      .toArray();
    const live = all
      .filter((c) => isCampaignLive(c, now))
      .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));
    if (!live.length) return null;
    const c = live[0];
    const out = {};
    for (const k of FESTIVAL_PUBLIC_FIELDS) out[k] = c[k] ?? null;
    out.campaign_year = campaignYear(c, now);
    out.has_products = Boolean(
      await db.collection("products").findOne(
        { campaign_slug: c.campaign_slug, status: "PUBLISHED" },
        { projection: { _id: 1 } }
      )
    );
    const end = parseCampaignTime(c.end_at);
    out.seconds_left = end ? Math.max(0, Math.floor((end - now) / 1000)) : null;
    return out;
  }

  async function getUpcomingFestivalCampaign(days = 45) {
    const d = Math.max(1, Math.min(180, Number(days) || 45));
    const now = new Date();
    const all = await db
      .collection("campaigns")
      .find({ status: "active", festival: { $nin: [null, ""] } }, { projection: { _id: 0 } })
      .toArray();
    const todayIst = Math.floor((now.getTime() + IST_OFFSET_MS) / 86400000);
    const soon = [];
    for (const c of all) {
      const start = parseCampaignTime(c.start_at);
      const end = parseCampaignTime(c.end_at);
      if (!start || start <= now || (end && end <= now)) continue;
      const startIst = Math.floor((start.getTime() + IST_OFFSET_MS) / 86400000);
      const inDays = startIst - todayIst;
      if (inDays <= d) soon.push({ start, priority: Number(c.priority || 0), inDays, c });
    }
    if (!soon.length) return null;
    soon.sort((a, b) => a.start - b.start || b.priority - a.priority);
    const { inDays, c } = soon[0];
    return {
      campaign_slug: c.campaign_slug,
      campaign_name: c.campaign_name,
      festival: c.festival,
      emoji: c.emoji,
      subtitle: c.subtitle,
      heading: c.heading,
      start_at: c.start_at,
      end_at: c.end_at,
      target_category: c.target_category,
      in_days: inDays,
      campaign_year: campaignYear(c, now),
    };
  }

  function normalizeArticleMedia(article) {
    if (!article) return article;
    if (article.image === "/images/hero-idli.webp") {
      return { ...article, image: "/images/dish-idli.webp" };
    }
    return article;
  }

  function sanitizePublicContentDoc(doc, contentType) {
    if (!doc || typeof doc !== "object") return doc;
    const langs = reviewedLangs(doc, contentType);
    const { updated_by, admin_managed, i18n, ...rest } = doc;
    if (i18n && typeof i18n === "object") {
      const cleanI18n = {};
      for (const l of langs) {
        if (l !== "en" && i18n[l] && typeof i18n[l] === "object") {
          cleanI18n[l] = i18n[l];
        }
      }
      if (Object.keys(cleanI18n).length > 0) {
        rest.i18n = cleanI18n;
      }
    }
    return rest;
  }

  const PUBLIC_CONTENT_PROJECTION = { _id: 0, updated_by: 0, admin_managed: 0 };

  async function listArticles(category) {
    const q = { status: "PUBLISHED" };
    if (category) q.category = String(category);
    const list = await db.collection("articles").find(q, { projection: PUBLIC_CONTENT_PROJECTION }).toArray();
    return list.map((doc) => sanitizePublicContentDoc(normalizeArticleMedia(doc), "article"));
  }

  async function getArticleDetail(slug) {
    const rawArticle = await db
      .collection("articles")
      .findOne({ slug, status: "PUBLISHED" }, { projection: PUBLIC_CONTENT_PROJECTION });
    if (!rawArticle) return null;
    const langs = reviewedLangs(rawArticle, "article");
    const article = sanitizePublicContentDoc(normalizeArticleMedia(rawArticle), "article");
    const related = (
      await db
        .collection("articles")
        .find(
          { slug: { $ne: slug }, category: article.category, status: "PUBLISHED" },
          { projection: { _id: 0, title: 1, slug: 1, image: 1, summary: 1 } }
        )
        .limit(3)
        .toArray()
    ).map(normalizeArticleMedia);
    const now = new Date();
    let products = [];
    if (Array.isArray(article.linked_products) && article.linked_products.length) {
      const found = await db
        .collection("products")
        .find({ slug: { $in: article.linked_products }, status: "PUBLISHED" }, { projection: { _id: 0 } })
        .toArray();
      const bySlug = new Map(found.map((p) => [p.slug, p]));
      products = article.linked_products
        .map((s) => bySlug.get(s))
        .filter(Boolean)
        .map((p) => presentProduct(p, now));
    }
    return { article, related, products, langs };
  }

  async function recipesPreview() {
    const recs = await db
      .collection("recipes")
      .find(
        { status: "PUBLISHED" },
        { projection: { _id: 0, title: 1, slug: 1, image: 1, minutes: 1, category: 1, difficulty: 1 } }
      )
      .toArray();
    const featuredSlugs = new Set(["ragi-dosa", "millet-khichdi", "millet-pulao", "sattu-drink"]);
    recs.sort((a, b) => Number(featuredSlugs.has(b.slug)) - Number(featuredSlugs.has(a.slug)));
    return { recipes: recs.slice(0, 4), count: recs.length };
  }

  async function recipesCount() {
    return db.collection("recipes").countDocuments({ status: "PUBLISHED" });
  }

  async function listRecipes() {
    const list = await db
      .collection("recipes")
      .find({ status: "PUBLISHED" }, { projection: PUBLIC_CONTENT_PROJECTION })
      .toArray();
    return list.map((doc) => sanitizePublicContentDoc(doc, "recipe"));
  }

  async function getRecipeDetail(slug) {
    const rawRecipe = await db
      .collection("recipes")
      .findOne({ slug, status: "PUBLISHED" }, { projection: PUBLIC_CONTENT_PROJECTION });
    if (!rawRecipe) return null;
    const langs = reviewedLangs(rawRecipe, "recipe");
    const recipe = sanitizePublicContentDoc(rawRecipe, "recipe");
    const related = await db
      .collection("recipes")
      .find(
        { slug: { $ne: slug }, category: recipe.category, status: "PUBLISHED" },
        { projection: { _id: 0, title: 1, slug: 1, image: 1, minutes: 1 } }
      )
      .limit(3)
      .toArray();
    const now = new Date();
    const explicit = await db
      .collection("products")
      .find({ status: "PUBLISHED", recipe_slugs: slug }, { projection: { _id: 0 } })
      .limit(10)
      .toArray();
    let products = explicit.map((p) => presentProduct(p, now));
    if (!products.length && Array.isArray(recipe.ingredients) && recipe.ingredients.length) {
      const skip = new Set([
        "salt", "water", "oil", "ghee", "sugar", "taste", "optional", "fresh",
        "tsp", "tbsp", "cup", "cups", "gram", "grams", "chopped", "sliced", "pinch", "garnish",
      ]);
      const tokens = new Set();
      for (const line of recipe.ingredients) {
        for (const w of String(line).toLowerCase().match(/[a-z]+/g) || []) {
          if (w.length > 2 && !skip.has(w)) tokens.add(w);
        }
      }
      const tokenArr = Array.from(tokens).slice(0, 12);
      if (tokenArr.length) {
        const candidates = await db
          .collection("products")
          .find({ status: "PUBLISHED", variant_primary: { $ne: false } }, { projection: { _id: 0 } })
          .toArray();
        products = candidates
          .filter((p) =>
            tokenArr.some((t) => `${p.name || ""} ${p.search_keywords || ""}`.toLowerCase().includes(t))
          )
          .slice(0, 6)
          .map((p) => presentProduct(p, now));
      }
    }
    return { recipe, related, products, langs };
  }

  async function listFarmers() {
    return db.collection("farmer_stories").find({}, { projection: { _id: 0 } }).toArray();
  }

  return {
    listCategories,
    listProducts,
    getCatalogFacets,
    getProductDetail,
    comboBuilderCatalog,
    getActiveCampaign,
    getFestivalCampaign,
    getUpcomingFestivalCampaign,
    listArticles,
    getArticleDetail,
    recipesPreview,
    recipesCount,
    listRecipes,
    getRecipeDetail,
    listFarmers,
  };
}

module.exports = {
  createCatalogRepo,
  parseCampaignTime,
  isCampaignLive,
};
