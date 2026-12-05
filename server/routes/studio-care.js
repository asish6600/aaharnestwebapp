const crypto = require("crypto");
const express = require("express");
const { presentProduct, lowStock } = require("../catalog-logic");

const TICKET_STATUSES = ["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER", "RESOLVED", "CLOSED"];
const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"];
const G_STATUSES = ["RECEIVED", "ACKNOWLEDGED", "UNDER_REVIEW", "RESOLVED", "CLOSED"];

function escapeRegex(s) {
  return String(s || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function createStudioCareRouter({ db, studioSec, emailService }) {
  const router = express.Router();

  // ---------------- ANALYTICS & DASHBOARD ----------------
  router.get("/studio/dashboard", studioSec.requirePerm("dashboard.view"), async (req, res, next) => {
    try {
      const perms = new Set(req.staff.roles?.flatMap((r) => {
        const { ROLES } = require("../security/studio-auth");
        return ROLES[r]?.perms || [];
      }) || []);
      const out = { generated_at: new Date().toISOString() };
      const now = new Date();

      if (perms.has("orders.view") || perms.has("finance.view")) {
        out.orders = {
          total: await db.collection("orders").countDocuments({}),
          awaiting_fulfilment: await db
            .collection("orders")
            .countDocuments({ status: { $in: ["PLACED", "CONFIRMED", "PROCESSING", "PACKED"] } }),
          shipped: await db
            .collection("orders")
            .countDocuments({ status: { $in: ["SHIPPED", "OUT_FOR_DELIVERY"] } }),
          delivered: await db.collection("orders").countDocuments({ status: "DELIVERED" }),
          cancelled: await db.collection("orders").countDocuments({ status: "CANCELLED" }),
        };
        const recent = await db
          .collection("orders")
          .find({}, { projection: { _id: 0, order_number: 1, status: 1, grand_total: 1, created_at: 1, payment_method: 1 } })
          .sort({ created_at: -1 })
          .limit(6)
          .toArray();
        if (!perms.has("finance.view")) {
          for (const r of recent) delete r.grand_total;
        }
        out.recent_orders = recent;
      }

      if (perms.has("finance.view")) {
        const allOrders = await db
          .collection("orders")
          .find({ status: { $ne: "CANCELLED" } }, { projection: { _id: 0, grand_total: 1, created_at: 1 } })
          .toArray();
        const todayStr = now.toISOString().slice(0, 10);
        const weekAgoMs = now.getTime() - 6 * 86400 * 1000;
        const startDayMs = now.getTime() - 13 * 86400 * 1000;
        const dayTotals = new Map();
        let grossTotal = 0;
        let today = 0;
        let last7 = 0;

        for (const o of allOrders) {
          const amt = Number(o.grand_total || 0);
          grossTotal += amt;
          const day = String(o.created_at || "").slice(0, 10);
          if (day === todayStr) today += amt;
          if (new Date(o.created_at).getTime() >= weekAgoMs) last7 += amt;
          if (day) dayTotals.set(day, (dayTotals.get(day) || 0) + amt);
        }

        const daily = [];
        for (let i = 0; i < 14; i++) {
          const d = new Date(startDayMs + i * 86400 * 1000).toISOString().slice(0, 10);
          daily.push({ day: d, amount: Math.round((dayTotals.get(d) || 0) * 100) / 100 });
        }
        const compRefs = await db
          .collection("refunds")
          .find({ status: "COMPLETED" }, { projection: { _id: 0, amount: 1 } })
          .toArray();
        const refundedTotal = compRefs.reduce((s, r) => s + Number(r.amount || 0), 0);
        out.revenue = {
          gross_total: Math.round(grossTotal * 100) / 100,
          today: Math.round(today * 100) / 100,
          last_7_days: Math.round(last7 * 100) / 100,
          refunded_total: Math.round(refundedTotal * 100) / 100,
          daily,
          note: "Gross order value excluding cancelled orders.",
        };
      }

      if (perms.has("refunds.view")) {
        out.refunds = {
          pending: await db
            .collection("refunds")
            .countDocuments({ status: { $in: ["REQUESTED", "VERIFIED", "APPROVED", "PROCESSING"] } }),
          awaiting_approval: await db.collection("refunds").countDocuments({ status: "VERIFIED" }),
        };
      }

      if (perms.has("support.manage")) {
        out.tickets = {
          open: await db.collection("support_tickets").countDocuments({ status: { $in: ["OPEN", "IN_PROGRESS"] } }),
          high_priority: await db
            .collection("support_tickets")
            .countDocuments({ status: { $in: ["OPEN", "IN_PROGRESS"] }, priority: { $in: ["HIGH", "URGENT"] } }),
        };
      }

      if (perms.has("grievances.manage")) {
        out.grievances = {
          unresolved: await db.collection("grievances").countDocuments({ status: { $nin: ["RESOLVED", "CLOSED"] } }),
        };
      }

      if (perms.has("products.manage") || perms.has("inventory.manage") || perms.has("deals.manage")) {
        const prods = await db.collection("products").find({}, { projection: { _id: 0 } }).toArray();
        const slim = (p) => ({
          slug: p.slug,
          name: p.name,
          stock: Number(p.stock || 0),
          image: p.image,
          sku: p.sku,
        });
        const outs = prods.filter((p) => p.out_of_stock || Number(p.stock || 0) <= 0);
        const lows = prods.filter((p) => lowStock(p) && !p.out_of_stock && Number(p.stock || 0) > 0);
        out.inventory = {
          products: prods.length,
          published: prods.filter((p) => p.status === "PUBLISHED").length,
          low_stock: lows.length,
          out_of_stock: outs.length,
          low_stock_items: lows.slice(0, 6).map(slim),
          out_of_stock_items: outs.slice(0, 6).map(slim),
        };
        out.recent_products = [...prods]
          .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
          .slice(0, 5)
          .map((p) => ({ ...slim(p), created_at: p.created_at, status: p.status }));
        out.deals = prods
          .filter((p) => p.is_todays_deal && p.deal_visible)
          .slice(0, 8)
          .map((raw) => {
            const d = presentProduct(raw, now);
            return {
              slug: d.slug,
              name: d.name,
              deal_price: d.deal_price,
              price: d.regular_price,
              live: Boolean(d.deal?.live),
            };
          });
      }

      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  // ---------------- SUPPORT TICKETS, CHATS, GRIEVANCES & REVIEWS ----------------
  router.get("/studio/tickets", studioSec.requirePerm("support.manage"), async (req, res, next) => {
    try {
      const q = {};
      if (req.query.status) q.status = String(req.query.status);
      if (req.query.priority) q.priority = String(req.query.priority);
      if (req.query.assignee === "me") q.assigned_to = req.staff.id;
      else if (req.query.assignee === "unassigned") q.assigned_to = { $in: [null, ""] };
      if (req.query.q) {
        const rx = { $regex: escapeRegex(req.query.q), $options: "i" };
        q.$or = [{ ticket_number: rx }, { email: rx }, { customer_name: rx }, { name: rx }, { summary: rx }];
      }
      const page = Math.max(1, Number(req.query.page || 1));
      const size = Math.min(100, Math.max(5, Number(req.query.page_size || 20)));
      const total = await db.collection("support_tickets").countDocuments(q);
      const items = await db
        .collection("support_tickets")
        .find(q, { projection: { _id: 0 } })
        .sort({ created_at: -1 })
        .skip((page - 1) * size)
        .limit(size)
        .toArray();
      const counts = {};
      for (const s of TICKET_STATUSES) counts[s] = await db.collection("support_tickets").countDocuments({ status: s });
      const assignees = await db
        .collection("staff")
        .find({ status: "ACTIVE", roles: { $in: ["super_admin", "customer_support"] } }, { projection: { _id: 0, id: 1, name: 1, email: 1 } })
        .sort({ name: 1 })
        .toArray();
      res.json({ items, total, counts, assignees });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/tickets/:number", studioSec.requirePerm("support.manage"), async (req, res, next) => {
    try {
      const t = await db.collection("support_tickets").findOne({ ticket_number: req.params.number.toUpperCase() }, { projection: { _id: 0 } });
      if (!t) return res.status(404).json({ detail: "Ticket not found." });
      const refunds = await db.collection("refunds").find({ ticket_number: t.ticket_number }, { projection: { _id: 0 } }).toArray();
      return res.json({ ticket: t, refunds });
    } catch (err) {
      return next(err);
    }
  });

  router.patch("/studio/tickets/:number", studioSec.requirePerm("support.manage"), async (req, res, next) => {
    try {
      const t = await db.collection("support_tickets").findOne({ ticket_number: req.params.number.toUpperCase() }, { projection: { _id: 0 } });
      if (!t) return res.status(404).json({ detail: "Ticket not found." });
      const b = req.body || {};
      const nowIso = new Date().toISOString();
      const upd = { updated_at: nowIso };
      if (b.status && TICKET_STATUSES.includes(b.status)) {
        upd.status = b.status;
        if (["RESOLVED", "CLOSED"].includes(b.status) && !t.resolved_at) upd.resolved_at = nowIso;
      }
      if (b.priority && PRIORITIES.includes(b.priority)) upd.priority = b.priority;
      if (b.assigned_to !== undefined) upd.assigned_to = b.assigned_to || null;
      if (b.escalated !== undefined) {
        upd.escalated = Boolean(b.escalated);
        if (b.escalated) upd.priority = "URGENT";
      }
      const push = b.internal_note?.trim()
        ? { notes: { at: nowIso, by: req.staff.email, note: b.internal_note.trim(), internal: true } }
        : null;
      await db.collection("support_tickets").updateOne(
        { ticket_number: t.ticket_number },
        { $set: upd, ...(push ? { $push: push } : {}) }
      );
      const fresh = await db.collection("support_tickets").findOne({ ticket_number: t.ticket_number }, { projection: { _id: 0 } });
      await studioSec.audit("ticket.updated", { actor: req.staff, req, targetType: "ticket", targetId: t.ticket_number, after: upd });
      return res.json({ ticket: fresh });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/admin/tickets/:number/reply", studioSec.requirePerm("support.manage"), async (req, res, next) => {
    try {
      const t = await db.collection("support_tickets").findOne({ ticket_number: req.params.number.toUpperCase() }, { projection: { _id: 0 } });
      if (!t) return res.status(404).json({ detail: "Ticket not found." });
      const message = String(req.body?.message || "").trim();
      if (!message) return res.status(400).json({ detail: "Reply message is required." });
      const nowIso = new Date().toISOString();
      const nextStatus = TICKET_STATUSES.includes(req.body?.status) ? req.body.status : "IN_PROGRESS";
      const setUpd = { status: nextStatus, updated_at: nowIso };
      if (t.first_response_minutes == null && t.created_at) {
        const mins = Math.max(0, Math.round((Date.now() - new Date(t.created_at).getTime()) / 60000));
        setUpd.first_response_minutes = mins;
      }
      await db.collection("support_tickets").updateOne(
        { ticket_number: t.ticket_number },
        {
          $set: setUpd,
          $push: { replies: { at: nowIso, by: req.staff.email, message } },
        }
      );
      if (emailService && t.email) {
        const msg = emailService.supportTicketEmailHtml(t, message);
        await emailService.safeSendEmail({
          to: t.email,
          subject: msg.subject,
          html: msg.html,
          idempotencyKey: `tktreply:${t.ticket_number}:${Date.now()}`,
        });
      }
      await studioSec.audit("ticket.replied", { actor: req.staff, req, targetType: "ticket", targetId: t.ticket_number });
      return res.json({ status: "ok" });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/studio/grievances", studioSec.requirePerm("grievances.manage"), async (req, res, next) => {
    try {
      const q = {};
      if (req.query.status) q.status = String(req.query.status);
      if (req.query.q) {
        const rx = { $regex: escapeRegex(req.query.q), $options: "i" };
        q.$or = [{ number: rx }, { complainant_name: rx }, { complainant_email: rx }, { order_number: rx }];
      }
      const page = Math.max(1, Number(req.query.page || 1));
      const size = Math.min(100, Math.max(5, Number(req.query.page_size || 20)));
      const total = await db.collection("grievances").countDocuments(q);
      const rawItems = await db
        .collection("grievances")
        .find(q, { projection: { _id: 0 } })
        .sort({ created_at: -1 })
        .skip((page - 1) * size)
        .limit(size)
        .toArray();
      const nowMs = Date.now();
      const items = rawItems.map((g) => ({
        ...g,
        ack_overdue: g.status === "RECEIVED" && Boolean(g.ack_due_at && new Date(g.ack_due_at).getTime() < nowMs),
        resolution_overdue:
          !["RESOLVED", "CLOSED"].includes(g.status) && Boolean(g.resolve_due_at && new Date(g.resolve_due_at).getTime() < nowMs),
      }));
      const counts = {};
      for (const s of G_STATUSES) counts[s] = await db.collection("grievances").countDocuments({ status: s });
      res.json({ items, total, counts });
    } catch (err) {
      next(err);
    }
  });

  router.post("/studio/grievances", studioSec.requirePerm("grievances.manage"), async (req, res, next) => {
    try {
      const b = req.body || {};
      const now = new Date();
      const count = await db.collection("grievances").countDocuments({});
      const g = {
        id: crypto.randomUUID(),
        number: `GR${now.toISOString().slice(2, 10).replace(/-/g, "")}${String(count + 1).padStart(4, "0")}`,
        complainant_name: String(b.complainant_name || "").trim(),
        complainant_email: String(b.complainant_email || "").trim().toLowerCase(),
        channel: String(b.channel || "EMAIL"),
        category: String(b.category || "OTHER"),
        description: String(b.description || "").trim(),
        order_number: b.order_number || null,
        ticket_number: b.ticket_number || null,
        status: "RECEIVED",
        created_at: now.toISOString(),
        updated_at: now.toISOString(),
        ack_due_at: new Date(now.getTime() + 48 * 3600 * 1000).toISOString(),
        resolve_due_at: new Date(now.getTime() + 30 * 86400 * 1000).toISOString(),
        created_by: req.staff.email,
        history: [{ status: "RECEIVED", at: now.toISOString(), by: req.staff.email, note: "Logged" }],
      };
      if (g.complainant_name.length < 2 || g.description.length < 10) {
        return res.status(400).json({ detail: "Valid complainant name and description (>=10 chars) required." });
      }
      await db.collection("grievances").insertOne(g);
      await studioSec.audit("grievance.created", { actor: req.staff, req, targetType: "grievance", targetId: g.number });
      return res.json({ grievance: g });
    } catch (err) {
      return next(err);
    }
  });

  router.patch("/studio/grievances/:gid", studioSec.requirePerm("grievances.manage"), async (req, res, next) => {
    try {
      const g = await db.collection("grievances").findOne({ id: req.params.gid }, { projection: { _id: 0 } });
      if (!g) return res.status(404).json({ detail: "Grievance not found." });
      const b = req.body || {};
      const nowIso = new Date().toISOString();
      const upd = { updated_at: nowIso };
      if (b.status) {
        if (!G_STATUSES.includes(b.status)) return res.status(400).json({ detail: "Invalid status." });
        if (b.status === "RESOLVED" && !String(b.resolution || g.resolution || "").trim()) {
          return res.status(400).json({ detail: "Record resolution before marking RESOLVED." });
        }
        upd.status = b.status;
      }
      if (b.resolution) upd.resolution = String(b.resolution).trim();
      await db.collection("grievances").updateOne(
        { id: g.id },
        {
          $set: upd,
          $push: { history: { status: upd.status || g.status, at: nowIso, by: req.staff.email, note: String(b.note || "") } },
        }
      );
      const fresh = await db.collection("grievances").findOne({ id: g.id }, { projection: { _id: 0 } });
      await studioSec.audit("grievance.updated", { actor: req.staff, req, targetType: "grievance", targetId: g.number, after: upd });
      return res.json({ grievance: fresh });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/admin/reviews", studioSec.requirePerm("reviews.manage"), async (_req, res, next) => {
    try {
      const reviews = await db.collection("reviews").find({}, { projection: { _id: 0 } }).sort({ created_at: -1 }).limit(200).toArray();
      res.json({ reviews });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/admin/reviews/:id", studioSec.requirePerm("reviews.manage"), async (req, res, next) => {
    try {
      const rev = await db.collection("reviews").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!rev) return res.status(404).json({ detail: "Review not found." });
      await db.collection("reviews").deleteOne({ id: rev.id });
      const left = await db.collection("reviews").find({ product_slug: rev.product_slug }, { projection: { rating: 1 } }).toArray();
      const ratingCount = left.length;
      const avgRating = ratingCount ? Math.round((left.reduce((s, r) => s + Number(r.rating || 0), 0) / ratingCount) * 10) / 10 : 0;
      await db.collection("products").updateOne({ slug: rev.product_slug }, { $set: { rating: avgRating, rating_count: ratingCount } });
      await studioSec.audit("review.deleted", { actor: req.staff, req, targetType: "review", targetId: rev.id });
      return res.json({ status: "ok" });
    } catch (err) {
      return next(err);
    }
  });

  const AI_GUARDRAILS = [
    "Payment, refund, damaged, incorrect-item, and food-quality complaints are always routed to a human agent.",
    "Order lookups and cancellations require verified customer identity on the server.",
    "Product answers come strictly from published AaharNest catalogue records; medical claims are prohibited.",
  ];

  router.get("/studio/chats", studioSec.requirePerm("chatbot.manage"), async (req, res, next) => {
    try {
      const q = {};
      if (req.query.q) {
        const rx = { $regex: escapeRegex(req.query.q), $options: "i" };
        q.$or = [{ "customer.name": rx }, { "customer.email": rx }];
      }
      const page = Math.max(1, Number(req.query.page || 1));
      const size = Math.min(100, Math.max(5, Number(req.query.page_size || 20)));
      const total = await db.collection("chat_sessions").countDocuments(q);
      const items = await db
        .collection("chat_sessions")
        .find(q, { projection: { _id: 0 } })
        .sort({ updated_at: -1 })
        .skip((page - 1) * size)
        .limit(size)
        .toArray();
      const totalChats = await db.collection("chat_sessions").countDocuments({});
      const ticketsFromAi = await db.collection("support_tickets").countDocuments({ source: { $in: ["ai_chat", "chatbot"] } });
      const escalated = await db.collection("support_tickets").countDocuments({ escalated: true });
      res.json({
        items,
        total,
        stats: {
          chats: totalChats,
          tickets_from_ai: ticketsFromAi,
          escalated,
        },
        guardrails: AI_GUARDRAILS,
        escalation_enabled: false,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/chats/:id", studioSec.requirePerm("chatbot.manage"), async (req, res, next) => {
    try {
      const chat = await db.collection("chat_sessions").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!chat) return res.status(404).json({ detail: "Conversation not found." });
      const messages = await db.collection("chat_messages").find({ chat_id: chat.id }, { projection: { _id: 0 } }).sort({ at: 1 }).toArray();
      const tickets = await db
        .collection("support_tickets")
        .find({ chat_id: chat.id }, { projection: { _id: 0, ticket_number: 1, status: 1 } })
        .toArray();
      return res.json({ chat, messages, tickets, escalation_enabled: false });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/studio/trust-marks", studioSec.requirePerm("documents.manage", "legal.manage"), async (_req, res, next) => {
    try {
      const doc = (await db.collection("app_config").findOne({ key: "trust_marks" }, { projection: { _id: 0 } })) || {};
      res.json({ marks: doc.value || {} });
    } catch (err) {
      next(err);
    }
  });

  router.put("/studio/trust-marks/:key", studioSec.requirePerm("documents.manage", "legal.manage"), async (req, res, next) => {
    try {
      const k = String(req.params.key || "").trim();
      if (!["fssai", "iso22000", "iso9001"].includes(k)) {
        return res.status(400).json({ detail: "Unknown trust mark key." });
      }
      const num = String(req.body?.number || "").trim();
      if (k === "fssai" && num && !/^\d{14}$/.test(num)) {
        return res.status(400).json({ detail: "An FSSAI licence number has exactly 14 digits." });
      }
      const doc = (await db.collection("app_config").findOne({ key: "trust_marks" }, { projection: { _id: 0 } })) || {};
      const nextVal = { ...(doc.value || {}), [k]: { ...(doc.value?.[k] || {}), ...req.body, number: num } };
      await db.collection("app_config").updateOne({ key: "trust_marks" }, { $set: { key: "trust_marks", value: nextVal } }, { upsert: true });
      await studioSec.audit("trust_mark.updated", { actor: req.staff, req, targetId: k });
      return res.json({ marks: nextVal });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/studio/faqs", studioSec.requirePerm("content.manage"), async (_req, res, next) => {
    try {
      const items = await db.collection("faqs").find({ deleted: { $ne: true } }, { projection: { _id: 0 } }).sort({ order: 1 }).toArray();
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/legal", studioSec.requirePerm("legal.manage"), async (_req, res, next) => {
    try {
      const items = await db.collection("legal_pages").find({}, { projection: { _id: 0 } }).toArray();
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/campaigns", studioSec.requirePerm("content.manage"), async (_req, res, next) => {
    try {
      const campaigns = await db.collection("campaigns").find({}, { projection: { _id: 0 } }).toArray();
      res.json({ campaigns });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createStudioCareRouter,
};
