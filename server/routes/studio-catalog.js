const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");
const { presentProduct, lowStock, discountPct } = require("../catalog-logic");
const {
  UploadError,
  safeJoinWithin,
  validateImageUpload,
  parseMultipartForm,
} = require("../security/upload");

function escapeRegex(s) {
  return String(s || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
        image: String(b.image || "").trim(),
        images: Array.isArray(b.images) ? b.images : [],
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
        "odia_name", "status", "is_combo", "combo_items", "combo_discount_pct",
      ];
      const upd = { admin_managed: true, updated_at: new Date().toISOString() };
      for (const k of allowed) {
        if (b[k] !== undefined) upd[k] = b[k];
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
      const dealPrice = b.deal_discount !== undefined ? Math.round(((p.mrp || 0) * (100 - Number(b.deal_discount))) / 100) : Number(b.deal_price);
      if (!dealPrice || dealPrice > Number(p.price || 0)) {
        return res.status(400).json({ detail: "A deal price must be lower than the regular selling price." });
      }
      const dealDiscount = discountPct(p.mrp || dealPrice, dealPrice);
      await db.collection("products").updateOne(
        { slug: p.slug },
        {
          $set: {
            is_todays_deal: true,
            deal_visible: true,
            deal_price: dealPrice,
            deal_discount: dealDiscount,
            deal_badge: String(b.deal_badge || "Today's Deal").trim(),
            deal_stock: b.deal_stock !== undefined && b.deal_stock !== null ? Number(b.deal_stock) : null,
            updated_at: new Date().toISOString(),
          },
        }
      );
      return res.json({ deal: presentProduct(await db.collection("products").findOne({ slug: p.slug }, { projection: { _id: 0 } }), new Date(), { admin: true }) });
    } catch (err) {
      return next(err);
    }
  });

  router.put("/admin/deals/:slug", studioSec.requirePerm("deals.manage"), async (req, res, next) => {
    try {
      const p = await db.collection("products").findOne({ slug: req.params.slug, is_todays_deal: true });
      if (!p) return res.status(404).json({ detail: "Deal not found" });
      const b = req.body || {};
      const upd = { updated_at: new Date().toISOString() };
      for (const k of ["deal_visible", "deal_badge", "deal_stock", "deal_start_at", "deal_end_at", "deal_price"]) {
        if (b[k] !== undefined) upd[k] = b[k];
      }
      await db.collection("products").updateOne({ slug: p.slug }, { $set: upd });
      return res.json({ deal: presentProduct(await db.collection("products").findOne({ slug: p.slug }, { projection: { _id: 0 } }), new Date(), { admin: true }) });
    } catch (err) {
      return next(err);
    }
  });

  router.delete("/admin/deals/:slug", studioSec.requirePerm("deals.manage"), async (req, res, next) => {
    try {
      await db.collection("products").updateOne({ slug: req.params.slug }, { $set: { is_todays_deal: false, deal_visible: false, updated_at: new Date().toISOString() } });
      res.json({ status: "ok" });
    } catch (err) {
      next(err);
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

  router.post("/admin/upload-image", studioSec.requirePerm("products.manage"), multipartRaw, async (req, res, next) => {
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

  router.get("/studio/images", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const statuses = String(req.query.status || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const q = statuses.length ? { status: { $in: statuses } } : {};
      const items = await db.collection("product_images").find(q, { projection: { _id: 0 } }).sort({ created_at: -1 }).limit(120).toArray();
      const stats = {};
      for (const st of ["queued", "processing", "review", "failed", "published", "rejected", "superseded"]) {
        stats[st] = await db.collection("product_images").countDocuments({ status: st });
      }
      res.json({ items, stats, pipeline_enabled: false });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/images/settings/watermark", studioSec.requirePerm("products.manage"), async (_req, res, next) => {
    try {
      const doc = (await db.collection("app_config").findOne({ key: "watermark" }, { projection: { _id: 0 } })) || {};
      res.json({
        position: doc.value?.position || "bottom-right",
        scale: Number(doc.value?.scale || 1),
        opacity: Number(doc.value?.opacity || 0.72),
        version: Number(doc.value?.version || 1),
        pipeline_enabled: false,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/images/:id", studioSec.requirePerm("products.manage"), async (req, res, next) => {
    try {
      const img = await db.collection("product_images").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!img) return res.status(404).json({ detail: "Image record not found." });
      return res.json({ ...img, pipeline_enabled: false });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/images/upload", studioSec.requirePerm("products.manage"), multipartRaw, async (req, res, next) => {
    try {
      const { fields, files } = parseMultipartForm(req.body, req.get("content-type"), { maxFiles: 8 });
      if (!files.length) {
        return res.status(400).json({ detail: "At least one image file is required." });
      }
      const slug = String(fields.product_slug || "").trim();
      const allowDuplicate = String(fields.allow_duplicate || "").toLowerCase() === "true";
      const asPrimary = String(fields.as_primary || "").toLowerCase() === "true";
      const prod = slug
        ? await db.collection("products").findOne({ slug }, { projection: { _id: 0, slug: 1, name: 1, image: 1, images: 1 } })
        : null;
      if (slug && !prod) {
        return res.status(404).json({ detail: "Product not found." });
      }

      const results = [];
      const addedUrls = [];
      const nowIso = new Date().toISOString();

      for (const f of files) {
        let meta;
        try {
          meta = validateImageUpload({ buffer: f.buffer, contentType: f.contentType, originalName: f.originalName });
        } catch (err) {
          results.push({ file: f.originalName || "image", status: "invalid", detail: err.detail || "Invalid image file." });
          continue;
        }

        if (!allowDuplicate) {
          const existing = await db.collection("product_images").find({ sha256: meta.sha256 }, { projection: { _id: 0, product_names: 1, product_slugs: 1 } }).toArray();
          if (existing.length > 0) {
            const pNames = Array.from(new Set(existing.flatMap((x) => x.product_names || x.product_slugs || [])));
            results.push({
              file: meta.originalName,
              status: "duplicate",
              duplicates: [{ match: "exact sha256", products: pNames.length ? pNames : ["existing upload"] }],
            });
            continue;
          }
        }

        const saved = saveUploadedImageBuffer(f);
        const recId = crypto.randomUUID();
        const derivs = {
          "160_webp": saved.url,
          "400_webp": saved.url,
          "800_webp": saved.url,
          "1200_webp": saved.url,
          l1200_webp: saved.url,
        };
        await db.collection("product_images").insertOne({
          id: recId,
          sha256: saved.sha256,
          filename: saved.storedName,
          original_filename: saved.originalName,
          mime: saved.mime,
          size: saved.size,
          url: saved.url,
          status: "published",
          published_version: 1,
          current_version: 1,
          product_slugs: prod ? [prod.slug] : [],
          product_names: prod ? [prod.name] : [],
          versions: [
            {
              n: 1,
              kind: "direct_upload",
              enhancement_mode: "original",
              enhancement_version: 1,
              watermark_version: 0,
              status: "published",
              derivatives: derivs,
              created_at: nowIso,
            },
          ],
          history: [{ action: "uploaded", at: nowIso, by: req.staff.email }],
          created_at: nowIso,
          updated_at: nowIso,
        });
        addedUrls.push(saved.url);
        results.push({ file: saved.originalName, id: recId, url: saved.url, status: "queued" });
      }

      if (prod && addedUrls.length > 0) {
        const nextImages = Array.from(
          new Set(asPrimary ? [...addedUrls, ...(prod.images || [])] : [...(prod.images || []), ...addedUrls])
        );
        await db.collection("products").updateOne(
          { slug: prod.slug },
          {
            $set: {
              image: asPrimary || !prod.image ? addedUrls[0] : prod.image,
              images: nextImages,
              admin_managed: true,
              updated_at: nowIso,
            },
          }
        );
      }

      if (addedUrls.length > 0) {
        await studioSec.audit("images.uploaded", {
          actor: req.staff,
          req,
          targetType: "product",
          targetId: slug || "library",
          after: { count: addedUrls.length, urls: addedUrls },
        });
      }

      return res.json({ results });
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
      cleanRel.startsWith("private/") ||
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
