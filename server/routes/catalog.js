const express = require("express");
const { presentProduct } = require("../catalog-logic");
const { normalize } = require("../services/search-service");

function createCatalogRouter({ db, catalogRepo, searchService, authMiddleware }) {
  const router = express.Router();

  router.get("/categories", async (_req, res, next) => {
    try {
      res.json(await catalogRepo.listCategories());
    } catch (err) {
      next(err);
    }
  });

  router.get("/products", async (req, res, next) => {
    try {
      res.json({ products: await catalogRepo.listProducts(req.query) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/catalog/facets", async (req, res, next) => {
    try {
      res.json(await catalogRepo.getCatalogFacets(req.query.category));
    } catch (err) {
      next(err);
    }
  });

  router.get("/products/:slug", async (req, res, next) => {
    try {
      const detail = await catalogRepo.getProductDetail(req.params.slug);
      if (!detail) return res.status(404).json({ detail: "Product not found" });
      return res.json(detail);
    } catch (err) {
      return next(err);
    }
  });

  router.get("/combo-builder", async (_req, res, next) => {
    try {
      res.json(await catalogRepo.comboBuilderCatalog());
    } catch (err) {
      next(err);
    }
  });

  router.get("/campaign/active", async (_req, res, next) => {
    try {
      res.json({ campaign: await catalogRepo.getActiveCampaign() });
    } catch (err) {
      next(err);
    }
  });

  router.get("/campaign/festival", async (_req, res, next) => {
    try {
      res.json({ campaign: await catalogRepo.getFestivalCampaign() });
    } catch (err) {
      next(err);
    }
  });

  router.get("/campaign/festival/upcoming", async (req, res, next) => {
    try {
      res.json({ campaign: await catalogRepo.getUpcomingFestivalCampaign(req.query.days) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/articles", async (req, res, next) => {
    try {
      res.json({ articles: await catalogRepo.listArticles(req.query.category) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/articles/:slug", async (req, res, next) => {
    try {
      const detail = await catalogRepo.getArticleDetail(req.params.slug);
      if (!detail) return res.status(404).json({ detail: "Article not found" });
      return res.json(detail);
    } catch (err) {
      return next(err);
    }
  });

  router.get("/recipes/preview", async (_req, res, next) => {
    try {
      res.json(await catalogRepo.recipesPreview());
    } catch (err) {
      next(err);
    }
  });

  router.get("/recipes-count", async (_req, res, next) => {
    try {
      res.json({ count: await catalogRepo.recipesCount() });
    } catch (err) {
      next(err);
    }
  });

  router.get("/recipes", authMiddleware.requireAuth, async (_req, res, next) => {
    try {
      res.json({ recipes: await catalogRepo.listRecipes() });
    } catch (err) {
      next(err);
    }
  });

  router.get("/recipes/:slug", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const detail = await catalogRepo.getRecipeDetail(req.params.slug);
      if (!detail) return res.status(404).json({ detail: "Recipe not found" });
      return res.json(detail);
    } catch (err) {
      return next(err);
    }
  });

  router.get("/farmers", async (_req, res, next) => {
    try {
      res.json({ farmers: await catalogRepo.listFarmers() });
    } catch (err) {
      next(err);
    }
  });

  router.get("/search", async (req, res, next) => {
    try {
      const q = String(req.query.q || "").trim().slice(0, 120);
      if (normalize(q).length < 2) {
        return res.json({ query: q, products: [], recipes: [], articles: [], did_you_mean: null, counts: {} });
      }
      const now = new Date();
      const ranked = await searchService.rankProducts(
        q,
        { status: "PUBLISHED", variant_primary: { $ne: false } },
        200
      );
      const groups = Array.from(new Set(ranked.map((p) => p.variant_group || p.slug)));
      const sizesByGroup = new Map();
      if (groups.length) {
        const sibs = await db
          .collection("products")
          .find(
            { variant_group: { $in: groups }, status: "PUBLISHED" },
            { projection: { _id: 0, variant_group: 1, pack_size: 1 } }
          )
          .toArray();
        for (const s of sibs) {
          if (!sizesByGroup.has(s.variant_group)) sizesByGroup.set(s.variant_group, []);
          if (s.pack_size) sizesByGroup.get(s.variant_group).push(s.pack_size);
        }
      }
      const counts = {};
      const products = ranked.slice(0, 60).map((p) => {
        const out = presentProduct(p, now);
        out.match_type = p.match_type;
        out.pack_sizes = sizesByGroup.get(p.variant_group || p.slug) || [p.pack_size].filter(Boolean);
        counts[p.match_type] = (counts[p.match_type] || 0) + 1;
        return out;
      });

      const words = normalize(q).split(" ").filter((w) => w.length > 1);
      const titleMatches = (t) => words.every((w) => normalize(t).includes(w));
      const allArticles = await db
        .collection("articles")
        .find(
          { status: "PUBLISHED" },
          { projection: { _id: 0, title: 1, slug: 1, image: 1, summary: 1, category: 1 } }
        )
        .toArray();
      const allRecipes = await db
        .collection("recipes")
        .find(
          { status: "PUBLISHED" },
          { projection: { _id: 0, title: 1, slug: 1, image: 1, summary: 1, minutes: 1 } }
        )
        .toArray();

      const articles = allArticles.filter((a) => titleMatches(a.title)).slice(0, 6);
      const recipes = allRecipes.filter((r) => titleMatches(r.title)).slice(0, 6);

      if (req.query.log !== "false") {
        searchService.logSearch(q, products).catch(() => {});
      }

      const dym = products.length ? null : await searchService.didYouMean(q);
      return res.json({ query: q, products, recipes, articles, counts, did_you_mean: dym });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/search/suggest", async (req, res, next) => {
    try {
      const q = String(req.query.q || "").trim().slice(0, 60);
      if (normalize(q).length < 2) return res.json({ suggestions: [] });
      return res.json({ suggestions: await searchService.suggest(q, 8) });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = {
  createCatalogRouter,
};
