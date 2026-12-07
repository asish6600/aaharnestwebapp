const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");
const { presentProduct, lowStock, discountPct, comboPricing } = require("../catalog-logic");
const { validateSafeUrl } = require("../validators/studio-schemas");
const {
  UploadError,
  safeJoinWithin,
  validateImageUpload,
  parseMultipartForm,
} = require("../security/upload");
const {
  WM_DEFAULT,
  WM_POSITIONS,
  MIN_SIDE,
  sha256Buffer,
  computeDhash,
  hammingHex64,
  inspectImage,
  applyClassicEnhancement,
  renderDerivatives,
  rebuildGallery,
} = require("../services/image-pipeline");

function escapeRegex(s) {
  return String(s || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeDealDatetime(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const s = String(raw).trim();
  if (!s) return null;
  // Bare YYYY-MM-DDTHH:mm from datetime-local represents IST (+05:30)
  const withTz = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s) ? `${s}+05:30` : s;
  const dt = new Date(withTz);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString();
}

function createStudioCatalogRouter({ db, config, studioSec }) {
  const router = express.Router();
  const storageRoot = path.resolve(config.storageLocalRoot || path.join(__dirname, "..", "storage"));

  // ---------------- PRODUCTS & VARIANTS ----------------
  router.get(
    "/studio/products",
    studioSec.requirePerm("products.manage", "inventory.manage", "deals.manage"),
    async (req, res, next) => {
      try {
        const q = {};
        if (req.query.status) q.status = String(req.query.status);
        if (req.query.combos === "true") q.is_combo = true;
        else if (req.query.combos === "false") q.is_combo = { $ne: true };
        if (req.query.q) {
          const rx = { $regex: escapeRegex(req.query.q), $options: "i" };
          q.$or = [{ name: rx }, { slug: rx }, { sku: rx }, { variant_group: rx }];
        }
        const page = Math.max(1, Number(req.query.page || 1));
        const size = Math.min(200, Math.max(5, Number(req.query.page_size || 20)));
        const total = await db.collection("products").countDocuments(q);
        const rows = await db
          .collection("products")
          .find(q, { projection: { _id: 0 } })
          .sort({ updated_at: -1, name: 1 })
          .skip((page - 1) * size)
          .limit(size)
          .toArray();
        const now = new Date();
        res.json({ items: rows.map((p) => presentProduct(p, now, { admin: true })), total });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post("/admin/products", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const b = req.body || {};
      const name = String(b.name || "").trim();
      const slug = String(b.slug || name)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      if (!name || !slug) {
        return res.status(400).json({ detail: "Product name and valid slug are required." });
      }
      if (await db.collection("products").findOne({ slug })) {
        return res.status(409).json({ detail: "A product with this slug already exists." });
      }
      const price = Math.max(1, Number(b.price || 0));
      const mrp = Math.max(price, Number(b.mrp || price));
      const nowIso = new Date().toISOString();
      const doc = {
        id: crypto.randomUUID(),
        slug,
        name,
        sku: String(b.sku || slug.toUpperCase()).trim(),
        category: String(b.category || "organic-millets-grains").trim(),
        price,
        mrp,
        discount: discountPct(mrp, price),
        pack_size: String(b.pack_size || "").trim(),
        stock: Math.max(0, Number(b.stock || 0)),
        out_of_stock: Boolean(b.out_of_stock),
        short_description: String(b.short_description || "").trim(),
        description: String(b.description || "").trim(),
        ingredients: String(b.ingredients || "").trim(),
        nutrition: b.nutrition || null,
        shelf_life: String(b.shelf_life || "").trim(),
        origin: String(b.origin || "").trim(),
        variant_group: b.variant_group ? String(b.variant_group).trim() : slug,
        variant_primary: b.variant_primary !== undefined ? Boolean(b.variant_primary) : true,
        is_combo: Boolean(b.is_combo),
        combo_items: Array.isArray(b.combo_items) ? b.combo_items : [],
        combo_discount_pct: Number(b.combo_discount_pct || 0),
        net_quantity: String(b.net_quantity || "").trim(),
        image: (() => {
          try {
            return validateSafeUrl(String(b.image || ""), { allowRelative: true, allowEmpty: true });
          } catch (e) {
            const err = new Error(e.message);
            err.statusCode = 400;
            throw err;
          }
        })(),
        images: Array.isArray(b.images)
          ? b.images.map((u) => {
              try {
                return validateSafeUrl(String(u || ""), { allowRelative: true, allowEmpty: false });
              } catch (e) {
                const err = new Error(e.message);
                err.statusCode = 400;
                throw err;
              }
            })
          : [],
        odia_name: String(b.odia_name || "").trim(),
        status: b.status === "DRAFT" ? "DRAFT" : "PUBLISHED",
        admin_managed: true,
        created_at: nowIso,
        updated_at: nowIso,
      };
      await db.collection("products").insertOne(doc);
      await studioSec.audit("product.created", {
        actor: req.staff,
        req,
        targetType: "product",
        targetId: slug,
        after: { name, price, stock: doc.stock, variant_group: doc.variant_group },
      });
      return res.json({ product: presentProduct(doc, new Date(), { admin: true }) });
    } catch (err) {
      return next(err);
    }
  });

  router.put("/admin/products/:slug", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const existing = await db.collection("products").findOne({ slug: req.params.slug }, { projection: { _id: 0 } });
      if (!existing) return res.status(404).json({ detail: "Product not found." });
      const b = req.body || {};
      const allowed = [
        "name", "sku", "category", "price", "mrp", "pack_size", "stock", "out_of_stock",
        "low_stock_threshold", "short_description", "description", "ingredients", "nutrition",
        "shelf_life", "origin", "variant_group", "variant_primary", "image", "images",
        "odia_name", "status", "is_combo", "combo_items", "combo_discount_pct", "net_quantity",
      ];
      const upd = { admin_managed: true, updated_at: new Date().toISOString() };
      for (const k of allowed) {
        if (b[k] !== undefined) upd[k] = b[k];
      }
      try {
        if (upd.image !== undefined) {
          upd.image = validateSafeUrl(String(upd.image || ""), { allowRelative: true, allowEmpty: true });
        }
        if (upd.images !== undefined) {
          if (!Array.isArray(upd.images)) throw new Error("images must be an array.");
          upd.images = upd.images.map((u) => validateSafeUrl(String(u || ""), { allowRelative: true, allowEmpty: false }));
        }
      } catch (e) {
        return res.status(400).json({ detail: e.message });
      }
      if (upd.price !== undefined || upd.mrp !== undefined) {
        const nextPrice = Number(upd.price ?? existing.price);
        const nextMrp = Math.max(nextPrice, Number(upd.mrp ?? existing.mrp));
        upd.price = nextPrice;
        upd.mrp = nextMrp;
        upd.discount = discountPct(nextMrp, nextPrice);
      }
      await db.collection("products").updateOne({ slug: existing.slug }, { $set: upd });
      const fresh = await db.collection("products").findOne({ slug: existing.slug }, { projection: { _id: 0 } });
      await studioSec.audit("product.updated", {
        actor: req.staff,
        req,
        targetType: "product",
        targetId: existing.slug,
        after: upd,
      });
      return res.json({ product: presentProduct(fresh, new Date(), { admin: true }) });
    } catch (err) {
      return next(err);
    }
  });

  router.delete("/admin/products/:slug", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const existing = await db.collection("products").findOne({ slug: req.params.slug }, { projection: { _id: 0 } });
      if (!existing) return res.status(404).json({ detail: "Product not found." });
      await db.collection("products").updateOne(
        { slug: req.params.slug },
        { $set: { status: "ARCHIVED", deleted: true, updated_at: new Date().toISOString() } }
      );
      await studioSec.audit("product.archived", {
        actor: req.staff,
        req,
        targetType: "product",
        targetId: req.params.slug,
      });
      return res.json({ status: "ok" });
    } catch (err) {
      return next(err);
    }
  });

  router.put("/studio/products/:slug/status", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const status = req.body?.status;
      if (!["PUBLISHED", "DRAFT", "ARCHIVED"].includes(status)) {
        return res.status(400).json({ detail: "Invalid product status." });
      }
      const r = await db.collection("products").updateOne(
        { slug: req.params.slug },
        { $set: { status, admin_managed: true, updated_at: new Date().toISOString() } }
      );
      if (!r.matchedCount) return res.status(404).json({ detail: "Product not found." });
      await studioSec.audit("product.status", { actor: req.staff, req, targetType: "product", targetId: req.params.slug, after: { status } });
      return res.json({ status });
    } catch (err) {
      return next(err);
    }
  });

  router.put("/admin/products/:slug/flags", studioSec.requirePerm("products.manage", "deals.manage"), async (req, res, next) => {
    try {
      const b = req.body || {};
      const upd = { admin_managed: true, updated_at: new Date().toISOString() };
      for (const k of ["featured", "top_seller_rank", "is_new", "sales_count"]) {
        if (b[k] !== undefined) upd[k] = b[k];
      }
      if (b.clear_rank) upd.top_seller_rank = null;
      const r = await db.collection("products").updateOne({ slug: req.params.slug }, { $set: upd });
      if (!r.matchedCount) return res.status(404).json({ detail: "Product not found." });
      const fresh = await db.collection("products").findOne({ slug: req.params.slug }, { projection: { _id: 0 } });
      return res.json({ product: presentProduct(fresh, new Date(), { admin: true }) });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/studio/products/:slug/aliases", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const p = await db.collection("products").findOne({ slug: req.params.slug }, { projection: { _id: 0, aliases: 1 } });
      if (!p) return res.status(404).json({ detail: "Product not found." });
      return res.json({ aliases: p.aliases || [] });
    } catch (err) {
      return next(err);
    }
  });

  router.put("/studio/products/:slug/aliases", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const aliases = Array.isArray(req.body?.aliases)
        ? req.body.aliases.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 40)
        : [];
      const r = await db.collection("products").updateOne(
        { slug: req.params.slug },
        { $set: { aliases, aliases_norm: aliases.map((a) => a.toLowerCase()), updated_at: new Date().toISOString() } }
      );
      if (!r.matchedCount) return res.status(404).json({ detail: "Product not found." });
      return res.json({ aliases });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/studio/products/:slug/local-names", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const p = await db
        .collection("products")
        .findOne({ slug: req.params.slug }, { projection: { _id: 0, odia_name: 1, hindi_name: 1, bengali_name: 1 } });
      if (!p) return res.status(404).json({ detail: "Product not found." });
      return res.json({ odia_name: p.odia_name || "", hindi_name: p.hindi_name || "", bengali_name: p.bengali_name || "" });
    } catch (err) {
      return next(err);
    }
  });

  router.put("/studio/products/:slug/local-names", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const upd = {
        odia_name: String(req.body?.odia_name || "").trim(),
        hindi_name: String(req.body?.hindi_name || "").trim(),
        bengali_name: String(req.body?.bengali_name || "").trim(),
        updated_at: new Date().toISOString(),
      };
      const r = await db.collection("products").updateOne({ slug: req.params.slug }, { $set: upd });
      if (!r.matchedCount) return res.status(404).json({ detail: "Product not found." });
      return res.json(upd);
    } catch (err) {
      return next(err);
    }
  });

  // ---------------- INVENTORY ----------------
  router.get("/admin/inventory", studioSec.requirePerm("inventory.manage"), async (req, res, next) => {
    try {
      const rows = await db
        .collection("products")
        .find({ status: { $ne: "ARCHIVED" } }, { projection: { _id: 0 } })
        .sort({ stock: 1, name: 1 })
        .toArray();
      const qStr = String(req.query.q || "").trim().toLowerCase();
      const filter = String(req.query.filter || "");
      const now = new Date();
      let items = rows.map((p) => presentProduct(p, now, { admin: true }));
      if (qStr) {
        items = items.filter(
          (p) =>
            p.name?.toLowerCase().includes(qStr) ||
            p.slug?.toLowerCase().includes(qStr) ||
            p.sku?.toLowerCase().includes(qStr)
        );
      }
      const counts = {
        "": items.length,
        all: items.length,
        low: items.filter((p) => lowStock(p) && !p.out_of_stock && p.stock > 0).length,
        out: items.filter((p) => p.out_of_stock || p.stock <= 0).length,
        in: items.filter((p) => !p.out_of_stock && p.stock > 0).length,
      };
      if (filter === "out") items = items.filter((p) => p.out_of_stock || p.stock <= 0);
      else if (filter === "low") items = items.filter((p) => lowStock(p) && !p.out_of_stock && p.stock > 0);
      else if (filter === "in") items = items.filter((p) => !p.out_of_stock && p.stock > 0);
      res.json({ items, total: items.length, counts });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/admin/inventory/:slug", studioSec.requirePerm("inventory.manage"), async (req, res, next) => {
    try {
      const p = await db.collection("products").findOne({ slug: req.params.slug }, { projection: { _id: 0 } });
      if (!p) return res.status(404).json({ detail: "Product not found." });
      const b = req.body || {};
      const upd = { admin_managed: true, updated_at: new Date().toISOString() };
      if (b.stock !== undefined) upd.stock = Math.max(0, Math.trunc(Number(b.stock)));
      if (b.sku !== undefined) upd.sku = String(b.sku || "").trim();
      if (b.out_of_stock !== undefined) upd.out_of_stock = Boolean(b.out_of_stock);
      if (b.low_stock_threshold !== undefined) {
        upd.low_stock_threshold = b.low_stock_threshold === null || b.low_stock_threshold === ""
          ? null
          : Math.max(0, Math.trunc(Number(b.low_stock_threshold)));
      }
      await db.collection("products").updateOne({ slug: p.slug }, { $set: upd });
      const fresh = await db.collection("products").findOne({ slug: p.slug }, { projection: { _id: 0 } });
      await studioSec.audit("inventory.updated", {
        actor: req.staff,
        req,
        targetType: "product",
        targetId: p.slug,
        before: { stock: p.stock, sku: p.sku || "", out_of_stock: p.out_of_stock },
        after: upd,
      });
      return res.json({ product: presentProduct(fresh, new Date(), { admin: true }) });
    } catch (err) {
      return next(err);
    }
  });

  // ---------------- CATEGORIES & DEALS ----------------
  router.get("/studio/categories", studioSec.requirePerm("products.manage", "content.manage"), async (_req, res, next) => {
    try {
      const rows = await db.collection("categories").find({}, { projection: { _id: 0 } }).sort({ order: 1, name: 1 }).toArray();
      const prods = await db.collection("products").find({ status: { $ne: "ARCHIVED" } }, { projection: { _id: 0, category: 1 } }).toArray();
      const countByCat = new Map();
      for (const p of prods) {
        if (p.category) countByCat.set(p.category, (countByCat.get(p.category) || 0) + 1);
      }
      const items = rows.map((c) => ({
        ...c,
        note: c.note ?? c.description ?? "",
        status: c.status || "PUBLISHED",
        product_count: countByCat.get(c.slug) || 0,
      }));
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.post("/studio/categories", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const b = req.body || {};
      const name = String(b.name || "").trim();
      const slug = String(b.slug || name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      if (!name || !slug) return res.status(400).json({ detail: "Category name & slug required." });
      if (await db.collection("categories").findOne({ slug })) return res.status(409).json({ detail: "Category exists." });
      const note = String(b.note ?? b.description ?? "").trim();
      const status = b.status === "DRAFT" ? "DRAFT" : "PUBLISHED";
      const subcategories = Array.isArray(b.subcategories) ? b.subcategories : [];
      const doc = {
        slug,
        name,
        note,
        description: note,
        image: String(b.image || "").trim(),
        subcategories,
        status,
        order: Number(b.order || 99),
        updated_at: new Date().toISOString(),
      };
      await db.collection("categories").insertOne(doc);
      await studioSec.audit("category.created", { actor: req.staff, req, targetType: "category", targetId: slug });
      return res.json({ category: doc });
    } catch (err) {
      return next(err);
    }
  });

  router.put("/studio/categories/:slug", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const b = req.body || {};
      const upd = { updated_at: new Date().toISOString() };
      for (const k of ["name", "description", "note", "image", "order", "status", "subcategories"]) {
        if (b[k] !== undefined) upd[k] = b[k];
      }
      if (b.note !== undefined && b.description === undefined) upd.description = String(b.note || "").trim();
      if (b.status !== undefined) upd.status = b.status === "DRAFT" ? "DRAFT" : "PUBLISHED";
      const r = await db.collection("categories").updateOne({ slug: req.params.slug }, { $set: upd });
      if (!r.matchedCount) return res.status(404).json({ detail: "Category not found." });
      await studioSec.audit("category.updated", { actor: req.staff, req, targetType: "category", targetId: req.params.slug, after: upd });
      return res.json({ category: await db.collection("categories").findOne({ slug: req.params.slug }, { projection: { _id: 0 } }) });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/studio/featured-categories", studioSec.requirePerm("products.manage", "content.manage"), async (_req, res, next) => {
    try {
      const doc = (await db.collection("app_config").findOne({ key: "featured_categories" }, { projection: { _id: 0 } })) || {};
      res.json({ slugs: doc.slugs || [] });
    } catch (err) {
      next(err);
    }
  });

  router.put("/studio/featured-categories", studioSec.requirePerm("products.manage", "content.manage"), async (req, res, next) => {
    try {
      const slugs = Array.isArray(req.body?.slugs) ? req.body.slugs.map((s) => String(s || "").trim()).filter(Boolean) : [];
      await db.collection("app_config").updateOne({ key: "featured_categories" }, { $set: { key: "featured_categories", slugs } }, { upsert: true });
      res.json({ slugs });
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/deals", studioSec.requirePerm("deals.manage"), async (_req, res, next) => {
    try {
      const now = new Date();
      const deals = await db.collection("products").find({ is_todays_deal: true }, { projection: { _id: 0 } }).sort({ deal_order: 1 }).toArray();
      const candidates = await db.collection("products").find({ is_todays_deal: { $ne: true }, status: "PUBLISHED", is_combo: { $ne: true } }, { projection: { _id: 0, slug: 1, name: 1, image: 1, price: 1, mrp: 1, stock: 1, category: 1, pack_size: 1 } }).sort({ name: 1 }).toArray();
      res.json({ deals: deals.map((d) => presentProduct(d, now, { admin: true })), candidates });
    } catch (err) {
      next(err);
    }
  });

  router.post("/admin/deals", studioSec.requirePerm("deals.manage"), async (req, res, next) => {
    try {
      const b = req.body || {};
      const p = await db.collection("products").findOne({ slug: b.slug }, { projection: { _id: 0 } });
      if (!p) return res.status(404).json({ detail: "Product not found" });
      if (p.is_combo) return res.status(400).json({ detail: "Combo Boxes cannot be added to Today's Deals." });
      const dealPrice = b.deal_discount !== undefined ? Math.round(((p.mrp || p.price || 0) * (100 - Number(b.deal_discount))) / 100) : Number(b.deal_price);
      if (!dealPrice || dealPrice > Number(p.price || 0)) {
        return res.status(400).json({ detail: "A deal price must be lower than the regular selling price." });
      }
      const dealDiscount = discountPct(p.mrp || dealPrice, dealPrice);
      const maxOrderRow = await db.collection("products").find({ is_todays_deal: true }, { projection: { _id: 0, deal_order: 1 } }).sort({ deal_order: -1 }).limit(1).toArray();
      const nextOrder = Number(maxOrderRow[0]?.deal_order || 0) + 1;
      const dealStock = b.clear_stock ? null : (b.deal_stock !== undefined && b.deal_stock !== null && b.deal_stock !== "" ? Math.max(0, Math.trunc(Number(b.deal_stock))) : null);
      const dealStartAt = b.clear_dates ? null : normalizeDealDatetime(b.deal_start_at);
      const dealEndAt = b.clear_dates ? null : normalizeDealDatetime(b.deal_end_at);
      const setObj = {
        is_todays_deal: true,
        deal_visible: b.deal_visible !== undefined ? Boolean(b.deal_visible) : true,
        deal_order: p.deal_order || nextOrder,
        deal_price: dealPrice,
        deal_discount: dealDiscount,
        deal_badge: String(b.deal_badge || "Today's Deal").trim() || "Today's Deal",
        deal_stock: dealStock,
        deal_start_at: dealStartAt,
        deal_end_at: dealEndAt,
        updated_at: new Date().toISOString(),
      };
      await db.collection("products").updateOne({ slug: p.slug }, { $set: setObj });
      await studioSec.audit("deal.added", { actor: req.staff, req, targetType: "product", targetId: p.slug, after: setObj });
      return res.json({ deal: presentProduct(await db.collection("products").findOne({ slug: p.slug }, { projection: { _id: 0 } }), new Date(), { admin: true }) });
    } catch (err) {
      return next(err);
    }
  });

  router.put("/admin/deals/reorder", studioSec.requirePerm("deals.manage"), async (req, res, next) => {
    try {
      const slugs = Array.isArray(req.body?.slugs) ? req.body.slugs.map((s) => String(s || "").trim()).filter(Boolean) : [];
      for (let i = 0; i < slugs.length; i++) {
        await db.collection("products").updateOne({ slug: slugs[i], is_todays_deal: true }, { $set: { deal_order: i + 1, updated_at: new Date().toISOString() } });
      }
      await studioSec.audit("deals.reordered", { actor: req.staff, req, targetType: "deals", after: { slugs } });
      return res.json({ status: "ok", slugs });
    } catch (err) {
      return next(err);
    }
  });

  router.put("/admin/deals/:slug", studioSec.requirePerm("deals.manage"), async (req, res, next) => {
    try {
      const p = await db.collection("products").findOne({ slug: req.params.slug, is_todays_deal: true }, { projection: { _id: 0 } });
      if (!p) return res.status(404).json({ detail: "Deal not found" });
      const b = req.body || {};
      const upd = { updated_at: new Date().toISOString() };
      if (b.deal_visible !== undefined) upd.deal_visible = Boolean(b.deal_visible);
      if (b.deal_badge !== undefined) upd.deal_badge = String(b.deal_badge || "").trim() || "Today's Deal";
      if (b.deal_discount !== undefined || b.deal_price !== undefined) {
        const mrp = Number(p.mrp || p.price || 0);
        const price = b.deal_discount !== undefined ? Math.round((mrp * (100 - Number(b.deal_discount))) / 100) : Number(b.deal_price);
        if (!price || price > Number(p.price || 0)) {
          return res.status(400).json({ detail: "A deal price must be lower than the regular selling price." });
        }
        upd.deal_price = price;
        upd.deal_discount = discountPct(mrp || price, price);
      }
      if (b.clear_dates) {
        upd.deal_start_at = null;
        upd.deal_end_at = null;
      } else {
        if (b.deal_start_at !== undefined) upd.deal_start_at = normalizeDealDatetime(b.deal_start_at);
        if (b.deal_end_at !== undefined) upd.deal_end_at = normalizeDealDatetime(b.deal_end_at);
      }
      if (b.clear_stock) {
        upd.deal_stock = null;
      } else if (b.deal_stock !== undefined) {
        upd.deal_stock = b.deal_stock === null || b.deal_stock === "" ? null : Math.max(0, Math.trunc(Number(b.deal_stock)));
      }
      await db.collection("products").updateOne({ slug: p.slug }, { $set: upd });
      await studioSec.audit("deal.updated", { actor: req.staff, req, targetType: "product", targetId: p.slug, after: upd });
      return res.json({ deal: presentProduct(await db.collection("products").findOne({ slug: p.slug }, { projection: { _id: 0 } }), new Date(), { admin: true }) });
    } catch (err) {
      return next(err);
    }
  });

  router.delete("/admin/deals/:slug", studioSec.requirePerm("deals.manage"), async (req, res, next) => {
    try {
      await db.collection("products").updateOne({ slug: req.params.slug }, { $set: { is_todays_deal: false, deal_visible: false, updated_at: new Date().toISOString() } });
      await studioSec.audit("deal.removed", { actor: req.staff, req, targetType: "product", targetId: req.params.slug });
      res.json({ status: "ok" });
    } catch (err) {
      next(err);
    }
  });

  router.post("/admin/combos/preview", studioSec.requirePerm("deals.manage", "products.manage"), async (req, res, next) => {
    try {
      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      const pct = Math.max(0, Math.min(50, Number(req.body?.discount_pct || 0)));
      const slugs = items.map((it) => String(it?.slug || "").trim()).filter(Boolean);
      const found = slugs.length
        ? await db.collection("products").find({ slug: { $in: slugs }, is_combo: { $ne: true }, status: { $ne: "ARCHIVED" } }, { projection: { _id: 0, slug: 1, name: 1, image: 1, price: 1, mrp: 1, pack_size: 1, stock: 1 } }).toArray()
        : [];
      const bySlug = new Map(found.map((p) => [p.slug, p]));
      const members = [];
      for (const it of items) {
        const p = bySlug.get(String(it?.slug || "").trim());
        if (!p) continue;
        const qty = Math.max(1, Math.trunc(Number(it.qty || 1)));
        members.push({ ...p, qty, line_total: Number(p.price || 0) * qty });
      }
      if (!members.length) {
        return res.json({ members: [], items_total: 0, combo_price: 0, savings: 0, discount_pct: pct });
      }
      return res.json({ members, ...comboPricing(members, pct) });
    } catch (err) {
      return next(err);
    }
  });

  // ---------------- PRODUCT IMAGE UPLOADS & LISTING ----------------
  const multipartRaw = express.raw({ type: "multipart/form-data", limit: "11mb" });

  function saveUploadedImageBuffer({ buffer, contentType, originalName }) {
    const meta = validateImageUpload({ buffer, contentType, originalName });
    const uploadsDir = path.join(storageRoot, "uploads");
    fs.mkdirSync(uploadsDir, { recursive: true });
    const storedName = `${crypto.randomUUID()}${meta.ext}`;
    const targetPath = safeJoinWithin(uploadsDir, storedName);
    fs.writeFileSync(targetPath, buffer);
    return {
      ...meta,
      storedName,
      url: `/api/files/uploads/${storedName}`,
    };
  }

  router.post("/admin/upload-image", studioSec.requirePerm("products.manage", "content.manage"), multipartRaw, async (req, res, next) => {
    try {
      const { files } = parseMultipartForm(req.body, req.get("content-type"), { maxFiles: 1 });
      if (!files.length) {
        return res.status(400).json({ detail: "An image file is required." });
      }
      const saved = saveUploadedImageBuffer(files[0]);
      const nowIso = new Date().toISOString();
      await db.collection("media").insertOne({
        id: crypto.randomUUID(),
        filename: saved.storedName,
        original_filename: saved.originalName,
        mime: saved.mime,
        size: saved.size,
        sha256: saved.sha256,
        url: saved.url,
        uploaded_by: req.staff.email,
        created_at: nowIso,
      });
      await studioSec.audit("image.uploaded", {
        actor: req.staff,
        req,
        targetType: "media",
        targetId: saved.storedName,
        after: { url: saved.url, mime: saved.mime, size: saved.size },
      });
      return res.json({ url: saved.url, filename: saved.storedName, mime: saved.mime, size: saved.size });
    } catch (err) {
      if (err instanceof UploadError) {
        return res.status(err.statusCode).json({ detail: err.detail });
      }
      return next(err);
    }
  });

  // ---------------- STUDIO PRODUCT IMAGES PIPELINE ----------------
  async function getWatermarkConfig() {
    const doc = (await db.collection("app_config").findOne({ key: "watermark" }, { projection: { _id: 0 } })) || {};
    return {
      position: WM_POSITIONS.has(doc.value?.position) ? doc.value.position : WM_DEFAULT.position,
      scale: Number(doc.value?.scale || WM_DEFAULT.scale),
      opacity: Number(doc.value?.opacity || WM_DEFAULT.opacity),
      version: Number(doc.value?.version || WM_DEFAULT.version),
    };
  }

  function publicImageRecord(rec, nameMap = null) {
    if (!rec) return null;
    const out = { ...rec };
    out.has_enhanced = Boolean(out.enhancement && out.enhancement.path);
    delete out.original_path;
    if (out.enhancement && typeof out.enhancement === "object") {
      const enh = { ...out.enhancement };
      delete enh.path;
      out.enhancement = enh;
    }
    if (nameMap && Array.isArray(out.product_slugs)) {
      out.product_names = out.product_slugs.map((s) => nameMap.get(s) || s);
    }
    return out;
  }

  function readSourceBufferFromRecord(rec) {
    if (rec.original_path) {
      const parts = String(rec.original_path).split("/").filter(Boolean);
      const abs = safeJoinWithin(storageRoot, ...parts);
      if (fs.existsSync(abs)) return fs.readFileSync(abs);
    }
    if (rec.source_url && String(rec.source_url).startsWith("/api/media/")) {
      const file = path.basename(String(rec.source_url).split("?")[0]);
      const p1 = path.join(__dirname, "..", "..", "backend", "assets", "media", file);
      if (fs.existsSync(p1)) return fs.readFileSync(p1);
    }
    throw new Error("Original image file is not available in storage.");
  }

  async function processImageRecord(recId, { kind = "full", by = "system", wmOverride = null } = {}) {
    const rec = await db.collection("product_images").findOne({ id: recId }, { projection: { _id: 0 } });
    if (!rec) return null;

    const nowIso = new Date().toISOString();
    try {
      const origBuf = readSourceBufferFromRecord(rec);
      if (!rec.original_path) {
        const origRel = ["aaharnest", "private", "originals", `${rec.id}.webp`];
        const origAbs = safeJoinWithin(storageRoot, ...origRel);
        fs.mkdirSync(path.dirname(origAbs), { recursive: true });
        fs.writeFileSync(origAbs, origBuf);
        await db.collection("product_images").updateOne({ id: rec.id }, { $set: { original_path: origRel.join("/") } });
      }

      const wmCfg = wmOverride ? { ...(await getWatermarkConfig()), ...wmOverride } : await getWatermarkConfig();
      const q = await inspectImage(origBuf);
      const nextVer = Math.max(0, ...(rec.versions || []).map((v) => Number(v.n || 0))) + 1;

      let enhBuf = origBuf;
      let enhMode = "original";
      let enhVer = "none";
      let enhPath = rec.enhancement?.path || null;

      if (kind === "original") {
        enhBuf = origBuf;
        enhMode = "original";
        enhVer = "none";
        enhPath = null;
      } else if (kind === "render" && enhPath) {
        const absEnh = safeJoinWithin(storageRoot, ...enhPath.split("/").filter(Boolean));
        if (fs.existsSync(absEnh)) {
          enhBuf = fs.readFileSync(absEnh);
          enhMode = rec.enhancement?.mode || "classic";
          enhVer = rec.enhancement?.version || "sharp-v1";
        } else {
          enhBuf = await applyClassicEnhancement(origBuf);
          const enhRel = ["aaharnest", "private", "enhanced", `${rec.id}.jpg`];
          const newAbsEnh = safeJoinWithin(storageRoot, ...enhRel);
          fs.mkdirSync(path.dirname(newAbsEnh), { recursive: true });
          fs.writeFileSync(newAbsEnh, enhBuf);
          enhMode = "classic";
          enhVer = "sharp-v1";
          enhPath = enhRel.join("/");
        }
      } else {
        enhBuf = await applyClassicEnhancement(origBuf);
        const enhRel = ["aaharnest", "private", "enhanced", `${rec.id}.jpg`];
        const newAbsEnh = safeJoinWithin(storageRoot, ...enhRel);
        fs.mkdirSync(path.dirname(newAbsEnh), { recursive: true });
        fs.writeFileSync(newAbsEnh, enhBuf);
        enhMode = "classic";
        enhVer = "sharp-v1";
        enhPath = enhRel.join("/");
      }

      const { derivatives, watermarkInfo } = await renderDerivatives({
        sourceBuf: enhBuf,
        storageRoot,
        recId: rec.id,
        version: nextVer,
        watermarkCfg: wmCfg,
      });

      const versionEntry = {
        n: nextVer,
        created_at: nowIso,
        kind,
        enhancement_mode: enhMode,
        enhancement_version: enhVer,
        watermark_version: wmCfg.version || 1,
        watermark: wmCfg,
        derivatives,
        quality: q,
        watermark_info: watermarkInfo,
        status: "ready",
      };

      const actionDesc =
        kind === "original"
          ? `restored original into v${nextVer}`
          : kind === "render"
            ? `re-rendered watermark v${nextVer}`
            : `processed ${enhMode} into v${nextVer}`;

      await db.collection("product_images").updateOne(
        { id: rec.id },
        {
          $set: {
            status: "review",
            current_version: nextVer,
            enhancement: enhPath ? { mode: enhMode, version: enhVer, path: enhPath } : { mode: "original", version: "none" },
            flags: q.flags || [],
            error: null,
            job: null,
            updated_at: nowIso,
          },
          $push: {
            versions: versionEntry,
            history: { at: nowIso, by, action: actionDesc },
          },
        }
      );
      return await db.collection("product_images").findOne({ id: rec.id }, { projection: { _id: 0 } });
    } catch (err) {
      await db.collection("product_images").updateOne(
        { id: rec.id },
        {
          $set: { status: "failed", error: err.message || "Image processing failed.", job: null, updated_at: nowIso },
          $push: { history: { at: nowIso, by, action: `failed: ${err.message}` } },
        }
      );
      return null;
    }
  }

  let batchWorkerRunning = false;
  function kickBatchImageWorker(ids, { kind, by }) {
    if (batchWorkerRunning) return;
    batchWorkerRunning = true;
    setImmediate(async () => {
      try {
        for (const id of ids) {
          await processImageRecord(id, { kind, by });
        }
      } finally {
        batchWorkerRunning = false;
      }
    });
  }

  router.get("/studio/images", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const statuses = String(req.query.status || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const q = {};
      if (statuses.length) q.status = { $in: statuses };
      if (req.query.product) q.product_slugs = String(req.query.product).trim();

      const page = Math.max(1, Number(req.query.page || 1));
      const pageSize = 24;
      const total = await db.collection("product_images").countDocuments(q);
      const rows = await db
        .collection("product_images")
        .find(q, { projection: { _id: 0 } })
        .sort({ updated_at: -1, created_at: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .toArray();

      const allSlugs = Array.from(new Set(rows.flatMap((r) => r.product_slugs || [])));
      const nameRows = allSlugs.length
        ? await db.collection("products").find({ slug: { $in: allSlugs } }, { projection: { _id: 0, slug: 1, name: 1 } }).toArray()
        : [];
      const nameMap = new Map(nameRows.map((p) => [p.slug, p.name]));

      const stats = {};
      for (const st of ["queued", "processing", "review", "failed", "published", "rejected", "superseded"]) {
        stats[st] = await db.collection("product_images").countDocuments({ status: st });
      }
      res.json({
        items: rows.map((r) => publicImageRecord(r, nameMap)),
        total,
        page,
        page_size: pageSize,
        stats,
        pipeline_enabled: true,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/images/settings/watermark", studioSec.requirePerm("products.manage"), async (_req, res, next) => {
    try {
      res.json({ ...(await getWatermarkConfig()), pipeline_enabled: true });
    } catch (err) {
      next(err);
    }
  });

  router.put("/studio/images/settings/watermark", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const b = req.body || {};
      const position = String(b.position || "bottom-right").trim();
      const scale = Number(b.scale ?? 1.0);
      const opacity = Number(b.opacity ?? 0.72);
      if (!WM_POSITIONS.has(position)) {
        return res.status(400).json({ detail: "Unknown watermark position." });
      }
      if (!Number.isFinite(scale) || scale < 0.6 || scale > 1.6) {
        return res.status(400).json({ detail: "Scale must be between 0.6 and 1.6." });
      }
      if (!Number.isFinite(opacity) || opacity < 0.65 || opacity > 0.8) {
        return res.status(400).json({ detail: "Opacity must be between 0.65 and 0.80." });
      }
      const before = await getWatermarkConfig();
      const value = { position, scale, opacity, version: Number(before.version || 1) + 1 };
      await db.collection("app_config").updateOne({ key: "watermark" }, { $set: { key: "watermark", value } }, { upsert: true });
      await studioSec.audit("images.watermark_config_updated", {
        actor: req.staff,
        req,
        targetType: "settings",
        targetId: "watermark",
        before,
        after: value,
      });
      return res.json({ ...value, pipeline_enabled: true });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/images/regenerate-watermarks", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const candidates = await db
        .collection("product_images")
        .find({ published_version: { $ne: null }, status: { $nin: ["queued", "processing"] } }, { projection: { _id: 0, id: 1 } })
        .toArray();
      const nowIso = new Date().toISOString();
      const ids = candidates.map((c) => c.id);
      if (ids.length) {
        await db.collection("product_images").updateMany(
          { id: { $in: ids } },
          {
            $set: { status: "queued", queued_at: nowIso, was_published: true, job: { kind: "render" }, updated_at: nowIso },
            $push: { history: { at: nowIso, by: req.staff.email, action: "queued watermark regeneration" } },
          }
        );
        if (ids.length <= 5) {
          for (const id of ids) await processImageRecord(id, { kind: "render", by: req.staff.email });
        } else {
          kickBatchImageWorker(ids, { kind: "render", by: req.staff.email });
        }
      }
      await studioSec.audit("images.watermarks_regenerated", { actor: req.staff, req, targetType: "images", meta: { count: ids.length } });
      return res.json({ queued: ids.length });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/images/backfill", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const knownRows = await db.collection("product_images").find({ source_url: { $ne: null } }, { projection: { _id: 0, source_url: 1 } }).toArray();
      const known = new Set(knownRows.map((r) => r.source_url));
      const prods = await db.collection("products").find({}, { projection: { _id: 0, slug: 1, name: 1, image: 1, images: 1, legacy_images: 1 } }).toArray();
      const groups = new Map();
      for (const p of prods) {
        const imgs = p.legacy_images?.images || p.images || (p.image ? [p.image] : []);
        for (let i = 0; i < imgs.length; i++) {
          const url = imgs[i];
          if (url && !known.has(url) && !String(url).startsWith("/api/files/aaharnest/img/")) {
            if (!groups.has(url)) groups.set(url, { slot: i, slugs: [], names: [] });
            groups.get(url).slugs.push(p.slug);
            groups.get(url).names.push(p.name);
          }
        }
      }
      const nowIso = new Date().toISOString();
      const ids = [];
      for (const [url, g] of groups.entries()) {
        const rid = crypto.randomBytes(16).toString("hex");
        ids.push(rid);
        await db.collection("product_images").insertOne({
          id: rid,
          product_slugs: g.slugs,
          product_names: g.names,
          slot: g.slot,
          source: "catalogue",
          source_url: url,
          original_path: null,
          uploaded_by: req.staff.email,
          created_at: nowIso,
          updated_at: nowIso,
          status: "queued",
          queued_at: nowIso,
          job: { kind: "full" },
          versions: [],
          published_version: null,
          history: [{ at: nowIso, by: req.staff.email, action: "queued from existing catalogue" }],
        });
      }
      if (ids.length && ids.length <= 5) {
        for (const id of ids) await processImageRecord(id, { kind: "full", by: req.staff.email });
      } else if (ids.length) {
        kickBatchImageWorker(ids, { kind: "full", by: req.staff.email });
      }
      await studioSec.audit("images.backfill_queued", { actor: req.staff, req, targetType: "images", meta: { count: ids.length } });
      return res.json({ queued: ids.length });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/images/upload", studioSec.requirePerm("products.manage"), multipartRaw, async (req, res, next) => {
    try {
      const { fields, files } = parseMultipartForm(req.body, req.get("content-type"), { maxFiles: 20 });
      if (!files.length) {
        return res.status(400).json({ detail: "At least one image file is required." });
      }
      const slug = String(fields.product_slug || "").trim();
      const allowDuplicate = String(fields.allow_duplicate || "").toLowerCase() === "true";
      const asPrimary = String(fields.as_primary || "").toLowerCase() === "true";
      const prod = slug
        ? await db.collection("products").findOne({ slug }, { projection: { _id: 0, slug: 1, name: 1, image: 1, images: 1, legacy_images: 1 } })
        : null;
      if (!prod) {
        return res.status(404).json({ detail: "Product not found." });
      }

      const existingSlotted = await db.collection("product_images").find({ product_slugs: slug }, { projection: { _id: 0, slot: 1 } }).toArray();
      const legacyLen = (prod.legacy_images?.images || prod.images || []).length;
      let nextSlot = Math.max(-1, ...existingSlotted.map((x) => Number(x.slot || 0)), legacyLen - 1) + 1;

      const activeImgs = await db
        .collection("product_images")
        .find({ status: { $ne: "rejected" }, dhash: { $exists: true } }, { projection: { _id: 0, id: 1, sha256: 1, dhash: 1, product_slugs: 1, product_names: 1 } })
        .toArray();

      const results = [];
      const nowIso = new Date().toISOString();

      for (const f of files) {
        let meta;
        try {
          meta = validateImageUpload({ buffer: f.buffer, contentType: f.contentType, originalName: f.originalName });
        } catch (err) {
          results.push({ file: f.originalName || "image", status: "invalid", detail: err.detail || "Invalid image file." });
          continue;
        }

        let q;
        try {
          q = await inspectImage(f.buffer);
        } catch {
          results.push({ file: meta.originalName, status: "invalid", detail: `'${meta.originalName}' is not a readable image.` });
          continue;
        }
        if (Math.min(q.width, q.height) < MIN_SIDE) {
          results.push({ file: meta.originalName, status: "invalid", detail: `'${meta.originalName}' is too small (${q.width}×${q.height}px). Minimum ${MIN_SIDE}px.` });
          continue;
        }

        const dh = await computeDhash(f.buffer);
        if (!allowDuplicate) {
          const dups = [];
          for (const ex of activeImgs) {
            if (ex.sha256 === meta.sha256) {
              dups.push({ id: ex.id, products: ex.product_names || ex.product_slugs || [], match: "identical file" });
            } else if (ex.dhash && hammingHex64(ex.dhash, dh) <= 5) {
              dups.push({ id: ex.id, products: ex.product_names || ex.product_slugs || [], match: "visually similar" });
            }
          }
          if (dups.length > 0) {
            results.push({ file: meta.originalName, status: "duplicate", duplicates: dups.slice(0, 5) });
            continue;
          }
        }

        const recId = crypto.randomBytes(16).toString("hex");
        const origRel = ["aaharnest", "private", "originals", `${recId}${meta.ext}`];
        const origAbs = safeJoinWithin(storageRoot, ...origRel);
        fs.mkdirSync(path.dirname(origAbs), { recursive: true });
        fs.writeFileSync(origAbs, f.buffer);

        const slot = asPrimary && results.length === 0 ? 0 : nextSlot++;
        const doc = {
          id: recId,
          product_slugs: [prod.slug],
          product_names: [prod.name],
          slot,
          source: "upload",
          source_url: null,
          original_filename: meta.originalName,
          original_path: origRel.join("/"),
          sha256: meta.sha256,
          dhash: dh,
          original_meta: { width: q.width, height: q.height, bytes: meta.size, format: meta.ext.slice(1) },
          uploaded_by: req.staff.email,
          created_at: nowIso,
          updated_at: nowIso,
          status: "queued",
          queued_at: nowIso,
          job: { kind: "full" },
          versions: [],
          published_version: null,
          history: [{ at: nowIso, by: req.staff.email, action: "uploaded" }],
        };
        await db.collection("product_images").insertOne(doc);
        activeImgs.push(doc);
        await processImageRecord(recId, { kind: "full", by: req.staff.email });

        await studioSec.audit("images.uploaded", {
          actor: req.staff,
          req,
          targetType: "product",
          targetId: prod.slug,
          meta: { image_id: recId, sha256: meta.sha256, slot },
        });
        results.push({ file: meta.originalName, status: "queued", id: recId });
      }

      return res.json({ results });
    } catch (err) {
      if (err instanceof UploadError) {
        return res.status(err.statusCode).json({ detail: err.detail });
      }
      return next(err);
    }
  });

  router.get("/studio/images/:id", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const img = await db.collection("product_images").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!img) return res.status(404).json({ detail: "Image record not found." });
      const nameRows = img.product_slugs?.length
        ? await db.collection("products").find({ slug: { $in: img.product_slugs } }, { projection: { _id: 0, slug: 1, name: 1 } }).toArray()
        : [];
      const nameMap = new Map(nameRows.map((p) => [p.slug, p.name]));
      return res.json({ ...publicImageRecord(img, nameMap), pipeline_enabled: true });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/studio/images/:id/file/:kind", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const rec = await db.collection("product_images").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!rec) return res.status(404).json({ detail: "Image not found." });
      const rel = req.params.kind === "original" ? rec.original_path : req.params.kind === "enhanced" ? rec.enhancement?.path : null;
      if (!rel) return res.status(404).json({ detail: "Not available yet." });
      const abs = safeJoinWithin(storageRoot, ...String(rel).split("/").filter(Boolean));
      if (!fs.existsSync(abs)) return res.status(404).json({ detail: "Not available yet." });
      res.set("Cache-Control", "private, no-store");
      return res.sendFile(abs);
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/images/:id/approve", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const rec = await db.collection("product_images").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!rec) return res.status(404).json({ detail: "Image not found." });
      const n = Number(req.body?.version || rec.current_version);
      const versions = (rec.versions || []).map((v) => ({ ...v }));
      const target = versions.find((v) => Number(v.n) === n);
      if (!target || ["queued", "processing"].includes(rec.status)) {
        return res.status(409).json({ detail: "This image has no finished version to approve." });
      }
      for (const v of versions) {
        if (v.status === "approved" && Number(v.n) !== n) v.status = "superseded";
      }
      target.status = "approved";
      const nowIso = new Date().toISOString();

      await db.collection("product_images").updateOne(
        { id: rec.id },
        {
          $set: {
            versions,
            published_version: n,
            status: "published",
            approved_by: req.staff.email,
            approved_at: nowIso,
            published_at: nowIso,
            updated_at: nowIso,
          },
          $push: { history: { at: nowIso, by: req.staff.email, action: `approved & published v${n}` } },
        }
      );

      await db.collection("product_images").updateMany(
        {
          product_slugs: { $in: rec.product_slugs || [] },
          slot: Number(rec.slot || 0),
          id: { $ne: rec.id },
          published_version: { $ne: null },
        },
        { $set: { published_version: null, status: "superseded", updated_at: nowIso } }
      );

      for (const slug of rec.product_slugs || []) {
        await rebuildGallery(db, slug);
      }

      await studioSec.audit("images.published", {
        actor: req.staff,
        req,
        targetType: "product",
        targetId: (rec.product_slugs || []).join(","),
        meta: { image_id: rec.id, version: n, enhancement: target.enhancement_version, watermark: target.watermark_version },
      });
      return res.json({ ok: true, published_version: n });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/images/:id/reject", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const rec = await db.collection("product_images").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!rec) return res.status(404).json({ detail: "Image not found." });
      const wasPublished = rec.published_version !== null && rec.published_version !== undefined;
      const reason = String(req.body?.reason || "").trim().slice(0, 300);
      const nowIso = new Date().toISOString();
      await db.collection("product_images").updateOne(
        { id: rec.id },
        {
          $set: { status: "rejected", published_version: null, reject_reason: reason, updated_at: nowIso },
          $push: { history: { at: nowIso, by: req.staff.email, action: reason ? `rejected: ${reason}` : "rejected" } },
        }
      );
      if (wasPublished) {
        for (const slug of rec.product_slugs || []) {
          await rebuildGallery(db, slug);
        }
      }
      await studioSec.audit("images.rejected", { actor: req.staff, req, targetType: "image", targetId: rec.id, meta: { reason } });
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  });

  async function requeueImageAction(recId, kind, req, wmOverride = null) {
    const rec = await db.collection("product_images").findOne({ id: recId }, { projection: { _id: 0 } });
    if (!rec) return { errorStatus: 404, detail: "Image not found." };
    if (["queued", "processing"].includes(rec.status)) {
      return { errorStatus: 409, detail: "This image is already being processed." };
    }
    if (!rec.original_path && kind !== "full" && !rec.source_url) {
      return { errorStatus: 409, detail: "The original hasn't been stored yet." };
    }
    const nowIso = new Date().toISOString();
    await db.collection("product_images").updateOne(
      { id: rec.id },
      { $set: { status: "queued", queued_at: nowIso, job: { kind }, ...(wmOverride ? { wm_override: wmOverride } : {}), updated_at: nowIso } }
    );
    await processImageRecord(rec.id, { kind, by: req.staff.email, wmOverride });
    await studioSec.audit(`images.${kind}_requested`, { actor: req.staff, req, targetType: "image", targetId: rec.id, meta: wmOverride || null });
    return { ok: true, queued: kind };
  }

  router.post("/studio/images/:id/regenerate", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const out = await requeueImageAction(req.params.id, "regenerate", req);
      return out.errorStatus ? res.status(out.errorStatus).json({ detail: out.detail }) : res.json(out);
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/images/:id/restore-original", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const out = await requeueImageAction(req.params.id, "original", req);
      return out.errorStatus ? res.status(out.errorStatus).json({ detail: out.detail }) : res.json(out);
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/images/:id/watermark", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const position = String(req.body?.position || "bottom-right").trim();
      const scale = Number(req.body?.scale ?? 1.0);
      if (!WM_POSITIONS.has(position)) {
        return res.status(400).json({ detail: "Unknown watermark position." });
      }
      if (!Number.isFinite(scale) || scale < 0.6 || scale > 1.6) {
        return res.status(400).json({ detail: "Scale must be between 0.6 and 1.6." });
      }
      const out = await requeueImageAction(req.params.id, "render", req, { position, scale });
      return out.errorStatus ? res.status(out.errorStatus).json({ detail: out.detail }) : res.json(out);
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/images/:id/retry", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const out = await requeueImageAction(req.params.id, "full", req);
      return out.errorStatus ? res.status(out.errorStatus).json({ detail: out.detail }) : res.json(out);
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/images/:id/replace", studioSec.requirePerm("products.manage"), multipartRaw, async (req, res, next) => {
    try {
      const existing = await db.collection("product_images").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!existing) return res.status(404).json({ detail: "Image not found." });
      const { files } = parseMultipartForm(req.body, req.get("content-type"), { maxFiles: 1 });
      if (!files.length) return res.status(400).json({ detail: "Replacement image file is required." });

      const f = files[0];
      const meta = validateImageUpload({ buffer: f.buffer, contentType: f.contentType, originalName: f.originalName });
      const q = await inspectImage(f.buffer);
      if (Math.min(q.width, q.height) < MIN_SIDE) {
        return res.status(400).json({ detail: `'${meta.originalName}' is too small (${q.width}×${q.height}px). Minimum ${MIN_SIDE}px.` });
      }

      const newId = crypto.randomBytes(16).toString("hex");
      const origRel = ["aaharnest", "private", "originals", `${newId}${meta.ext}`];
      const origAbs = safeJoinWithin(storageRoot, ...origRel);
      fs.mkdirSync(path.dirname(origAbs), { recursive: true });
      fs.writeFileSync(origAbs, f.buffer);

      const nowIso = new Date().toISOString();
      const doc = {
        id: newId,
        product_slugs: existing.product_slugs || [],
        product_names: existing.product_names || [],
        slot: Number(existing.slot || 0),
        source: "upload",
        source_url: null,
        original_filename: meta.originalName,
        original_path: origRel.join("/"),
        sha256: meta.sha256,
        dhash: await computeDhash(f.buffer),
        original_meta: { width: q.width, height: q.height, bytes: meta.size, format: meta.ext.slice(1) },
        uploaded_by: req.staff.email,
        created_at: nowIso,
        updated_at: nowIso,
        replaces: existing.id,
        status: "queued",
        queued_at: nowIso,
        job: { kind: "full" },
        versions: [],
        published_version: null,
        history: [{ at: nowIso, by: req.staff.email, action: `uploaded replacement for ${existing.id}` }],
      };
      await db.collection("product_images").insertOne(doc);
      await processImageRecord(newId, { kind: "full", by: req.staff.email });

      await studioSec.audit("images.replacement_uploaded", {
        actor: req.staff,
        req,
        targetType: "image",
        targetId: existing.id,
        meta: { new_image_id: newId },
      });
      return res.json({ id: newId });
    } catch (err) {
      if (err instanceof UploadError) {
        return res.status(err.statusCode).json({ detail: err.detail });
      }
      return next(err);
    }
  });

  // ---------------- SAFE LOCAL FILE ACCESS ----------------
  router.get("/files/{*relPath}", async (req, res) => {
    const rawRel = Array.isArray(req.params.relPath) ? req.params.relPath.join("/") : String(req.params.relPath || "");
    const cleanRel = rawRel.replace(/\\/g, "/").replace(/^\/+/, "");
    const parts = cleanRel.split("/");
    if (
      !cleanRel ||
      cleanRel.includes("\0") ||
      parts.includes("private") ||
      parts.some((seg) => !seg || seg === "." || seg === "..")
    ) {
      return res.status(404).json({ detail: "File not found." });
    }
    const target = path.resolve(storageRoot, ...parts);
    if (!target.startsWith(storageRoot + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      return res.status(404).json({ detail: "File not found." });
    }
    const realRoot = fs.realpathSync(storageRoot);
    const realTarget = fs.realpathSync(target);
    if (!realTarget.startsWith(realRoot + path.sep)) {
      return res.status(404).json({ detail: "File not found." });
    }
    return res.sendFile(realTarget);
  });

  return router;
}

module.exports = {
  createStudioCatalogRouter,
};
