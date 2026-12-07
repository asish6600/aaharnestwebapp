const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");
const { parseCampaignTime, isCampaignLive } = require("../repositories/catalog-repo");
const {
  MAX_DOC_FILE_BYTES,
  UploadError,
  safeJoinWithin,
  validateImageUpload,
  validateComplianceDocUpload,
  parseMultipartForm,
} = require("../security/upload");
const { validateSafeUrl } = require("../validators/studio-schemas");

const FESTIVAL_KEYS = new Set([
  "durga-puja",
  "diwali",
  "christmas",
  "new-year",
  "rath-yatra",
  "holi",
  "makar-sankranti",
]);
const ANIM_PRESETS = new Set(["auto", "none", ...FESTIVAL_KEYS]);
const ANIM_INTENSITY = new Set(["subtle", "standard", "lively"]);
const CAMPAIGN_STATUSES = new Set(["active", "inactive", "paused", "archived"]);
const PIECE_COLLS = { recipes: "recipes", articles: "articles" };
const PIECE_STATUSES = new Set(["PUBLISHED", "DRAFT"]);
const LEGAL_SLUGS = ["privacy", "terms", "shipping", "returns", "cancellation", "disclaimer"];
const LEGAL_SLUG_SET = new Set(LEGAL_SLUGS);
const DOC_TYPES = [
  "ORGANIC_CERTIFICATE",
  "FSSAI_LICENSE",
  "SUPPLIER_AGREEMENT",
  "LAB_REPORT",
  "INVOICE",
  "OTHER",
];
const DOC_TYPE_SET = new Set(DOC_TYPES);
const TRUST_KEYS = {
  fssai: { label: "FSSAI", title: "FSSAI Licensed", subtitle: "Food Safety and Standards Authority of India" },
  iso22000: { label: "ISO 22000", title: "ISO 22000", subtitle: "Food Safety Management System" },
  iso9001: { label: "ISO 9001", title: "ISO 9001", subtitle: "Quality Management System (QMS)" },
};
const DEMO_TRUST_NUMBERS = new Set(["10026XXXXXXXXX", "IN-22000-1234", "IN-9001-1234"]);
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

