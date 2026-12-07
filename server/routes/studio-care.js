const crypto = require("crypto");
const express = require("express");
const { presentProduct, lowStock } = require("../catalog-logic");
const { staffHasPerm } = require("../security/studio-auth");
const { ticketViewForStaff, chatViewForStaff } = require("../security/studio-redact");
const {
  parseStudioBody,
  ticketPatchSchema,
  ticketReplySchema,
  chatEscalateSchema,
  chatEscalationPatchSchema,
} = require("../validators/studio-schemas");

const TICKET_STATUSES = ["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER", "RESOLVED", "CLOSED"];
const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"];
const ESCALATION_STATUSES = ["NONE", "ESCALATED", "IN_REVIEW", "RESOLVED"];
const G_STATUSES = ["RECEIVED", "ACKNOWLEDGED", "UNDER_REVIEW", "RESOLVED", "CLOSED"];

function escapeRegex(s) {
  return String(s || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function createStudioCareRouter({ client, db, studioSec, emailService, supportsTransactions }) {
  const router = express.Router();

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

  /**
   * Resolves a staff assignee for support/escalation routes, rejecting inactive
   * accounts and staff without support.manage or super_admin authorization.
   */
  async function resolveAuthorizedSupportAssignee(rawStaffId) {
    const id = String(rawStaffId || "").trim();
    if (!id) return null;
    const candidate = await db
      .collection("staff")
      .findOne({ id }, { projection: { _id: 0, id: 1, name: 1, email: 1, status: 1, roles: 1 } });
    if (!candidate || candidate.status !== "ACTIVE") {
      const err = new Error("Selected staff assignee was not found or is inactive.");
      err.statusCode = 400;
      throw err;
    }
    const isSuperAdmin = Array.isArray(candidate.roles) && candidate.roles.includes("super_admin");
    if (!isSuperAdmin && !staffHasPerm(candidate, "support.manage")) {
      const err = new Error("Selected staff member is not authorized for support assignment.");
      err.statusCode = 403;
      throw err;
    }
    return candidate;
  }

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
      const hasCust = staffHasPerm(req.staff, "customers.view");
      const q = {};
      if (req.query.status) q.status = String(req.query.status);
      if (req.query.priority) q.priority = String(req.query.priority);
      if (req.query.assignee === "me") q.assigned_to = req.staff.id;
      else if (req.query.assignee === "unassigned") q.assigned_to = { $in: [null, ""] };
      if (req.query.q) {
        const rx = { $regex: escapeRegex(req.query.q), $options: "i" };
        q.$or = [
          { ticket_number: rx },
          ...(hasCust ? [{ email: rx }] : []),
          { customer_name: rx },
          { name: rx },
          { summary: rx },
        ];
      }
      const page = Math.max(1, Number(req.query.page || 1));
      const size = Math.min(100, Math.max(5, Number(req.query.page_size || 20)));
      const total = await db.collection("support_tickets").countDocuments(q);
      const rawItems = await db
        .collection("support_tickets")
        .find(q, { projection: { _id: 0 } })
        .sort({ created_at: -1 })
        .skip((page - 1) * size)
        .limit(size)
        .toArray();
      const items = rawItems.map((t) => ticketViewForStaff(t, hasCust));
      const counts = {};
      for (const s of TICKET_STATUSES) counts[s] = await db.collection("support_tickets").countDocuments({ status: s });
      const assignees = await db
        .collection("staff")
        .find({ status: "ACTIVE", roles: { $in: ["super_admin", "customer_support"] } }, { projection: { _id: 0, id: 1, name: 1, email: 1 } })
        .sort({ name: 1 })
        .toArray();
      res.json({ items, total, counts, assignees, pii_masked: !hasCust });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/tickets/:number", studioSec.requirePerm("support.manage"), async (req, res, next) => {
    try {
      const hasCust = staffHasPerm(req.staff, "customers.view");
      const t = await db.collection("support_tickets").findOne({ ticket_number: req.params.number.toUpperCase() }, { projection: { _id: 0 } });
      if (!t) return res.status(404).json({ detail: "Ticket not found." });
      const refunds = await db.collection("refunds").find({ ticket_number: t.ticket_number }, { projection: { _id: 0 } }).toArray();
      return res.json({ ticket: ticketViewForStaff(t, hasCust), refunds, pii_masked: !hasCust });
    } catch (err) {
      return next(err);
    }
  });

  router.patch("/studio/tickets/:number", studioSec.requirePerm("support.manage"), async (req, res, next) => {
    try {
      const hasCust = staffHasPerm(req.staff, "customers.view");
      const t = await db.collection("support_tickets").findOne({ ticket_number: req.params.number.toUpperCase() }, { projection: { _id: 0 } });
      if (!t) return res.status(404).json({ detail: "Ticket not found." });
      const b = parseStudioBody(ticketPatchSchema, req.body);
      const nowIso = new Date().toISOString();
      const upd = { updated_at: nowIso };
      if (b.status && TICKET_STATUSES.includes(b.status)) {
        upd.status = b.status;
        if (["RESOLVED", "CLOSED"].includes(b.status) && !t.resolved_at) upd.resolved_at = nowIso;
      }
      if (b.priority && PRIORITIES.includes(b.priority)) upd.priority = b.priority;
      if (b.assigned_to !== undefined) {
        if (!b.assigned_to) {
          upd.assigned_to = null;
          upd.assigned_to_email = null;
        } else {
          const assignee = await db.collection("staff").findOne(
            { id: String(b.assigned_to), status: "ACTIVE" },
            { projection: { _id: 0, id: 1, email: 1, name: 1 } }
          );
          if (!assignee) return res.status(400).json({ detail: "Assignee staff account not found." });
          upd.assigned_to = assignee.id;
          upd.assigned_to_email = assignee.email;
        }
      }
      if (b.escalation_status && ESCALATION_STATUSES.includes(b.escalation_status)) {
        upd.escalation_status = b.escalation_status;
      }
      if (b.escalated !== undefined) {
        upd.escalated = Boolean(b.escalated);
        if (b.escalated) {
          upd.priority = upd.priority || "URGENT";
          upd.escalation_status = upd.escalation_status || "ESCALATED";
        }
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
      return res.json({ ticket: ticketViewForStaff(fresh, hasCust) });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/admin/tickets/:number/reply", studioSec.requirePerm("support.manage"), async (req, res, next) => {
    try {
      const t = await db.collection("support_tickets").findOne({ ticket_number: req.params.number.toUpperCase() }, { projection: { _id: 0 } });
      if (!t) return res.status(404).json({ detail: "Ticket not found." });
      const { message, status: requestedStatus } = parseStudioBody(ticketReplySchema, req.body);
      const nowIso = new Date().toISOString();
      const nextStatus = TICKET_STATUSES.includes(requestedStatus) ? requestedStatus : "IN_PROGRESS";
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
      const hasCust = staffHasPerm(req.staff, "customers.view");
      const q = {};
      if (req.query.q) {
        const rx = { $regex: escapeRegex(req.query.q), $options: "i" };
        q.$or = [
          { "customer.name": rx },
          ...(hasCust ? [{ "customer.email": rx }] : []),
          { id: rx },
        ];
      }
      const page = Math.max(1, Number(req.query.page || 1));
      const size = Math.min(100, Math.max(5, Number(req.query.page_size || 20)));
      const total = await db.collection("chat_sessions").countDocuments(q);
      const rawItems = await db
        .collection("chat_sessions")
        .find(q, { projection: { _id: 0, capability_hash: 0 } })
        .sort({ updated_at: -1 })
        .skip((page - 1) * size)
        .limit(size)
        .toArray();
      const items = [];
      for (const r of rawItems) {
        const message_count = await db.collection("chat_messages").countDocuments({ chat_id: r.id });
        const ticket_count = await db.collection("support_tickets").countDocuments({ chat_id: r.id });
        items.push({ ...chatViewForStaff(r, hasCust), message_count, ticket_count });
      }
      const totalChats = await db.collection("chat_sessions").countDocuments({});
      const ticketsFromAi = await db
        .collection("support_tickets")
        .countDocuments({ $or: [{ source: { $in: ["ai_chat", "chatbot", "AI_CHAT", "AI_CHAT_ESCALATED"] } }, { chat_id: { $ne: null } }] });
      const escalated = await db.collection("support_tickets").countDocuments({ escalated: true });
      res.json({
        items,
        total,
        pii_masked: !hasCust,
        stats: {
          chats: totalChats,
          tickets_from_ai: ticketsFromAi,
          escalated,
        },
        guardrails: AI_GUARDRAILS,
        escalation_enabled: true,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/chats/:id", studioSec.requirePerm("chatbot.manage"), async (req, res, next) => {
    try {
      const hasCust = staffHasPerm(req.staff, "customers.view");
      const chat = await db.collection("chat_sessions").findOne({ id: req.params.id }, { projection: { _id: 0, capability_hash: 0 } });
      if (!chat) return res.status(404).json({ detail: "Conversation not found." });
      const messages = await db.collection("chat_messages").find({ chat_id: chat.id }, { projection: { _id: 0 } }).sort({ at: 1 }).toArray();
      const tickets = await db
        .collection("support_tickets")
        .find({ chat_id: chat.id }, { projection: { _id: 0, ticket_number: 1, status: 1, priority: 1, escalated: 1, escalation_status: 1, assigned_to: 1, assigned_to_email: 1 } })
        .toArray();
      const assignees = await db
        .collection("staff")
        .find({ status: "ACTIVE", roles: { $in: ["super_admin", "customer_support"] } }, { projection: { _id: 0, id: 1, name: 1, email: 1 } })
        .sort({ name: 1 })
        .toArray();
      return res.json({ chat: chatViewForStaff(chat, hasCust), messages, tickets, assignees, escalation_enabled: true, pii_masked: !hasCust });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/chats/:id/escalate", studioSec.requirePerm("chatbot.manage"), async (req, res, next) => {
    try {
      const hasCust = staffHasPerm(req.staff, "customers.view");
      const chat = await db.collection("chat_sessions").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!chat) return res.status(404).json({ detail: "Conversation not found." });

      const b = parseStudioBody(chatEscalateSchema, req.body);
      const summary = b.summary;
      const intent = String(b.intent || "OTHER").trim().slice(0, 40) || "OTHER";
      const priority = PRIORITIES.includes(b.priority) ? b.priority : "HIGH";

      const assignee = b.assigned_to ? await resolveAuthorizedSupportAssignee(b.assigned_to) : null;

      const msgs = await db.collection("chat_messages").find({ chat_id: chat.id }, { projection: { _id: 0 } }).sort({ at: 1 }).limit(500).toArray();
      const transcript = msgs.map((m) => ({ role: m.role, text: m.text, at: m.at }));
      const nowIso = new Date().toISOString();

      let ticketDoc;
      const requestedTkt = b.ticket_number ? String(b.ticket_number).trim().toUpperCase() : "";

      await withTx(async (session) => {
        const opts = session ? { session } : {};
        if (requestedTkt) {
          const existing = await db.collection("support_tickets").findOne({ ticket_number: requestedTkt }, { projection: { _id: 0 }, ...(session ? { session } : {}) });
          if (!existing) {
            const err = new Error("Linked support ticket not found.");
            err.statusCode = 404;
            throw err;
          }
          const upd = {
            chat_id: chat.id,
            escalated: true,
            escalation_status: "ESCALATED",
            priority,
            summary: existing.summary || summary,
            transcript,
            updated_at: nowIso,
            ...(assignee ? { assigned_to: assignee.id, assigned_to_email: assignee.email } : {}),
          };
          await db.collection("support_tickets").updateOne(
            { ticket_number: requestedTkt },
            {
              $set: upd,
              $push: { notes: { at: nowIso, by: req.staff.email, note: `Escalated from chat: ${summary}`, internal: true } },
            },
            opts
          );
          ticketDoc = await db.collection("support_tickets").findOne({ ticket_number: requestedTkt }, { projection: { _id: 0 }, ...(session ? { session } : {}) });
        } else {
          const ticketNumber = `TKT-${nowIso.slice(2, 10).replace(/-/g, "")}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
          ticketDoc = {
            id: crypto.randomUUID(),
            ticket_number: ticketNumber,
            chat_id: chat.id,
            source: "AI_CHAT_ESCALATED",
            category: intent,
            intent,
            email: chat.customer?.email || null,
            name: chat.customer?.name || "Customer",
            customer_name: chat.customer?.name || "Customer",
            order_numbers: chat.order_numbers || [],
            status: "OPEN",
            priority,
            escalated: true,
            escalation_status: "ESCALATED",
            assigned_to: assignee?.id || null,
            assigned_to_email: assignee?.email || null,
            summary,
            transcript,
            notes: [{ at: nowIso, by: req.staff.email, note: "Escalated from chatbot transcript", internal: true }],
            created_at: nowIso,
            updated_at: nowIso,
          };
          await db.collection("support_tickets").insertOne({ ...ticketDoc }, opts);
        }

        await db.collection("chat_sessions").updateOne(
          { id: chat.id },
          {
            $set: {
              escalated: true,
              escalation_status: "ESCALATED",
              assigned_to: assignee?.id || chat.assigned_to || null,
              assigned_to_email: assignee?.email || chat.assigned_to_email || null,
              updated_at: nowIso,
            },
            $addToSet: { ticket_numbers: ticketDoc.ticket_number },
          },
          opts
        );
      });

      await studioSec.audit("chat.escalated", {
        actor: req.staff,
        req,
        targetType: "ticket",
        targetId: ticketDoc.ticket_number,
        after: { chat_id: chat.id, escalation_status: "ESCALATED", assigned_to: assignee?.email || null },
      });

      const updatedChat = await db.collection("chat_sessions").findOne({ id: chat.id }, { projection: { _id: 0, capability_hash: 0 } });
      return res.json({
        ticket_number: ticketDoc.ticket_number,
        ticket: ticketViewForStaff(ticketDoc, hasCust),
        chat: chatViewForStaff(updatedChat, hasCust),
      });
    } catch (err) {
      if (err.statusCode) return res.status(err.statusCode).json({ detail: err.message });
      return next(err);
    }
  });

  router.patch("/studio/chats/:id/escalation", studioSec.requirePerm("chatbot.manage"), async (req, res, next) => {
    try {
      const hasCust = staffHasPerm(req.staff, "customers.view");
      const chat = await db.collection("chat_sessions").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!chat) return res.status(404).json({ detail: "Conversation not found." });
      const b = parseStudioBody(chatEscalationPatchSchema, req.body);
      const nowIso = new Date().toISOString();
      const upd = { updated_at: nowIso };
      if (b.escalation_status) {
        if (!ESCALATION_STATUSES.includes(b.escalation_status)) {
          return res.status(400).json({ detail: "Invalid escalation status." });
        }
        upd.escalation_status = b.escalation_status;
        upd.escalated = b.escalation_status !== "NONE" && b.escalation_status !== "RESOLVED";
      }
      if (b.assigned_to !== undefined) {
        if (!b.assigned_to) {
          upd.assigned_to = null;
          upd.assigned_to_email = null;
        } else {
          const staffDoc = await resolveAuthorizedSupportAssignee(b.assigned_to);
          upd.assigned_to = staffDoc.id;
          upd.assigned_to_email = staffDoc.email;
        }
      }
      await db.collection("chat_sessions").updateOne({ id: chat.id }, { $set: upd });
      await studioSec.audit("chat.escalation_updated", {
        actor: req.staff,
        req,
        targetType: "chat",
        targetId: chat.id,
        after: upd,
      });
      const fresh = await db.collection("chat_sessions").findOne({ id: chat.id }, { projection: { _id: 0, capability_hash: 0 } });
      return res.json({ chat: chatViewForStaff(fresh, hasCust) });
    } catch (err) {
      if (err.statusCode) return res.status(err.statusCode).json({ detail: err.message });
      return next(err);
    }
  });

  return router;
}

module.exports = {
  createStudioCareRouter,
};
