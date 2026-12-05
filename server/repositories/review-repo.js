const crypto = require("crypto");

function breakdown(docs) {
  const out = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const d of docs) {
    const k = String(Math.round(Number(d.rating || 5)));
    if (out[k] !== undefined) out[k] += 1;
  }
  return out;
}

function summarize(docs) {
  const count = docs.length;
  const average = count
    ? Math.round((docs.reduce((s, d) => s + Number(d.rating || 0), 0) / count) * 10) / 10
    : null;
  return { average, count, breakdown: breakdown(docs) };
}

function createReviewRepo({ db }) {
  async function hasPurchased(userId, productSlug) {
    const order = await db
      .collection("orders")
      .findOne({ user_id: userId, "items.slug": productSlug }, { projection: { _id: 1 } });
    return Boolean(order);
  }

  async function recomputeRating(productSlug) {
    const docs = await db
      .collection("reviews")
      .find({ product_slug: productSlug }, { projection: { _id: 0, rating: 1 } })
      .limit(2000)
      .toArray();
    const s = summarize(docs);
    await db
      .collection("products")
      .updateOne({ slug: productSlug }, { $set: { rating: s.average, rating_count: s.count } });
    return s;
  }

  async function listForProduct(slug, user) {
    const reviews = await db
      .collection("reviews")
      .find({ product_slug: slug }, { projection: { _id: 0 } })
      .sort({ created_at: -1 })
      .limit(200)
      .toArray();
    const my_review = user ? reviews.find((r) => r.user_id === user.id) || null : null;
    const can_review = user ? await hasPurchased(user.id, slug) : false;
    return {
      reviews,
      summary: summarize(reviews),
      can_review,
      my_review,
      signed_in: Boolean(user),
    };
  }

  async function upsertReview(slug, user, input) {
    const prod = await db.collection("products").findOne({ slug }, { projection: { _id: 1 } });
    if (!prod) {
      const err = new Error("Product not found");
      err.statusCode = 404;
      throw err;
    }
    if (!(await hasPurchased(user.id, slug))) {
      const err = new Error("Only customers who have ordered this product can review it.");
      err.statusCode = 403;
      throw err;
    }

    const now = new Date().toISOString();
    const existing = await db
      .collection("reviews")
      .findOne({ product_slug: slug, user_id: user.id }, { projection: { _id: 0, id: 1 } });

    const doc = {
      product_slug: slug,
      user_id: user.id,
      user_name: user.display_name || String(user.email || "").split("@")[0],
      rating: Number(input.rating),
      title: String(input.title || "").trim().slice(0, 120),
      body: String(input.body || "").trim().slice(0, 2000),
      verified_purchase: true,
      updated_at: now,
    };

    if (existing) {
      await db.collection("reviews").updateOne({ id: existing.id }, { $set: doc });
    } else {
      await db.collection("reviews").insertOne({
        ...doc,
        id: crypto.randomUUID(),
        created_at: now,
      });
    }
    return recomputeRating(slug);
  }

  async function deleteReview(reviewId, user) {
    const r = await db
      .collection("reviews")
      .findOne({ id: reviewId }, { projection: { _id: 0, product_slug: 1, user_id: 1 } });
    if (!r) {
      const err = new Error("Review not found");
      err.statusCode = 404;
      throw err;
    }
    if (r.user_id !== user.id && user.role !== "admin") {
      const err = new Error("You can only delete your own review.");
      err.statusCode = 403;
      throw err;
    }
    await db.collection("reviews").deleteOne({ id: reviewId });
    return recomputeRating(r.product_slug);
  }

  return {
    listForProduct,
    upsertReview,
    deleteReview,
  };
}

module.exports = {
  createReviewRepo,
};
