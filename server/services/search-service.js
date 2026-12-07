const FILLER = new Set([
  "organic",
  "cold",
  "pressed",
  "pure",
  "natural",
  "the",
  "and",
  "of",
  "with",
  "a",
  "an",
  "for",
  "buy",
]);
const LOCAL_FIELDS = ["odia_name", "hindi_name", "bengali_name"];

function normalize(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^\w\s\u0900-\u0DFF]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stem(token) {
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function tokens(str) {
  return normalize(str)
    .split(" ")
    .filter((t) => t.length > 1 || /^\d+$/.test(t))
    .map(stem);
}

function meaningful(toks) {
  const core = toks.filter((t) => !FILLER.has(t));
  return core.length ? core : toks;
}

function nameParts(name) {
  const base = String(name || "").replace(/\(.*?\)/g, " ");
  const parens = [];
  for (const m of String(name || "").matchAll(/\((.*?)\)/g)) {
    parens.push(m[1]);
  }
  return [base, parens.join(" ")];
}

function isSubset(subSet, superSet) {
  for (const x of subSet) {
    if (!superSet.has(x)) return false;
  }
  return true;
}

function classifyProduct(q, p, categoryMap) {
  const qn = normalize(q);
  const qt = meaningful(tokens(q));
  if (!qn || !qt.length) return null;
  const qset = new Set(qt);
  const name = p.name || "";

  if (name.trim().toLowerCase() === String(q || "").trim().toLowerCase()) {
    return [1, "exact"];
  }
  const [base, paren] = nameParts(name);
  const coreVariants = new Set([
    meaningful(tokens(name)).join(" "),
    meaningful(tokens(base)).join(" "),
  ]);
  if (paren) {
    coreVariants.add(meaningful(tokens(paren)).join(" "));
  }
  if (normalize(name) === qn || coreVariants.has(qt.join(" "))) {
    return [2, "name"];
  }

  for (const a of p.aliases || []) {
    const at = new Set(meaningful(tokens(a)));
    if (at.size && isSubset(qset, at)) {
      return [3, "alias"];
    }
  }

  for (const f of LOCAL_FIELDS) {
    for (const part of String(p[f] || "").split(/[,(/)]/)) {
      const at = new Set(meaningful(tokens(part)));
      if (at.size && isSubset(qset, at)) {
        return [3.5, "local"];
      }
    }
  }

  if (isSubset(qset, new Set(tokens(name)))) {
    return [4, "partial"];
  }

  for (const cn of [categoryMap[p.category], p.subcategory]) {
    if (!cn) continue;
    if (isSubset(qset, new Set(tokens(cn)))) {
      return [5, "category"];
    }
  }
  return null;
}

function levenshteinRatio(a, b) {
  const s = a.length;
  const t = b.length;
  if (!s && !t) return 1;
  const dp = Array.from({ length: s + 1 }, () => new Array(t + 1).fill(0));
  for (let i = 0; i <= s; i++) dp[i][0] = i;
  for (let j = 0; j <= t; j++) dp[0][j] = j;
  for (let i = 1; i <= s; i++) {
    for (let j = 1; j <= t; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return 1 - dp[s][t] / Math.max(s, t);
}

function createSearchService({ db }) {
  async function getCategoryMap() {
    const cats = await db
      .collection("categories")
      .find({}, { projection: { _id: 0, slug: 1, name: 1 } })
      .toArray();
    const map = {};
    for (const c of cats) map[c.slug] = c.name;
    return map;
  }

  async function rankProducts(q, baseFilter = { status: "PUBLISHED", variant_primary: { $ne: false } }, limit = 200) {
    const qt = meaningful(tokens(q));
    if (!qt.length) return [];
    const cats = await getCategoryMap();

    const docs = await db
      .collection("products")
      .find(baseFilter, { projection: { _id: 0 } })
      .toArray();

    const hits = [];
    for (const p of docs) {
      const cls = classifyProduct(q, p, cats);
      if (!cls) continue;
      const [tier, matchType] = cls;
      hits.push({
        tier,
        sales: Number(p.sales_count || 0),
        outOfStock: Boolean(p.out_of_stock || Number(p.stock || 0) <= 0),
        product: { ...p, match_type: matchType },
      });
    }

    hits.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.outOfStock !== b.outOfStock) return Number(a.outOfStock) - Number(b.outOfStock);
      if (a.sales !== b.sales) return b.sales - a.sales;
      return String(a.product.name || "").localeCompare(String(b.product.name || ""));
    });

    return hits.slice(0, limit).map((h) => h.product);
  }

  async function suggest(q, limit = 8) {
    const ranked = await rankProducts(q, { status: "PUBLISHED", variant_primary: { $ne: false } }, limit);
    return ranked.map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      image: p.image,
      image_set: Array.isArray(p.image_set) ? p.image_set : undefined,
      price: p.price,
    }));
  }

  async function didYouMean(q) {
    const qn = normalize(q);
    if (qn.length < 3) return null;
    const docs = await db
      .collection("products")
      .find({ status: "PUBLISHED", variant_primary: { $ne: false } }, { projection: { _id: 0, name: 1 } })
      .toArray();
    let best = null;
    let bestScore = 0;
    for (const p of docs) {
      const cand = normalize(p.name);
      const ratio = levenshteinRatio(qn, cand);
      if (ratio > 0.6 && ratio > bestScore) {
        bestScore = ratio;
        best = p.name;
      }
      for (const w of tokens(p.name)) {
        const wr = levenshteinRatio(qn, w);
        if (wr > 0.72 && wr > bestScore) {
          bestScore = wr;
          best = w;
        }
      }
    }
    return best;
  }

  async function logSearch(q, results) {
    try {
      const hits = Array.isArray(results) ? results : [];
      await db.collection("search_logs").insertOne({
        q: String(q || "").slice(0, 120),
        query: q,
        norm: normalize(q).slice(0, 120),
        results: hits.length,
        result_count: hits.length,
        zero: hits.length === 0,
        alias_hit: hits.some((h) => h.match_type === "alias" || h.match_type === "local"),
        at: new Date().toISOString(),
      });
    } catch {
      /* best-effort analytics */
    }
  }

  return {
    rankProducts,
    suggest,
    didYouMean,
    logSearch,
  };
}

module.exports = {
  normalize,
  tokens,
  meaningful,
  classifyProduct,
  createSearchService,
};