function escapeRegex(s) {
  return String(s || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function bodyToSections(body) {
  const out = [];
  let para = [];
  const flush = () => {
    if (para.length) {
      out.push({ type: "p", text: para.join(" ").trim() });
      para = [];
    }
  };
  for (const line of String(body || "").split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith("## ")) {
      flush();
      out.push({ type: "h", text: t.slice(3).trim() });
    } else if (t.startsWith("- ")) {
      flush();
      if (out.length && out[out.length - 1].type === "ul") {
        out[out.length - 1].items.push(t.slice(2).trim());
      } else {
        out.push({ type: "ul", items: [t.slice(2).trim()] });
      }
    } else if (!t) {
      flush();
    } else {
      para.push(t);
    }
  }
  flush();
  return out;
}

function sectionsToBody(sections) {
  const parts = [];
  for (const b of sections || []) {
    if (!b) continue;
    if (b.type === "h") parts.push(`## ${b.text || ""}`);
    else if (b.type === "ul") parts.push((b.items || []).map((i) => `- ${i}`).join("\n"));
    else if (b.text) parts.push(b.text);
  }
  return parts.join("\n\n");
}

function formatEditorialDate(d = new Date()) {
  return d.toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" });
}

function slugify(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function createStudioCmsRouter({ client, db, config, studioSec, supportsTransactions }) {
  const router = express.Router();
  const storageRoot = path.resolve(config.storageLocalRoot || path.join(__dirname, "..", "storage"));
  const docMultipartRaw = express.raw({ type: "multipart/form-data", limit: "11mb" });
  const logoMultipartRaw = express.raw({ type: "multipart/form-data", limit: "3mb" });

  async function withTx(fn) {
    if (!supportsTransactions?.() || !client) {
      return fn(undefined);
    }
    const session = client.startSession();
    try {
      let out;
      await session.withTransaction(async () => {
        out = await fn(session);
      });
      return out;
    } finally {
      await session.endSession();
    }
  }

  async function enrichCampaigns(rows, now = new Date()) {
    const slugs = rows.map((c) => c.campaign_slug).filter(Boolean);
    const bySlug = new Map();
    if (slugs.length) {
      const prods = await db
        .collection("products")
        .find({ campaign_slug: { $in: slugs } }, { projection: { _id: 0, slug: 1, campaign_slug: 1 } })
        .toArray();
      for (const p of prods) {
        if (!bySlug.has(p.campaign_slug)) bySlug.set(p.campaign_slug, []);
        bySlug.get(p.campaign_slug).push(p.slug);
      }
    }
    return rows.map((c) => ({
      ...c,
      product_slugs: (bySlug.get(c.campaign_slug) || []).sort(),
      is_live: isCampaignLive(c, now),
    }));
  }

  function cleanCampaignBody(body, { existing = null } = {}) {
    const b = body || {};
    const campaignName = String(b.campaign_name ?? existing?.campaign_name ?? "").trim();
    if (!campaignName || campaignName.length > 120) {
      const err = new Error("Give the campaign a name (1–120 characters).");
      err.statusCode = 400;
      throw err;
    }
    const festival = String(b.festival ?? existing?.festival ?? "").trim();
    if (festival && !FESTIVAL_KEYS.has(festival)) {
      const err = new Error("Unknown festival.");
      err.statusCode = 400;
      throw err;
    }
    const animationPreset = String(b.animation_preset ?? existing?.animation_preset ?? "auto").trim() || "auto";
    const animationIntensity = String(b.animation_intensity ?? existing?.animation_intensity ?? "standard").trim() || "standard";
    if (!ANIM_PRESETS.has(animationPreset) || !ANIM_INTENSITY.has(animationIntensity)) {
      const err = new Error("Unknown animation preset or intensity.");
      err.statusCode = 400;
      throw err;
    }
    const discountType = String(b.discount_type ?? existing?.discount_type ?? "percentage").trim() || "percentage";
    const discountValue = Number(b.discount_value ?? existing?.discount_value ?? 0);
    if (
      !["percentage", "flat"].includes(discountType) ||
      !Number.isFinite(discountValue) ||
      discountValue < 0 ||
      (discountType === "percentage" && discountValue > 90)
    ) {
      const err = new Error("Discount must be 0–90% or a non-negative flat amount.");
      err.statusCode = 400;
      throw err;
    }
    const status = String(b.status ?? existing?.status ?? "inactive").trim().toLowerCase();
    if (!CAMPAIGN_STATUSES.has(status)) {
      const err = new Error("Invalid campaign status.");
      err.statusCode = 400;
      throw err;
    }
    const priority = Math.min(100, Math.max(0, Math.round(Number(b.priority ?? existing?.priority ?? 0) || 0)));

    let startAt = existing ? existing.start_at ?? null : null;
    if ("start_at" in b) {
      if (!b.start_at) {
        startAt = null;
      } else {
        const dt = parseCampaignTime(b.start_at);
        if (!dt) {
          const err = new Error("Enter valid start and end dates.");
          err.statusCode = 400;
          throw err;
        }
        startAt = dt.toISOString();
      }
    }
    let endAt = existing ? existing.end_at ?? null : null;
    if ("end_at" in b) {
      if (!b.end_at) {
        endAt = null;
      } else {
        const dt = parseCampaignTime(b.end_at);
        if (!dt) {
          const err = new Error("Enter valid start and end dates.");
          err.statusCode = 400;
          throw err;
        }
        endAt = dt.toISOString();
      }
    }
    if (startAt && endAt && endAt <= startAt) {
      const err = new Error("The campaign must end after it starts.");
      err.statusCode = 400;
      throw err;
    }

    const productSlugs = Array.isArray(b.product_slugs)
      ? Array.from(new Set(b.product_slugs.map((s) => String(s || "").trim()).filter(Boolean))).slice(0, 500)
      : null;

    return {
      productSlugs,
      doc: {
        campaign_name: campaignName,
        description: String(b.description ?? existing?.description ?? "").slice(0, 500),
        discount_type: discountType,
        discount_value: Math.round(discountValue),
        max_discount_label: String(b.max_discount_label ?? existing?.max_discount_label ?? "").slice(0, 60),
        cta_text: String(b.cta_text ?? existing?.cta_text ?? "Shop the Offer").slice(0, 40) || "Shop now",
        banner_image: (() => {
          try {
            return validateSafeUrl(String(b.banner_image ?? existing?.banner_image ?? "").slice(0, 500), { allowRelative: true, allowEmpty: true });
          } catch (e) {
            const err = new Error(e.message);
            err.statusCode = 400;
            throw err;
          }
        })(),
        theme: String(b.theme ?? existing?.theme ?? "launch").slice(0, 40) || "launch",
        emoji: String(b.emoji ?? existing?.emoji ?? "🌾").slice(0, 16),
        greeting: String(b.greeting ?? existing?.greeting ?? "").slice(0, 120),
        status,
        start_at: startAt,
        end_at: endAt,
        festival,
        animation_preset: animationPreset,
        animation_intensity: animationIntensity,
        heading: String(b.heading ?? existing?.heading ?? "").slice(0, 60),
        subtitle: String(b.subtitle ?? existing?.subtitle ?? "").slice(0, 90),
        priority,
        target_category: String(b.target_category ?? existing?.target_category ?? "").trim().slice(0, 80),
      },
    };
  }

  async function syncCampaignProducts(slug, slugs, session) {
    if (!Array.isArray(slugs)) return;
    await db
      .collection("products")
      .updateMany(
        { campaign_slug: slug, slug: { $nin: slugs } },
        { $set: { campaign_slug: null } },
        session ? { session } : {}
      );
    if (slugs.length) {
      await db
        .collection("products")
        .updateMany({ slug: { $in: slugs } }, { $set: { campaign_slug: slug } }, session ? { session } : {});
    }
  }

  // ---------------- CAMPAIGNS & BANNERS (P2.1) ----------------
  router.get("/admin/campaigns", studioSec.requirePerm("content.manage"), async (req, res, next) => {
    try {
      const q = req.query.include_archived === "false" ? { status: { $ne: "archived" } } : {};
      const rows = await db.collection("campaigns").find(q, { projection: { _id: 0 } }).toArray();
      const campaigns = await enrichCampaigns(rows);
      res.json({ campaigns });
    } catch (err) {
      next(err);
    }
  });

  router.post("/admin/campaigns", studioSec.requirePerm("content.manage"), async (req, res, next) => {
    try {
      const b = req.body || {};
      const campaignSlug = slugify(b.campaign_slug || b.campaign_name);
      if (!campaignSlug) {
        return res.status(400).json({ detail: "Give the campaign a name." });
      }
      if (await db.collection("campaigns").findOne({ campaign_slug: campaignSlug })) {
        return res.status(409).json({ detail: "A campaign with this slug already exists." });
      }
      const { doc, productSlugs } = cleanCampaignBody(b);
      const nowIso = new Date().toISOString();
      const fullDoc = {
        ...doc,
        campaign_slug: campaignSlug,
        campaign_id: campaignSlug,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: req.staff.email,
      };
      await withTx(async (session) => {
        await db.collection("campaigns").insertOne({ ...fullDoc }, session ? { session } : {});
        await syncCampaignProducts(campaignSlug, productSlugs, session);
      });
      await studioSec.audit("campaign.created", {
        actor: req.staff,
        req,
        targetType: "campaign",
        targetId: campaignSlug,
        after: { campaign_name: fullDoc.campaign_name, status: fullDoc.status, discount_value: fullDoc.discount_value },
      });
      const [enriched] = await enrichCampaigns([fullDoc]);
      return res.json({ campaign: enriched });
    } catch (err) {
      if (err.statusCode) return res.status(err.statusCode).json({ detail: err.message });
      return next(err);
    }
  });

  router.put("/admin/campaigns/:slug", studioSec.requirePerm("content.manage"), async (req, res, next) => {
    try {
      const slug = String(req.params.slug || "").trim();
      const existing = await db.collection("campaigns").findOne({ campaign_slug: slug }, { projection: { _id: 0 } });
      if (!existing) {
        return res.status(404).json({ detail: "Campaign not found." });
      }
      const { doc, productSlugs } = cleanCampaignBody(req.body, { existing });
      const nowIso = new Date().toISOString();
      const updated = {
        ...doc,
        campaign_slug: slug,
        campaign_id: existing.campaign_id || slug,
        updated_at: nowIso,
        updated_by: req.staff.email,
      };
      await withTx(async (session) => {
        await db.collection("campaigns").updateOne({ campaign_slug: slug }, { $set: updated }, session ? { session } : {});
        await syncCampaignProducts(slug, productSlugs, session);
      });
      const fresh = await db.collection("campaigns").findOne({ campaign_slug: slug }, { projection: { _id: 0 } });
      await studioSec.audit("campaign.updated", {
        actor: req.staff,
        req,
        targetType: "campaign",
        targetId: slug,
        before: { status: existing.status, discount_value: existing.discount_value, start_at: existing.start_at, end_at: existing.end_at },
        after: { status: fresh.status, discount_value: fresh.discount_value, start_at: fresh.start_at, end_at: fresh.end_at },
      });
      const [enriched] = await enrichCampaigns([fresh]);
      return res.json({ campaign: enriched });
    } catch (err) {
      if (err.statusCode) return res.status(err.statusCode).json({ detail: err.message });
      return next(err);
    }
  });

  async function setCampaignStatus(req, res, next, targetStatus, auditAction) {
    try {
      const slug = String(req.params.slug || "").trim();
      const existing = await db.collection("campaigns").findOne({ campaign_slug: slug }, { projection: { _id: 0 } });
      if (!existing) return res.status(404).json({ detail: "Campaign not found." });
      const nowIso = new Date().toISOString();
      const upd = {
        status: targetStatus,
        updated_at: nowIso,
        updated_by: req.staff.email,
        ...(targetStatus === "archived" ? { archived_at: nowIso, archived_by: req.staff.email } : { archived_at: null }),
      };
      await withTx(async (session) => {
        await db.collection("campaigns").updateOne({ campaign_slug: slug }, { $set: upd }, session ? { session } : {});
        if (targetStatus === "archived") {
          await db.collection("products").updateMany({ campaign_slug: slug }, { $set: { campaign_slug: null } }, session ? { session } : {});
        }
      });
      const fresh = await db.collection("campaigns").findOne({ campaign_slug: slug }, { projection: { _id: 0 } });
      await studioSec.audit(auditAction, {
        actor: req.staff,
        req,
        targetType: "campaign",
        targetId: slug,
        before: { status: existing.status },
        after: { status: fresh.status },
      });
      const [enriched] = await enrichCampaigns([fresh]);
      return res.json({ campaign: enriched });
    } catch (err) {
      return next(err);
    }
  }

  router.post("/admin/campaigns/:slug/publish", studioSec.requirePerm("content.manage"), (req, res, next) =>
    setCampaignStatus(req, res, next, "active", "campaign.published")
  );
  router.post("/admin/campaigns/:slug/unpublish", studioSec.requirePerm("content.manage"), (req, res, next) =>
    setCampaignStatus(req, res, next, "inactive", "campaign.unpublished")
  );
  router.post("/admin/campaigns/:slug/archive", studioSec.requirePerm("content.manage"), (req, res, next) =>
    setCampaignStatus(req, res, next, "archived", "campaign.archived")
  );

  router.delete("/admin/campaigns/:slug", studioSec.requirePerm("content.manage"), async (req, res, next) => {
    try {
      const slug = String(req.params.slug || "").trim();
      const existing = await db.collection("campaigns").findOne({ campaign_slug: slug }, { projection: { _id: 0 } });
      if (!existing) {
        return res.status(404).json({ detail: "Campaign not found." });
      }
      if (req.query.archive === "true" || req.query.mode === "archive") {
        return setCampaignStatus(req, res, next, "archived", "campaign.archived");
      }
      if (existing.status === "active" && isCampaignLive(existing, new Date()) && req.query.force !== "true") {
        return res.status(409).json({
          detail: "Unpublish or archive an active live campaign before deleting it.",
        });
      }
      await withTx(async (session) => {
        await db.collection("campaigns").deleteOne({ campaign_slug: slug }, session ? { session } : {});
        await db.collection("products").updateMany({ campaign_slug: slug }, { $set: { campaign_slug: null } }, session ? { session } : {});
      });
      await studioSec.audit("campaign.deleted", {
        actor: req.staff,
        req,
        targetType: "campaign",
        targetId: slug,
        before: { campaign_name: existing.campaign_name, status: existing.status },
      });
      return res.json({ status: "ok" });
    } catch (err) {
      return next(err);
    }
  });

  // ---------------- RECIPES & ARTICLES CMS (P2.2 & P2.3) ----------------
  function cleanStringList(val, maxItems = 100, maxLen = 400) {
    if (!Array.isArray(val)) return undefined;
    return val
      .map((x) => String(x || "").trim())
      .filter(Boolean)
      .slice(0, maxItems)
      .map((x) => x.slice(0, maxLen));
  }

  function cleanSectionsList(val) {
    if (!Array.isArray(val)) return undefined;
    return val
      .filter((s) => s && ["h", "p", "ul"].includes(s.type))
      .map((s) =>
        s.type === "ul"
          ? { type: "ul", items: (Array.isArray(s.items) ? s.items : []).map((i) => String(i || "").trim()).filter(Boolean) }
          : { type: s.type, text: String(s.text || "").trim() }
      );
  }

  function decoratePiece(doc) {
    if (!doc) return doc;
    if (!doc.body && Array.isArray(doc.sections) && doc.sections.length) {
      return { ...doc, body: sectionsToBody(doc.sections) };
    }
    return doc;
  }

  function buildPieceFields(kind, body, { isCreate = false } = {}) {
    const b = body || {};
    const out = {};
    if (isCreate || "title" in b) {
      const title = String(b.title || "").trim();
      if (title.length < 3 || title.length > 160) {
        const err = new Error("Title must be 3–160 characters.");
        err.statusCode = 400;
        throw err;
      }
      out.title = title;
    }
    if (isCreate || "status" in b) {
      const status = String(b.status || "DRAFT").trim().toUpperCase();
      if (!PIECE_STATUSES.has(status)) {
        const err = new Error("Status must be PUBLISHED or DRAFT.");
        err.statusCode = 400;
        throw err;
      }
      out.status = status;
    }
    if ("summary" in b || isCreate) out.summary = String(b.summary || "").trim().slice(0, 600);
    if ("image" in b || isCreate) out.image = String(b.image || "").trim().slice(0, 500);
    if ("imageAlt" in b) out.imageAlt = String(b.imageAlt || "").trim().slice(0, 200);
    if ("category" in b || isCreate) {
      const defCat = kind === "recipes" ? "Breakfast" : "Wellness";
      out.category = String(b.category || defCat).trim().slice(0, 80) || defCat;
    }
    if ("author" in b || isCreate) {
      out.author = String(b.author || "AaharNest Editorial Team").trim().slice(0, 100) || "AaharNest Editorial Team";
    }
    if ("tags" in b) out.tags = cleanStringList(b.tags, 30, 50) || [];
    if ("minutes" in b && b.minutes !== "" && b.minutes != null) {
      const mins = Number(b.minutes);
      if (!Number.isFinite(mins) || mins < 0 || mins > 1440) {
        const err = new Error("Minutes must be a valid non-negative number.");
        err.statusCode = 400;
        throw err;
      }
      out.minutes = Math.round(mins);
    }

    if (kind === "recipes") {
      if ("meal" in b) out.meal = String(b.meal || "").trim().slice(0, 60);
      else if (isCreate && out.category) out.meal = out.category;
      if ("prep" in b) out.prep = String(b.prep || "").trim().slice(0, 80);
      if ("cook" in b) out.cook = String(b.cook || "").trim().slice(0, 80);
      if ("total" in b) out.total = String(b.total || "").trim().slice(0, 80);
      else if (isCreate && out.minutes != null) out.total = `${out.minutes} min`;
      if ("servings" in b) out.servings = String(b.servings ?? "").trim().slice(0, 40);
      if ("difficulty" in b) out.difficulty = String(b.difficulty || "Easy").trim().slice(0, 40);
      if ("notes" in b) out.notes = String(b.notes || "").trim().slice(0, 1200);
      if ("ingredients" in b) out.ingredients = cleanStringList(b.ingredients, 80, 300) || [];
      else if (isCreate) out.ingredients = [];
      if ("steps" in b) out.steps = cleanStringList(b.steps, 60, 1000) || [];
      else if (isCreate) out.steps = [];
      if (b.odia && typeof b.odia === "object") out.odia = b.odia;
      if (b.i18n && typeof b.i18n === "object") out.i18n = b.i18n;
      if (isCreate) out.kind = "recipe";
      if ("body" in b) {
        out.body = String(b.body || "").slice(0, 20000);
        if (out.body.trim()) out.sections = bodyToSections(out.body);
      } else if (isCreate && out.summary) {
        out.sections = [{ type: "p", text: out.summary }];
      }
    } else {
      if ("seo_title" in b) out.seo_title = String(b.seo_title || "").trim().slice(0, 160);
      if ("seo_description" in b) out.seo_description = String(b.seo_description || "").trim().slice(0, 320);
      if ("linked_products" in b) out.linked_products = cleanStringList(b.linked_products, 30, 120) || [];
      if ("body" in b) {
        const bodyText = String(b.body || "").slice(0, 20000);
        out.body = bodyText;
        out.sections = bodyText.trim() ? bodyToSections(bodyText) : cleanSectionsList(b.sections) || [];
      } else if ("sections" in b) {
        out.sections = cleanSectionsList(b.sections) || [];
      } else if (isCreate) {
        out.sections = out.summary ? [{ type: "p", text: out.summary }] : [];
      }
      if (isCreate) out.kind = "article";
    }
    return out;
  }

  router.get("/studio/content/:kind", studioSec.requirePerm("content.manage"), async (req, res, next) => {
    try {
      const collName = PIECE_COLLS[req.params.kind];
      if (!collName) return res.status(404).json({ detail: "Unknown content type." });
      const query = {};
      if (req.query.status && PIECE_STATUSES.has(String(req.query.status).toUpperCase())) {
        query.status = String(req.query.status).toUpperCase();
      }
      if (req.query.q) {
        const rx = { $regex: escapeRegex(req.query.q), $options: "i" };
        query.$or = [{ title: rx }, { slug: rx }, { category: rx }, { summary: rx }];
      }
      const rows = await db.collection(collName).find(query, { projection: { _id: 0 } }).sort({ title: 1 }).toArray();
      return res.json({ items: rows.map(decoratePiece) });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/content/:kind", studioSec.requirePerm("content.manage"), async (req, res, next) => {
    try {
      const kind = req.params.kind;
      const collName = PIECE_COLLS[kind];
      if (!collName) return res.status(404).json({ detail: "Unknown content type." });
      const b = req.body || {};
      const fields = buildPieceFields(kind, b, { isCreate: true });
      const slug = slugify(b.slug || fields.title);
      if (!slug) return res.status(400).json({ detail: "Valid slug or title is required." });
      const coll = db.collection(collName);
      if (await coll.findOne({ slug })) {
        return res.status(409).json({ detail: "That slug is already used." });
      }
      const nowIso = new Date().toISOString();
      const doc = {
        ...fields,
        slug,
        id: slug,
        admin_managed: true,
        date: String(b.date || formatEditorialDate()),
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: req.staff.email,
      };
      await coll.insertOne({ ...doc });
      await studioSec.audit(`content.${kind}.created`, {
        actor: req.staff,
        req,
        targetType: kind,
        targetId: slug,
        after: { title: doc.title, status: doc.status, category: doc.category },
      });
      return res.json({ item: decoratePiece(doc) });
    } catch (err) {
      if (err.statusCode) return res.status(err.statusCode).json({ detail: err.message });
      return next(err);
    }
  });

  router.put("/studio/content/:kind/:slug", studioSec.requirePerm("content.manage"), async (req, res, next) => {
    try {
      const kind = req.params.kind;
      const collName = PIECE_COLLS[kind];
      if (!collName) return res.status(404).json({ detail: "Unknown content type." });
      const slug = String(req.params.slug || "").trim();
      const coll = db.collection(collName);
      const cur = await coll.findOne({ slug }, { projection: { _id: 0 } });
      if (!cur) return res.status(404).json({ detail: "Content item not found." });

      const fields = buildPieceFields(kind, req.body, { isCreate: false });
      const upd = {
        ...fields,
        admin_managed: true,
        updated_at: new Date().toISOString(),
        updated_by: req.staff.email,
      };
      await coll.updateOne({ slug }, { $set: upd });
      const fresh = await coll.findOne({ slug }, { projection: { _id: 0 } });
      await studioSec.audit(`content.${kind}.updated`, {
        actor: req.staff,
        req,
        targetType: kind,
        targetId: slug,
        before: { title: cur.title, status: cur.status, category: cur.category },
        after: { title: fresh.title, status: fresh.status, category: fresh.category },
      });
      return res.json({ item: decoratePiece(fresh) });
    } catch (err) {
      if (err.statusCode) return res.status(err.statusCode).json({ detail: err.message });
      return next(err);
    }
  });

  async function setPieceStatus(req, res, next, targetStatus, actionSuffix) {
    try {
      const kind = req.params.kind;
      const collName = PIECE_COLLS[kind];
      if (!collName) return res.status(404).json({ detail: "Unknown content type." });
      const slug = String(req.params.slug || "").trim();
      const coll = db.collection(collName);
      const cur = await coll.findOne({ slug }, { projection: { _id: 0 } });
      if (!cur) return res.status(404).json({ detail: "Content item not found." });
      const nowIso = new Date().toISOString();
      await coll.updateOne(
        { slug },
        { $set: { status: targetStatus, admin_managed: true, updated_at: nowIso, updated_by: req.staff.email } }
      );
      const fresh = await coll.findOne({ slug }, { projection: { _id: 0 } });
      await studioSec.audit(`content.${kind}.${actionSuffix}`, {
        actor: req.staff,
        req,
        targetType: kind,
        targetId: slug,
        before: { status: cur.status },
        after: { status: fresh.status },
      });
      return res.json({ item: decoratePiece(fresh) });
    } catch (err) {
      return next(err);
    }
  }

  router.post("/studio/content/:kind/:slug/publish", studioSec.requirePerm("content.manage"), (req, res, next) =>
    setPieceStatus(req, res, next, "PUBLISHED", "published")
  );
  router.post("/studio/content/:kind/:slug/unpublish", studioSec.requirePerm("content.manage"), (req, res, next) =>
    setPieceStatus(req, res, next, "DRAFT", "unpublished")
  );

  // ---------------- FAQS CMS (P2.4) ----------------
  router.get("/studio/faqs", studioSec.requirePerm("content.manage"), async (_req, res, next) => {
    try {
      const items = await db
        .collection("faqs")
        .find({ deleted: { $ne: true } }, { projection: { _id: 0 } })
        .sort({ group: 1, order: 1, created_at: 1 })
        .toArray();
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.put("/studio/faqs/reorder", studioSec.requirePerm("content.manage"), async (req, res, next) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => String(x || "").trim()).filter(Boolean) : [];
      if (!ids.length) {
        return res.status(400).json({ detail: "Provide ordered FAQ ids." });
      }
      const nowIso = new Date().toISOString();
      await withTx(async (session) => {
        for (let i = 0; i < ids.length; i++) {
          await db
            .collection("faqs")
            .updateOne(
              { id: ids[i], deleted: { $ne: true } },
              { $set: { order: i + 1, updated_at: nowIso, updated_by: req.staff.email } },
              session ? { session } : {}
            );
        }
      });
      await studioSec.audit("content.faq.reordered", {
        actor: req.staff,
        req,
        targetType: "faq",
        targetId: "order",
        after: { count: ids.length, ids: ids.slice(0, 20) },
      });
      const items = await db
        .collection("faqs")
        .find({ deleted: { $ne: true } }, { projection: { _id: 0 } })
        .sort({ group: 1, order: 1, created_at: 1 })
        .toArray();
      return res.json({ items });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/faqs", studioSec.requirePerm("content.manage"), async (req, res, next) => {
    try {
      const b = req.body || {};
      const question = String(b.question || "").trim();
      const answer = String(b.answer || "").trim();
      const group = String(b.group || "More questions").trim().slice(0, 80) || "More questions";
      const status = String(b.status || "DRAFT").trim().toUpperCase();
      if (question.length < 5 || question.length > 300) {
        return res.status(400).json({ detail: "Question must be 5–300 characters." });
      }
      if (answer.length < 5 || answer.length > 3000) {
        return res.status(400).json({ detail: "Answer must be 5–3000 characters." });
      }
      if (!PIECE_STATUSES.has(status)) {
        return res.status(400).json({ detail: "Status must be PUBLISHED or DRAFT." });
      }
      let order = Number(b.order);
      if (!Number.isFinite(order) || b.order === "" || b.order === null || b.order === undefined) {
        const last = await db
          .collection("faqs")
          .find({ deleted: { $ne: true } }, { projection: { order: 1 } })
          .sort({ order: -1 })
          .limit(1)
          .toArray();
        order = (last[0]?.order || 0) + 1;
      }
      const nowIso = new Date().toISOString();
      const doc = {
        id: crypto.randomUUID(),
        question,
        answer,
        group,
        order: Math.round(order),
        status,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: req.staff.email,
      };
      await db.collection("faqs").insertOne({ ...doc });
      await studioSec.audit("content.faq.created", {
        actor: req.staff,
        req,
        targetType: "faq",
        targetId: doc.id,
        after: { question: doc.question, group: doc.group, status: doc.status },
      });
      return res.json({ item: doc });
    } catch (err) {
      return next(err);
    }
  });

  router.put("/studio/faqs/:id", studioSec.requirePerm("content.manage"), async (req, res, next) => {
    try {
      const id = String(req.params.id || "").trim();
      const cur = await db.collection("faqs").findOne({ id, deleted: { $ne: true } }, { projection: { _id: 0 } });
      if (!cur) return res.status(404).json({ detail: "FAQ not found." });
      const b = req.body || {};
      const question = String(b.question ?? cur.question).trim();
      const answer = String(b.answer ?? cur.answer).trim();
      const group = String(b.group ?? cur.group ?? "More questions").trim().slice(0, 80) || "More questions";
      const status = String(b.status ?? cur.status ?? "DRAFT").trim().toUpperCase();
      if (question.length < 5 || question.length > 300 || answer.length < 5 || answer.length > 3000) {
        return res.status(400).json({ detail: "Question (5–300) and answer (5–3000) are required." });
      }
      if (!PIECE_STATUSES.has(status)) {
        return res.status(400).json({ detail: "Status must be PUBLISHED or DRAFT." });
      }
      const order = Number.isFinite(Number(b.order)) ? Math.round(Number(b.order)) : Number(cur.order || 0);
      const upd = {
        question,
        answer,
        group,
        order,
        status,
        updated_at: new Date().toISOString(),
        updated_by: req.staff.email,
      };
      await db.collection("faqs").updateOne({ id }, { $set: upd });
      const fresh = await db.collection("faqs").findOne({ id }, { projection: { _id: 0 } });
      await studioSec.audit("content.faq.updated", {
        actor: req.staff,
        req,
        targetType: "faq",
        targetId: id,
        before: { status: cur.status, question: cur.question, group: cur.group },
        after: { status: fresh.status, question: fresh.question, group: fresh.group },
      });
      return res.json({ item: fresh });
    } catch (err) {
      return next(err);
    }
  });

  router.delete("/studio/faqs/:id", studioSec.requirePerm("content.manage"), async (req, res, next) => {
    try {
      const id = String(req.params.id || "").trim();
      const cur = await db.collection("faqs").findOne({ id, deleted: { $ne: true } }, { projection: { _id: 0 } });
      if (!cur) return res.status(404).json({ detail: "FAQ not found." });
      const nowIso = new Date().toISOString();
      await db.collection("faqs").updateOne(
        { id },
        { $set: { deleted: true, status: "DRAFT", deleted_at: nowIso, deleted_by: req.staff.email, updated_at: nowIso } }
      );
      await studioSec.audit("content.faq.deleted", {
        actor: req.staff,
        req,
        targetType: "faq",
        targetId: id,
        before: { question: cur.question, status: cur.status },
      });
      return res.json({ status: "ok" });
    } catch (err) {
      return next(err);
    }
  });

  // ---------------- LEGAL PAGES CMS (P2.4) ----------------
  function cleanLegalSections(sections) {
    if (!Array.isArray(sections)) return [];
    const out = [];
    for (const s of sections.slice(0, 40)) {
      const heading = String(s?.heading || "").trim().slice(0, 200);
      const body = String(s?.body || "").trim().slice(0, 8000);
      if (heading || body) out.push({ heading, body });
    }
    return out;
  }

  router.get("/studio/legal", studioSec.requirePerm("legal.manage"), async (_req, res, next) => {
    try {
      const rows = await db
        .collection("legal_pages")
        .find({}, { projection: { _id: 0, versions: 0 } })
        .toArray();
      const bySlug = new Map(rows.map((r) => [r.slug, r]));
      const items = LEGAL_SLUGS.map((slug) => bySlug.get(slug) || { slug, draft: null, published: null });
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/legal/:slug", studioSec.requirePerm("legal.manage"), async (req, res, next) => {
    try {
      const slug = String(req.params.slug || "").trim();
      if (!LEGAL_SLUG_SET.has(slug)) {
        return res.status(404).json({ detail: "Unknown policy." });
      }
      const page =
        (await db.collection("legal_pages").findOne({ slug }, { projection: { _id: 0 } })) ||
        { slug, draft: null, published: null, versions: [] };
      return res.json({ page });
    } catch (err) {
      return next(err);
    }
  });

  router.put("/studio/legal/:slug/draft", studioSec.requirePerm("legal.manage"), async (req, res, next) => {
    try {
      const slug = String(req.params.slug || "").trim();
      if (!LEGAL_SLUG_SET.has(slug)) {
        return res.status(404).json({ detail: "Unknown policy." });
      }
      const b = req.body || {};
      const title = String(b.title || "").trim();
      if (title.length < 3 || title.length > 120) {
        return res.status(400).json({ detail: "Policy title must be 3–120 characters." });
      }
      const draft = {
        title,
        intro: String(b.intro || "").trim().slice(0, 2000),
        sections: cleanLegalSections(b.sections),
        saved_at: new Date().toISOString(),
        saved_by: req.staff.email,
      };
      await db.collection("legal_pages").updateOne({ slug }, { $set: { slug, draft } }, { upsert: true });
      await studioSec.audit("policy.draft_saved", {
        actor: req.staff,
        req,
        targetType: "policy",
        targetId: slug,
        after: { title: draft.title, section_count: draft.sections.length },
      });
      return res.json({ draft });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/legal/:slug/publish", studioSec.requirePerm("legal.manage"), async (req, res, next) => {
    try {
      const slug = String(req.params.slug || "").trim();
      if (!LEGAL_SLUG_SET.has(slug)) {
        return res.status(404).json({ detail: "Unknown policy." });
      }
      const page = await db.collection("legal_pages").findOne({ slug }, { projection: { _id: 0 } });
      if (!page || !page.draft) {
        return res.status(400).json({ detail: "Save a draft before publishing." });
      }
      const versions = Array.isArray(page.versions) ? page.versions : [];
      const maxVersion = versions.reduce((m, v) => Math.max(m, Number(v?.version) || 0), 0);
      const publishedVersion = Number(page.published?.version) || 0;
      const nextVersion = Math.max(maxVersion, publishedVersion, versions.length) + 1;
      const pub = {
        ...page.draft,
        version: nextVersion,
        published_at: new Date().toISOString(),
        published_by: req.staff.email,
      };
      await db.collection("legal_pages").updateOne(
        { slug },
        {
          $set: { published: pub },
          $push: { versions: { $each: [pub], $slice: -20 } },
        }
      );
      await studioSec.audit("policy.published", {
        actor: req.staff,
        req,
        targetType: "policy",
        targetId: slug,
        before: page.published
          ? { title: page.published.title, published_at: page.published.published_at }
          : null,
        after: { title: pub.title, version: pub.version, published_at: pub.published_at },
      });
      return res.json({ published: pub });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/legal/:slug/unpublish", studioSec.requirePerm("legal.manage"), async (req, res, next) => {
    try {
      const slug = String(req.params.slug || "").trim();
      if (!LEGAL_SLUG_SET.has(slug)) {
        return res.status(404).json({ detail: "Unknown policy." });
      }
      const page = await db.collection("legal_pages").findOne({ slug }, { projection: { _id: 0 } });
      await db.collection("legal_pages").updateOne(
        { slug },
        { $set: { slug, published: null, unpublished_at: new Date().toISOString(), unpublished_by: req.staff.email } },
        { upsert: true }
      );
      await studioSec.audit("policy.unpublished", {
        actor: req.staff,
        req,
        targetType: "policy",
        targetId: slug,
        before: page?.published ? { title: page.published.title } : null,
      });
      return res.json({ status: "ok" });
    } catch (err) {
      return next(err);
    }
  });

  // ---------------- COMPLIANCE DOCUMENT VAULT (P2.5) ----------------
  function docView(raw, now = new Date()) {
    const out = { ...raw };
    delete out._id;
    delete out.storage_path;
    const vu = String(out.valid_until || "").trim();
    let validity = "NO_EXPIRY";
    if (vu) {
      const target = new Date(vu.length === 10 ? `${vu}T00:00:00Z` : vu);
      if (Number.isNaN(target.getTime())) {
        validity = "UNKNOWN";
      } else {
        const diffDays = Math.floor((target.getTime() - now.getTime()) / 86400000);
        validity = diffDays < 0 ? "EXPIRED" : diffDays <= 30 ? "EXPIRING" : "VALID";
      }
    }
    out.validity = validity;
    return out;
  }

  router.get("/studio/documents", studioSec.requirePerm("documents.manage"), async (req, res, next) => {
    try {
      const q = { deleted: { $ne: true } };
      if (req.query.doc_type) {
        const dt = String(req.query.doc_type).trim();
        if (DOC_TYPE_SET.has(dt)) q.doc_type = dt;
      }
      if (req.query.q) {
        const rx = { $regex: escapeRegex(req.query.q), $options: "i" };
        q.$or = [{ title: rx }, { supplier: rx }, { number: rx }, { issued_by: rx }, { product_slugs: rx }];
      }
      const rows = await db
        .collection("compliance_documents")
        .find(q, { projection: { _id: 0 } })
        .sort({ created_at: -1 })
        .limit(500)
        .toArray();
      const now = new Date();
      res.json({ items: rows.map((r) => docView(r, now)), types: DOC_TYPES });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/studio/documents",
    studioSec.requirePerm("documents.manage"),
    docMultipartRaw,
    async (req, res, next) => {
      try {
        const { fields, files } = parseMultipartForm(req.body, req.get("content-type"), {
          maxFileBytes: MAX_DOC_FILE_BYTES,
          maxFiles: 1,
        });
        if (!files.length) {
          return res.status(400).json({ detail: "Please attach a document file (PDF, PNG, JPG, or WEBP)." });
        }
        const title = String(fields.title || "").trim();
        if (title.length < 3 || title.length > 150) {
          return res.status(400).json({ detail: "Document title must be 3–150 characters." });
        }
        const docType = String(fields.doc_type || "OTHER").trim().toUpperCase();
        if (!DOC_TYPE_SET.has(docType)) {
          return res.status(400).json({ detail: "Invalid document type." });
        }
        const validUntil = String(fields.valid_until || "").trim();
        if (validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) {
          return res.status(400).json({ detail: "Valid-until must be a date (YYYY-MM-DD)." });
        }
        const meta = validateComplianceDocUpload(files[0]);
        const vaultDir = path.join(storageRoot, "private", "compliance");
        fs.mkdirSync(vaultDir, { recursive: true });
        const storedName = `${crypto.randomUUID()}${meta.ext}`;
        const absPath = safeJoinWithin(vaultDir, storedName);
        fs.writeFileSync(absPath, files[0].buffer);

        const productSlugs = String(fields.product_slugs || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 100);
        const nowIso = new Date().toISOString();
        const doc = {
          id: crypto.randomUUID(),
          title,
          doc_type: docType,
          supplier: String(fields.supplier || "").trim().slice(0, 120),
          number: String(fields.number || "").trim().slice(0, 80),
          issued_by: String(fields.issued_by || "").trim().slice(0, 120),
          valid_until: validUntil || null,
          product_slugs: productSlugs,
          storage_path: `private/compliance/${storedName}`,
          content_type: meta.mime,
          original_filename: meta.originalName,
          sha256: meta.sha256,
          size: meta.size,
          uploaded_by: req.staff.email,
          created_at: nowIso,
        };
        await db.collection("compliance_documents").insertOne({ ...doc });
        await studioSec.audit("document.uploaded", {
          actor: req.staff,
          req,
          targetType: "document",
          targetId: doc.id,
          after: { title: doc.title, doc_type: doc.doc_type, products: productSlugs },
        });
        return res.json({ document: docView(doc) });
      } catch (err) {
        if (err instanceof UploadError) {
          return res.status(err.statusCode).json({ detail: err.detail });
        }
        return next(err);
      }
    }
  );

  router.get("/studio/documents/:id/file", studioSec.requirePerm("documents.manage"), async (req, res, next) => {
    try {
      const docId = String(req.params.id || "").trim();
      const doc = await db
        .collection("compliance_documents")
        .findOne({ id: docId, deleted: { $ne: true } }, { projection: { _id: 0 } });
      if (!doc || !doc.storage_path) {
        return res.status(404).json({ detail: "Document not found." });
      }
      const vaultDir = path.join(storageRoot, "private", "compliance");
      const filename = path.basename(String(doc.storage_path));
      const absPath = safeJoinWithin(vaultDir, filename);
      if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
        return res.status(404).json({ detail: "Stored document file not found." });
      }
      await studioSec.audit("document.downloaded", {
        actor: req.staff,
        req,
        targetType: "document",
        targetId: docId,
      });
      res.setHeader("Content-Type", doc.content_type || "application/octet-stream");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${String(doc.original_filename || "document").replace(/"/g, "_")}"`
      );
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.sendFile(absPath);
    } catch (err) {
      if (err instanceof UploadError) {
        return res.status(err.statusCode).json({ detail: err.detail });
      }
      return next(err);
    }
  });

  router.delete("/studio/documents/:id", studioSec.requirePerm("documents.manage"), async (req, res, next) => {
    try {
      const docId = String(req.params.id || "").trim();
      const cur = await db
        .collection("compliance_documents")
        .findOne({ id: docId, deleted: { $ne: true } }, { projection: { _id: 0, title: 1, doc_type: 1 } });
      if (!cur) return res.status(404).json({ detail: "Document not found." });
      const nowIso = new Date().toISOString();
      await db.collection("compliance_documents").updateOne(
        { id: docId },
        { $set: { deleted: true, archived_at: nowIso, archived_by: req.staff.email } }
      );
      await studioSec.audit("document.archived", {
        actor: req.staff,
        req,
        targetType: "document",
        targetId: docId,
        before: { title: cur.title, doc_type: cur.doc_type },
      });
      return res.json({ status: "ok" });
    } catch (err) {
      return next(err);
    }
  });

  // ---------------- TRUST MARKS (P2.6) ----------------
  async function loadStudioTrustMarks() {
    const doc =
      (await db.collection("app_config").findOne({ key: "trust_marks" }, { projection: { _id: 0 } })) || {};
    const saved = doc.value || {};
    const today = new Date().toISOString().slice(0, 10);
    const out = {};
    for (const [k, meta] of Object.entries(TRUST_KEYS)) {
      const v = saved[k] || {};
      const num = String(v.number || "").trim();
      const until = String(v.valid_until || "").trim();
      out[k] = {
        ...meta,
        number: num,
        logo_url: v.logo_url || "",
        valid_until: until,
        enabled: v.enabled !== false,
        updated_at: v.updated_at || null,
        updated_by: v.updated_by || null,
        placeholder: !num || DEMO_TRUST_NUMBERS.has(num.toUpperCase()),
        expired: Boolean(until) && until < today,
      };
    }
    return out;
  }

  router.get("/studio/trust-marks", studioSec.requirePerm("documents.manage", "legal.manage"), async (_req, res, next) => {
    try {
      res.json({ marks: await loadStudioTrustMarks() });
    } catch (err) {
      next(err);
    }
  });

  router.put("/studio/trust-marks/:key", studioSec.requirePerm("documents.manage", "legal.manage"), async (req, res, next) => {
    try {
      const k = String(req.params.key || "").trim();
      if (!TRUST_KEYS[k]) {
        return res.status(404).json({ detail: "Unknown trust mark key." });
      }
      const b = req.body || {};
      const num = String(b.number || "").trim().toUpperCase();
      if (k === "fssai" && num && !/^\d{14}$/.test(num)) {
        return res.status(400).json({ detail: "An FSSAI licence number has exactly 14 digits." });
      }
      if (num && !/^[A-Z0-9/\-\s]{4,40}$/.test(num)) {
        return res.status(400).json({ detail: "Use 4–40 letters, digits, spaces, / or - only." });
      }
      const validUntil = String(b.valid_until || "").trim();
      if (validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) {
        return res.status(400).json({ detail: "Valid-until must be a date (YYYY-MM-DD)." });
      }
      const before = (await loadStudioTrustMarks())[k];
      let enabled = before.enabled;
      if (b.enabled !== undefined) {
        if (typeof b.enabled !== "boolean") {
          return res.status(400).json({ detail: "enabled must be a boolean." });
        }
        enabled = b.enabled;
      }
      const nowIso = new Date().toISOString();
      await db.collection("app_config").updateOne(
        { key: "trust_marks" },
        {
          $set: {
            [`value.${k}.number`]: num,
            [`value.${k}.valid_until`]: validUntil,
            [`value.${k}.enabled`]: enabled,
            [`value.${k}.updated_at`]: nowIso,
            [`value.${k}.updated_by`]: req.staff.email,
          },
        },
        { upsert: true }
      );
      const marks = await loadStudioTrustMarks();
      const after = marks[k];
      await studioSec.audit("trust_mark.updated", {
        actor: req.staff,
        req,
        targetType: "trust_mark",
        targetId: k,
        before: { number: before.number, valid_until: before.valid_until, enabled: before.enabled },
        after: { number: after.number, valid_until: after.valid_until, enabled: after.enabled },
      });
      return res.json({ mark: after, marks });
    } catch (err) {
      return next(err);
    }
  });

  router.post(
    "/studio/trust-marks/:key/logo",
    studioSec.requirePerm("documents.manage", "legal.manage"),
    logoMultipartRaw,
    async (req, res, next) => {
      try {
        const k = String(req.params.key || "").trim();
        if (!TRUST_KEYS[k]) return res.status(404).json({ detail: "Unknown trust mark key." });
        const { files } = parseMultipartForm(req.body, req.get("content-type"), {
          maxFileBytes: MAX_LOGO_BYTES,
          maxFiles: 1,
        });
        if (!files.length) return res.status(400).json({ detail: "A logo image file is required." });
        const meta = validateImageUpload({ ...files[0], maxFileBytes: MAX_LOGO_BYTES });
        const uploadsDir = path.join(storageRoot, "uploads");
        fs.mkdirSync(uploadsDir, { recursive: true });
        const storedName = `trust-${k}-${crypto.randomUUID()}${meta.ext}`;
        const targetPath = safeJoinWithin(uploadsDir, storedName);
        fs.writeFileSync(targetPath, files[0].buffer);
        const url = `/api/files/uploads/${storedName}`;
        const nowIso = new Date().toISOString();
        await db.collection("app_config").updateOne(
          { key: "trust_marks" },
          {
            $set: {
              [`value.${k}.logo_url`]: url,
              [`value.${k}.updated_at`]: nowIso,
              [`value.${k}.updated_by`]: req.staff.email,
            },
          },
          { upsert: true }
        );
        await studioSec.audit("trust_mark.logo_uploaded", {
          actor: req.staff,
          req,
          targetType: "trust_mark",
          targetId: k,
          after: { logo_url: url },
        });
        const marks = await loadStudioTrustMarks();
        return res.json({ mark: marks[k], marks });
      } catch (err) {
        if (err instanceof UploadError) {
          return res.status(err.statusCode).json({ detail: err.detail });
        }
        return next(err);
      }
    }
  );

  router.delete(
    "/studio/trust-marks/:key/logo",
    studioSec.requirePerm("documents.manage", "legal.manage"),
    async (req, res, next) => {
      try {
        const k = String(req.params.key || "").trim();
        if (!TRUST_KEYS[k]) return res.status(404).json({ detail: "Unknown trust mark key." });
        const nowIso = new Date().toISOString();
        await db.collection("app_config").updateOne(
          { key: "trust_marks" },
          {
            $set: {
              [`value.${k}.logo_url`]: "",
              [`value.${k}.updated_at`]: nowIso,
              [`value.${k}.updated_by`]: req.staff.email,
            },
          },
          { upsert: true }
        );
        await studioSec.audit("trust_mark.logo_removed", {
          actor: req.staff,
          req,
          targetType: "trust_mark",
          targetId: k,
        });
        const marks = await loadStudioTrustMarks();
        return res.json({ mark: marks[k], marks });
      } catch (err) {
        return next(err);
      }
    }
  );

  // ---------------- SEARCH INSIGHTS (P2.8) ----------------
  router.get(
    "/studio/search-insights",
    studioSec.requirePerm("products.manage", "seo.manage", "content.manage"),
    async (req, res, next) => {
      try {
        const days = Math.max(1, Math.min(365, Math.round(Number(req.query.days || 30) || 30)));
        const page = Math.max(1, Math.round(Number(req.query.page || 1) || 1));
        const pageSize = Math.max(5, Math.min(100, Math.round(Number(req.query.page_size || 15) || 15)));

        const startDate = String(req.query.start_date || "").trim();
        const endDate = String(req.query.end_date || "").trim();
        let fromDt = new Date(Date.now() - days * 86400 * 1000);
        let toDt = new Date();
        if (startDate) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
            return res.status(400).json({ detail: "start_date must be YYYY-MM-DD." });
          }
          fromDt = new Date(`${startDate}T00:00:00.000+05:30`);
        }
        if (endDate) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
            return res.status(400).json({ detail: "end_date must be YYYY-MM-DD." });
          }
          toDt = new Date(`${endDate}T23:59:59.999+05:30`);
        }
        if (fromDt > toDt) {
          return res.status(400).json({ detail: "start_date must not be after end_date." });
        }

        const fromIso = fromDt.toISOString();
        const toIso = toDt.toISOString();
        const rows = await db
          .collection("search_logs")
          .find({ at: { $gte: fromIso, $lte: toIso } }, { projection: { _id: 0 } })
          .sort({ at: -1 })
          .limit(10000)
          .toArray();

        const popMap = new Map();
        const zeroMap = new Map();
        const aliasMap = new Map();
        const dayMap = new Map();
        let zeroCount = 0;
        let aliasCount = 0;

        for (const r of rows) {
          const term = String(r.norm || r.q || r.query || "").trim().toLowerCase();
          if (!term) continue;
          const resCount = Number(r.results ?? r.result_count ?? 0);
          const isZero = typeof r.zero === "boolean" ? r.zero : resCount === 0;
          const isAlias = Boolean(r.alias_hit);
          if (isZero) zeroCount += 1;
          if (isAlias) aliasCount += 1;

          const bump = (map) => {
            const cur = map.get(term) || { term, count: 0, results: resCount, last_at: r.at };
            cur.count += 1;
            if (!cur.last_at || String(r.at) >= String(cur.last_at)) {
              cur.last_at = r.at;
              cur.results = resCount;
            }
            map.set(term, cur);
          };

          bump(popMap);
          if (isZero) bump(zeroMap);
          if (isAlias) bump(aliasMap);

          const istMs = new Date(r.at).getTime() + 5.5 * 3600 * 1000;
          if (Number.isFinite(istMs)) {
            const day = new Date(istMs).toISOString().slice(0, 10);
            const dRow = dayMap.get(day) || { day, total: 0, zero_result: 0, alias_hit: 0 };
            dRow.total += 1;
            if (isZero) dRow.zero_result += 1;
            if (isAlias) dRow.alias_hit += 1;
            dayMap.set(day, dRow);
          }
        }

        const sortAgg = (map) =>
          Array.from(map.values()).sort(
            (a, b) => b.count - a.count || String(b.last_at || "").localeCompare(String(a.last_at || ""))
          );

        const allPopular = sortAgg(popMap);
        const allZero = sortAgg(zeroMap);
        const allAlias = sortAgg(aliasMap);
        const start = (page - 1) * pageSize;

        return res.json({
          days,
          from: fromIso,
          to: toIso,
          page,
          page_size: pageSize,
          summary: {
            total_searches: rows.length,
            unique_terms: allPopular.length,
            zero_result_searches: zeroCount,
            alias_searches: aliasCount,
          },
          totals: {
            popular: allPopular.length,
            zero_result: allZero.length,
            alias_driven: allAlias.length,
          },
          popular: allPopular.slice(start, start + pageSize),
          zero_result: allZero.slice(start, start + pageSize),
          alias_driven: allAlias.slice(start, start + pageSize),
          trends: Array.from(dayMap.values()).sort((a, b) => a.day.localeCompare(b.day)),
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}

module.exports = {
  createStudioCmsRouter,
};
