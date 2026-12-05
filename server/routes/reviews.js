const express = require("express");
const { reviewSchema, parseBody } = require("../validators/schemas");

function createReviewsRouter({ reviewRepo, authMiddleware }) {
  const router = express.Router();

  router.get("/products/:slug/reviews", authMiddleware.attachOptionalUser, async (req, res, next) => {
    try {
      res.json(await reviewRepo.listForProduct(req.params.slug, req.user));
    } catch (err) {
      next(err);
    }
  });

  router.post("/products/:slug/reviews", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const input = parseBody(reviewSchema, req.body);
      const summary = await reviewRepo.upsertReview(req.params.slug, req.user, input);
      res.json({ status: "ok", summary });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/reviews/:id", authMiddleware.requireAuth, async (req, res, next) => {
    try {
      const summary = await reviewRepo.deleteReview(req.params.id, req.user);
      res.json({ status: "ok", summary });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createReviewsRouter,
};
