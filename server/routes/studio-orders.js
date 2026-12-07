const crypto = require("crypto");
const express = require("express");
const { staffHasPerm, ROLES } = require("../security/studio-auth");
const { maskEmail, maskPhone, coinCustomerViewForStaff } = require("../security/studio-redact");
const {
  parseStudioBody,
  shipmentUpdateSchema,
  coinsConfigSchema,
  coinsAdjustSchema,
  mobileResetSchema,
  refundCreateSchema,
  refundActionSchema,
} = require("../validators/studio-schemas");
const { toPaise, PaymentGatewayError } = require("../services/razorpay-service");

const ADMIN_ORDER_STATUSES = [
  "PLACED",
  "CONFIRMED",
  "PROCESSING",
  "PACKED",
  "SHIPPED",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
];
const REFUND_TYPES = new Set(["REFUND", "RETURN", "CANCELLATION"]);
const REFUND_REASONS = new Set(["DAMAGED", "MISSING_ITEM", "INCORRECT_ITEM", "FOOD_QUALITY", "PAYMENT_ISSUE", "CANCELLED", "OTHER"]);
const OPEN_REFUND_STATUSES = ["REQUESTED", "VERIFIED", "APPROVED", "INITIATING", "PROCESSING"];

const { makeRefundDoc } = require("../services/checkout-service");

function normalizeRefund(r) {
  if (!r) return r;
  const method = r.method || (r.payment_method === "razorpay" && Boolean(r.razorpay_payment_id) ? "RAZORPAY" : "MANUAL_PAYOUT");
  return {
    ...r,
    method,
    history: Array.isArray(r.history) ? r.history : [],
  };
}

function escapeRegex(s) {
  return String(s || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function csvCell(v) {
  let s = String(v ?? "");
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function orderViewForStaff(order, hasCustomerPerm, email = "") {
  const addr = { ...(order.address || {}) };
  const normalizedAddr = {
    ...addr,
    name: addr.name || addr.full_name || "",
    line1: addr.line1 || addr.address || "",
    line2: addr.line2 || addr.apartment || "",
  };
  return {
    ...order,
    address: hasCustomerPerm
      ? normalizedAddr
      : {
          name: normalizedAddr.name,
          city: normalizedAddr.city,
          state: normalizedAddr.state,
          pincode: normalizedAddr.pincode,
          mobile: maskPhone(normalizedAddr.mobile),
        },
    customer_email: hasCustomerPerm ? email : maskEmail(email),
    pii_masked: !hasCustomerPerm,
  };
}

function createStudioOrdersRouter({
  client,
  db,
  config,
  studioSec,
  loyaltyService,
  razorpayService,
  emailService,
  invoiceService,
  supportsTransactions,
}) {
  const router = express.Router();
  const dualThreshold = Number(config?.studio?.refundDualApprovalThreshold || 0);

  async function notifyOrderCustomer(order, builderFn, prefix) {
    if (!emailService || !order?.user_id) return;
    const u = await db.collection("users").findOne({ id: order.user_id }, { projection: { _id: 0, email: 1 } });
    if (!u?.email) return;
    const msg = builderFn(order);
    await emailService.safeSendEmail({
      to: u.email,
      subject: msg.subject,
      html: msg.html,
      idempotencyKey: `${prefix}:${order.order_number}:${Date.now()}`,
    });
  }

  // ---------------- ORDERS LIST / EXPORT / DETAIL ----------------
  router.get("/studio/orders", studioSec.requirePerm("orders.view"), async (req, res, next) => {
    try {
      const q = {};
      if (req.query.status) q.status = String(req.query.status);
      if (req.query.payment_status) q.payment_status = String(req.query.payment_status);
      const hasCust = staffHasPerm(req.staff, "customers.view");
      if (req.query.q) {
        const rx = { $regex: escapeRegex(req.query.q), $options: "i" };
        let userIds = [];
        if (hasCust) {
          userIds = (await db.collection("users").find({ email: rx }, { projection: { _id: 0, id: 1 } }).limit(50).toArray()).map((u) => u.id);
        }
        q.$or = [{ order_number: rx }, ...(userIds.length ? [{ user_id: { $in: userIds } }] : [])];
      }
      const page = Math.max(1, Number(req.query.page || 1));
      const size = Math.min(100, Math.max(5, Number(req.query.page_size || 20)));
      const total = await db.collection("orders").countDocuments(q);
      const rows = await db
        .collection("orders")
        .find(q, { projection: { _id: 0 } })
        .sort({ created_at: -1 })
        .skip((page - 1) * size)
        .limit(size)
        .toArray();
      const userIds = Array.from(new Set(rows.map((r) => r.user_id).filter(Boolean)));
      const users = userIds.length
        ? await db.collection("users").find({ id: { $in: userIds } }, { projection: { _id: 0, id: 1, email: 1 } }).toArray()
        : [];
      const emailMap = new Map(users.map((u) => [u.id, u.email]));
      res.json({
        items: rows.map((r) => orderViewForStaff(r, hasCust, emailMap.get(r.user_id) || "")),
        total,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/orders/export.csv", studioSec.requirePerm("orders.view"), async (req, res, next) => {
    try {
      if (!staffHasPerm(req.staff, "customers.view")) {
        return res.status(403).json({ detail: "You don't have permission for this action." });
      }
      const rows = await db.collection("orders").find({}, { projection: { _id: 0 } }).sort({ created_at: -1 }).toArray();
      const lines = [
        ["order_number", "created_at", "status", "payment_method", "payment_status", "grand_total", "carrier", "tracking_number", "city", "state", "pincode"].join(","),
        ...rows.map((o) =>
          [
            o.order_number,
            o.created_at,
            o.status,
            o.payment_method,
            o.payment_status,
            o.grand_total,
            o.shipment?.carrier || "",
            o.shipment?.tracking_number || "",
            o.address?.city || "",
            o.address?.state || "",
            o.address?.pincode || "",
          ]
            .map(csvCell)
            .join(",")
        ),
      ];
      await studioSec.audit("data.export", {
        actor: req.staff,
        req,
        targetType: "orders",
        meta: { rows: rows.length, format: "csv" },
      });
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="orders.csv"');
      return res.send(lines.join("\n"));
    } catch (err) {
      return next(err);
    }
  });

  router.get("/studio/orders/:orderNumber", studioSec.requirePerm("orders.view", "refunds.view"), async (req, res, next) => {
    try {
      const order = await db.collection("orders").findOne({ order_number: req.params.orderNumber }, { projection: { _id: 0 } });
      if (!order) return res.status(404).json({ detail: "Order not found" });
      const u = await db.collection("users").findOne({ id: order.user_id }, { projection: { _id: 0, email: 1 } });
      const refunds = await db.collection("refunds").find({ order_number: order.order_number }, { projection: { _id: 0 } }).sort({ created_at: -1 }).limit(50).toArray();
      const tickets = await db.collection("support_tickets").find({ order_numbers: order.order_number }, { projection: { _id: 0, ticket_number: 1, status: 1, category: 1 } }).limit(20).toArray();
      const hasCust = staffHasPerm(req.staff, "customers.view");
      return res.json({
        order: orderViewForStaff(order, hasCust, u?.email || ""),
        refunds: refunds.map(normalizeRefund),
        tickets,
      });
    } catch (err) {
      return next(err);
    }
  });

  // ---------------- MANUAL COURIER AWB & EXTENSIBLE SHIPMENT ----------------
  router.put("/studio/orders/:orderNumber/shipment", studioSec.requirePerm("orders.manage"), async (req, res, next) => {
    try {
      const order = await db
        .collection("orders")
        .findOne({ order_number: req.params.orderNumber }, { projection: { _id: 0, shipment: 1, status: 1, order_number: 1, user_id: 1 } });
      if (!order) return res.status(404).json({ detail: "Order not found" });
      if (order.status === "PENDING_PAYMENT") {
        return res.status(409).json({ detail: "This order is awaiting online payment and cannot be shipped yet." });
      }
      const b = parseStudioBody(shipmentUpdateSchema, req.body);
      const nowIso = new Date().toISOString();
      const shipment = {
        ...(order.shipment || {}),
        provider: String(b.provider || order.shipment?.provider || "manual").trim(),
        ...(b.carrier !== undefined ? { carrier: b.carrier } : {}),
        ...(b.tracking_number !== undefined ? { tracking_number: b.tracking_number } : {}),
        ...(b.tracking_url !== undefined ? { tracking_url: b.tracking_url || "" } : {}),
        ...(b.note !== undefined ? { note: b.note } : {}),
        updated_at: nowIso,
        updated_by: req.staff.email,
      };
      await db.collection("orders").updateOne(
        { order_number: order.order_number },
        { $set: { shipment, updated_at: nowIso } }
      );
      await studioSec.audit("order.shipment_updated", {
        actor: req.staff,
        req,
        targetType: "order",
        targetId: order.order_number,
        before: order.shipment || null,
        after: shipment,
      });
      return res.json({ shipment });
    } catch (err) {
      return next(err);
    }
  });

  // ---------------- ORDER STATUS TRANSITIONS ----------------
  router.put("/admin/orders/:orderNumber/status", studioSec.requirePerm("orders.manage"), async (req, res, next) => {
    try {
      const nextStatus = String(req.body?.status || "").trim().toUpperCase();
      if (!ADMIN_ORDER_STATUSES.includes(nextStatus)) {
        return res.status(400).json({ detail: "Invalid order status." });
      }
      const order = await db.collection("orders").findOne({ order_number: req.params.orderNumber }, { projection: { _id: 0 } });
      if (!order) return res.status(404).json({ detail: "Order not found" });
      if (["CANCELLED", "REFUNDED"].includes(order.status)) {
        return res.status(409).json({ detail: `Cannot change status of a ${order.status} order.` });
      }
      if (order.status === "PENDING_PAYMENT" && nextStatus !== "CANCELLED") {
        return res.status(409).json({ detail: "Order is awaiting online payment before confirmation." });
      }

      const ts = new Date().toISOString();
      let updatedOrder = null;

      if (supportsTransactions() && ["CANCELLED", "DELIVERED"].includes(nextStatus)) {
        const session = client.startSession();
        try {
          await session.withTransaction(async () => {
            updatedOrder = await db.collection("orders").findOneAndUpdate(
              { order_number: order.order_number },
              {
                $set: {
                  status: nextStatus,
                  updated_at: ts,
                  ...(nextStatus === "CANCELLED" ? { cancel_reason: "Cancelled by staff", cancelled_by: req.staff.email } : {}),
                },
                $push: {
                  status_history: { status: nextStatus, at: ts, by: req.staff.email },
                },
              },
              { projection: { _id: 0 }, returnDocument: "after", session }
            );
            if (nextStatus === "CANCELLED") {
              await restoreStockInSession(db, order, ts, session);
              await loyaltyService.onOrderCancelledInSession(order, { reason: "Cancelled by staff", actor: req.staff.email }, session);
              if (order.payment_method === "razorpay" && ["PAID", "PARTIALLY_REFUNDED"].includes(order.payment_status)) {
                const refDoc = makeRefundDoc(order, {
                  amount: order.grand_total,
                  type: "CANCELLATION",
                  reason: "CANCELLED",
                  description: `Admin cancellation by ${req.staff.email}`,
                  source: "admin_cancel",
                });
                await db.collection("refunds").insertOne(refDoc, { session });
                await db.collection("orders").updateOne(
                  { order_number: order.order_number },
                  { $set: { needs_refund: true, refund_status: "REQUESTED", updated_at: ts } },
                  { session }
                );
              }
            } else if (nextStatus === "DELIVERED") {
              await loyaltyService.onOrderDeliveredInSession(order, { actor: req.staff.email }, session);
            }
          });
        } finally {
          await session.endSession();
        }
      } else {
        updatedOrder = await db.collection("orders").findOneAndUpdate(
          { order_number: order.order_number },
          {
            $set: { status: nextStatus, updated_at: ts },
            $push: { status_history: { status: nextStatus, at: ts, by: req.staff.email } },
          },
          { projection: { _id: 0 }, returnDocument: "after" }
        );
      }

      await studioSec.audit("order.status_changed", {
        actor: req.staff,
        req,
        targetType: "order",
        targetId: order.order_number,
        before: { status: order.status },
        after: { status: nextStatus },
      });

      await notifyOrderCustomer(
        updatedOrder,
        (o) => emailService.orderStatusEmailHtml(o, nextStatus, { shipment: o.shipment }),
        `status-${nextStatus}`
      );
      return res.json({ order: updatedOrder });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/admin/orders/:orderNumber/invoice", studioSec.requirePerm("orders.view"), async (req, res, next) => {
    try {
      const order = await db.collection("orders").findOne({ order_number: req.params.orderNumber }, { projection: { _id: 0 } });
      if (!order) return res.status(404).json({ detail: "Order not found" });
      if (!invoiceService.isOrderInvoiceable(order)) {
        return res.status(409).json({ detail: "The invoice is issued once the payment is received." });
      }
      const user = await db.collection("users").findOne({ id: order.user_id }, { projection: { _id: 0, display_name: 1, email: 1 } });
      const { invoiceNo, pdfBuffer } = await invoiceService.generateInvoicePdf(order, user);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${invoiceNo}.pdf"`);
      return res.send(pdfBuffer);
    } catch (err) {
      return next(err);
    }
  });

  // ---------------- REFUNDS LIFECYCLE ----------------
  async function finalizeRefundCompleted(refund, actorEmail) {
    const order = await db.collection("orders").findOne({ order_number: refund.order_number }, { projection: { _id: 0 } });
    if (!order) return;
    const completedRows = await db
      .collection("refunds")
      .find({ order_number: order.order_number, status: "COMPLETED" }, { projection: { _id: 0, amount: 1 } })
      .toArray();
    const refundedSum = completedRows.reduce((s, r) => s + Number(r.amount || 0), 0);
    const fullRefund = refundedSum >= Number(order.grand_total || 0);
    const payStatus = fullRefund ? "REFUNDED" : "PARTIALLY_REFUNDED";
    const nowIso = new Date().toISOString();

    await db.collection("orders").updateOne(
      { order_number: order.order_number },
      {
        $set: {
          payment_status: payStatus,
          refunded_amount: refundedSum,
          refund_status: "COMPLETED",
          needs_refund: false,
          ...(fullRefund ? { status: "REFUNDED" } : {}),
          updated_at: nowIso,
        },
      }
    );
    if (refund.type !== "CANCELLATION") {
      await loyaltyService.recordRefundReductionInSession(order, refund.amount, refund.refund_number, actorEmail);
    }
  }

  router.get("/studio/refunds", studioSec.requirePerm("refunds.view"), async (req, res, next) => {
    try {
      const q = {};
      if (req.query.status === "OPEN") q.status = { $in: OPEN_REFUND_STATUSES };
      else if (req.query.status) q.status = String(req.query.status);
      if (req.query.q) {
        const rx = { $regex: escapeRegex(req.query.q), $options: "i" };
        q.$or = [{ refund_number: rx }, { order_number: rx }, { ticket_number: rx }];
      }
      const page = Math.max(1, Number(req.query.page || 1));
      const size = Math.min(100, Math.max(5, Number(req.query.page_size || 20)));
      const total = await db.collection("refunds").countDocuments(q);
      const items = await db.collection("refunds").find(q, { projection: { _id: 0 } }).sort({ created_at: -1 }).skip((page - 1) * size).limit(size).toArray();
      const counts = {};
      for (const s of ["REQUESTED", "VERIFIED", "APPROVED", "INITIATING", "PROCESSING", "COMPLETED", "FAILED", "REJECTED"]) {
        counts[s] = await db.collection("refunds").countDocuments({ status: s });
      }
      res.json({
        items: items.map(normalizeRefund),
        total,
        counts,
        dual_approval_threshold: dualThreshold,
        razorpay_configured: razorpayService.isEnabled(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/studio/refunds/:id", studioSec.requirePerm("refunds.view"), async (req, res, next) => {
    try {
      const r = await db.collection("refunds").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!r) return res.status(404).json({ detail: "Refund request not found." });
      return res.json({ refund: normalizeRefund(r) });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/refunds", studioSec.requirePerm("refunds.manage", "support.manage"), async (req, res, next) => {
    try {
      const b = parseStudioBody(refundCreateSchema, req.body);
      const orderNumber = b.order_number;
      const type = b.type;
      const reason = b.reason;
      const amount = b.amount;
      const description = b.description;
      if (!REFUND_TYPES.has(type) || !REFUND_REASONS.has(reason) || amount <= 0 || description.length < 5) {
        return res.status(400).json({ detail: "Invalid refund request parameters." });
      }
      const order = await db.collection("orders").findOne({ order_number: orderNumber }, { projection: { _id: 0 } });
      if (!order) return res.status(404).json({ detail: "Order not found." });
      const committedRows = await db
        .collection("refunds")
        .find({ order_number: orderNumber, status: { $nin: ["REJECTED", "FAILED"] } }, { projection: { _id: 0, amount: 1 } })
        .toArray();
      const committed = committedRows.reduce((s, r) => s + Number(r.amount || 0), 0);
      if (committed + amount > Number(order.grand_total || 0)) {
        return res.status(400).json({
          detail: `Amount exceeds refundable balance (₹${Math.max(0, Number(order.grand_total || 0) - committed)}).`,
        });
      }
      if (order.payment_method === "razorpay" && !["PAID", "PARTIALLY_REFUNDED"].includes(order.payment_status)) {
        return res.status(400).json({ detail: "This online order has no captured payment to refund." });
      }

      const online = order.payment_method !== "cod" && Boolean(order.razorpay_payment_id);
      const doc = {
        ...makeRefundDoc(order, { amount, type, reason, description, source: "studio" }),
        method: online ? "RAZORPAY" : "MANUAL_PAYOUT",
        ticket_number: b.ticket_number || null,
        items: Array.isArray(b.items) ? b.items : [],
        created_by: req.staff.id,
        created_by_email: req.staff.email,
      };
      await db.collection("refunds").insertOne(doc);
      await studioSec.audit("refund.requested", {
        actor: req.staff,
        req,
        targetType: "refund",
        targetId: doc.refund_number,
        after: { order_number: orderNumber, amount, type, reason },
      });
      return res.json({ refund: doc });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/refunds/:id/action", studioSec.requirePerm("refunds.manage", "refunds.approve"), async (req, res, next) => {
    try {
      const r = await db.collection("refunds").findOne({ id: req.params.id }, { projection: { _id: 0 } });
      if (!r) return res.status(404).json({ detail: "Refund request not found." });
      const b = parseStudioBody(refundActionSchema, req.body);
      const action = b.action;
      const note = String(b.note || "").trim();
      const nowIso = new Date().toISOString();

      const perms = new Set(req.staff.roles?.flatMap((role) => ROLES[role]?.perms || []) || []);
      const isRazorpay = r.method === "RAZORPAY" || (r.payment_method === "razorpay" && Boolean(r.razorpay_payment_id));
      let fresh = null;

      async function atomicTransition(filter, nextStatus, defaultNote, extra = {}) {
        const ev = { status: nextStatus, at: new Date().toISOString(), by: req.staff.email, note: (note || defaultNote).slice(0, 500) };
        return db.collection("refunds").findOneAndUpdate(
          { id: r.id, ...filter },
          { $set: { status: nextStatus, updated_at: ev.at, ...extra }, $push: { history: ev } },
          { projection: { _id: 0 }, returnDocument: "after" }
        );
      }

      if (action === "verify") {
        if (!perms.has("refunds.manage")) {
          return res.status(403).json({ detail: "You don't have permission for this action." });
        }
        if (r.status !== "REQUESTED") {
          return res.status(409).json({ detail: "Only a REQUESTED refund can be verified by a Refund Manager." });
        }
        fresh = await atomicTransition({ status: "REQUESTED" }, "VERIFIED", "Evidence verified", {
          verified_by: req.staff.id,
          verified_by_email: req.staff.email,
        });
        if (!fresh) return res.status(409).json({ detail: "Refund state changed concurrently and is no longer REQUESTED." });
      } else if (action === "reject") {
        if (!perms.has("refunds.manage") && !perms.has("refunds.approve")) {
          return res.status(403).json({ detail: "You don't have permission for this action." });
        }
        if (!["REQUESTED", "VERIFIED", "APPROVED"].includes(r.status)) {
          return res.status(409).json({ detail: "Refund is no longer open for rejection." });
        }
        if (note.length < 5) {
          return res.status(400).json({ detail: "Valid rejection reason (>= 5 chars) required for an open refund." });
        }
        fresh = await atomicTransition(
          { status: { $in: ["REQUESTED", "VERIFIED", "APPROVED"] } },
          "REJECTED",
          note,
          { rejected_by: req.staff.id, rejected_by_email: req.staff.email }
        );
        if (!fresh) return res.status(409).json({ detail: "Refund state changed concurrently and cannot be rejected." });
      } else if (action === "approve") {
        if (!perms.has("refunds.approve")) {
          return res.status(403).json({ detail: "You don't have permission for this action." });
        }
        if (r.status !== "VERIFIED") {
          return res.status(409).json({ detail: "Only a VERIFIED refund can be approved." });
        }
        if (Number(r.amount) > dualThreshold && [r.created_by, r.verified_by].includes(req.staff.id)) {
          return res.status(403).json({ detail: "A second authorised person must approve this refund." });
        }
        await studioSec.requireStepUpMfa(req.staff, req.body?.mfa_code, req, "refund.approve");
        fresh = await atomicTransition({ status: "VERIFIED" }, "APPROVED", "Approved", {
          approved_by: req.staff.id,
          approved_by_email: req.staff.email,
        });
        if (!fresh) return res.status(409).json({ detail: "Refund state changed concurrently and is no longer VERIFIED." });
      } else if (action === "initiate") {
        const retryable = r.status === "INITIATING" && r.initiation_state === "RETRYABLE";
        if (!perms.has("refunds.manage") || (r.status !== "APPROVED" && !retryable)) {
          return res.status(409).json({
            detail:
              r.status === "INITIATING" && r.initiation_state === "IN_FLIGHT"
                ? "This refund is already being initiated by another request."
                : "Only an APPROVED refund (or retryable INITIATING refund) can be initiated.",
          });
        }
        if (!isRazorpay) {
          await studioSec.requireStepUpMfa(req.staff, req.body?.mfa_code, req, "refund.initiate");
          fresh = await atomicTransition({ status: "APPROVED" }, "PROCESSING", "Manual COD payout queued", {
            method: "MANUAL_PAYOUT",
            initiated_by: req.staff.id,
            initiated_by_email: req.staff.email,
          });
          if (!fresh) return res.status(409).json({ detail: "Manual payout already initiated concurrently." });
        } else {
          const order = await db.collection("orders").findOne({ order_number: r.order_number }, { projection: { _id: 0, razorpay_payment_id: 1 } });
          const pid = r.razorpay_payment_id || order?.razorpay_payment_id;
          if (!pid) return res.status(400).json({ detail: "No captured Razorpay payment found to refund." });
          await studioSec.requireStepUpMfa(req.staff, req.body?.mfa_code, req, "refund.initiate");

          const idemKey = r.refund_idempotency_key || `ref-${r.refund_number}-${r.id.slice(0, 8)}`;
          const gwReq = r.gateway_request_payload || {
            payment_id: pid,
            amount_rupees: r.amount,
            amount_paise: toPaise(r.amount),
            receipt: String(r.refund_number || r.id).slice(0, 40),
            notes: {
              refund_id: r.id,
              refund_number: r.refund_number,
              idempotency_key: idemKey,
            },
          };

          const claimEv = {
            status: "INITIATING",
            at: nowIso,
            by: req.staff.email,
            note: (note || (retryable ? `Retrying Razorpay refund (${idemKey})` : `Initiating Razorpay refund (${idemKey})`)).slice(0, 500),
          };
          const claimed = await db.collection("refunds").findOneAndUpdate(
            {
              id: r.id,
              $or: [
                { status: "APPROVED" },
                { status: "INITIATING", initiation_state: "RETRYABLE" },
              ],
            },
            {
              $set: {
                status: "INITIATING",
                method: "RAZORPAY",
                initiation_state: "IN_FLIGHT",
                refund_idempotency_key: idemKey,
                gateway_request_payload: gwReq,
                initiated_by: req.staff.id,
                initiated_by_email: req.staff.email,
                updated_at: nowIso,
              },
              $push: { history: claimEv },
            },
            { projection: { _id: 0 }, returnDocument: "after" }
          );
          if (!claimed) {
            return res.status(409).json({ detail: "Refund is already being initiated or has already been submitted." });
          }

          try {
            const gwRef = await razorpayService.refundPayment(gwReq.payment_id, {
              amountRupees: gwReq.amount_rupees,
              receipt: gwReq.receipt,
              notes: gwReq.notes,
              idempotencyKey: idemKey,
            });
            if (!gwRef || !gwRef.id) {
              throw new PaymentGatewayError(502, "Razorpay returned an incomplete refund response.", {
                ambiguous: true,
                retryable: true,
                gatewayCode: "INCOMPLETE_RESPONSE",
              });
            }
            const procIso = new Date().toISOString();
            const procEv = { status: "PROCESSING", at: procIso, by: req.staff.email, note: `Submitted to Razorpay (${gwRef.id})` };
            fresh = await db.collection("refunds").findOneAndUpdate(
              { id: r.id, status: "INITIATING" },
              {
                $set: {
                  status: "PROCESSING",
                  razorpay_refund_id: gwRef.id,
                  provider_refund_id: gwRef.id,
                  provider_status: gwRef.status || "created",
                  initiation_state: "SUCCEEDED",
                  last_gateway_error: null,
                  updated_at: procIso,
                },
                $push: { history: procEv },
              },
              { projection: { _id: 0 }, returnDocument: "after" }
            );
          } catch (gwErr) {
            const errIso = new Date().toISOString();
            const isAmbiguous = !(gwErr instanceof PaymentGatewayError) || gwErr.ambiguous !== false;
            const detailMsg = gwErr?.detail || gwErr?.message || "Payment gateway request failed.";
            if (isAmbiguous) {
              const ambEv = {
                status: "INITIATING",
                at: errIso,
                by: req.staff.email,
                note: `Gateway outcome uncertain (reconcile or retry safely with ${idemKey}): ${detailMsg}`.slice(0, 500),
              };
              await db.collection("refunds").findOneAndUpdate(
                { id: r.id, status: "INITIATING" },
                {
                  $set: {
                    status: "INITIATING",
                    initiation_state: "RETRYABLE",
                    last_gateway_error: detailMsg,
                    last_error_at: errIso,
                    updated_at: errIso,
                  },
                  $push: { history: ambEv },
                }
              );
              await studioSec.audit("refund.initiate_ambiguous", {
                actor: req.staff,
                req,
                targetType: "refund",
                targetId: r.refund_number,
                outcome: "failure",
                after: { status: "INITIATING", initiation_state: "RETRYABLE", error: detailMsg },
              });
              return res.status(gwErr?.statusCode || 504).json({
                detail: `Refund status at Razorpay is uncertain (${detailMsg}). Use Reconcile with Razorpay or retry with the same idempotency key.`,
              });
            }
            const failEv = {
              status: "APPROVED",
              at: errIso,
              by: req.staff.email,
              note: `Gateway rejected refund request: ${detailMsg}`.slice(0, 500),
            };
            await db.collection("refunds").findOneAndUpdate(
              { id: r.id, status: "INITIATING" },
              {
                $set: {
                  status: "APPROVED",
                  initiation_state: "FAILED_VALIDATION",
                  last_gateway_error: detailMsg,
                  last_error_at: errIso,
                  updated_at: errIso,
                },
                $push: { history: failEv },
              }
            );
            await studioSec.audit("refund.initiate_failed", {
              actor: req.staff,
              req,
              targetType: "refund",
              targetId: r.refund_number,
              outcome: "failure",
              after: { status: "APPROVED", error: detailMsg },
            });
            return res.status(gwErr.statusCode || 400).json({ detail: detailMsg });
          }
        }
      } else if (action === "reconcile") {
        if (!perms.has("refunds.manage") || !isRazorpay || !["INITIATING", "PROCESSING"].includes(r.status)) {
          return res.status(400).json({ detail: "Only INITIATING or PROCESSING Razorpay refunds can be reconciled." });
        }
        const order = await db.collection("orders").findOne({ order_number: r.order_number }, { projection: { _id: 0, razorpay_payment_id: 1 } });
        const pid = r.razorpay_payment_id || order?.razorpay_payment_id;
        let gwRef = null;
        if (r.provider_refund_id || r.razorpay_refund_id) {
          gwRef = await razorpayService.fetchRefund(r.provider_refund_id || r.razorpay_refund_id);
        } else if (pid) {
          const list = await razorpayService.fetchPaymentRefunds(pid);
          const items = Array.isArray(list?.items) ? list.items : [];
          const expectedReceipt = String(r.gateway_request_payload?.receipt || r.refund_number || "").slice(0, 40);
          gwRef =
            items.find(
              (x) =>
                (r.refund_idempotency_key && x.notes?.idempotency_key === r.refund_idempotency_key) ||
                x.notes?.refund_id === r.id ||
                (expectedReceipt && x.receipt === expectedReceipt)
            ) || null;
        }
        const recIso = new Date().toISOString();
        if (!gwRef) {
          fresh = await db.collection("refunds").findOneAndUpdate(
            { id: r.id, status: { $in: ["INITIATING", "PROCESSING"] } },
            {
              $set: {
                ...(r.status === "INITIATING" ? { initiation_state: "RETRYABLE" } : {}),
                updated_at: recIso,
              },
              $push: {
                history: {
                  status: r.status,
                  at: recIso,
                  by: req.staff.email,
                  note: "Reconciled with Razorpay: refund not found yet.",
                },
              },
            },
            { projection: { _id: 0 }, returnDocument: "after" }
          );
          if (!fresh) return res.status(409).json({ detail: "Refund state changed concurrently." });
        } else if (gwRef.status === "processed") {
          fresh = await atomicTransition(
            { status: { $in: ["INITIATING", "PROCESSING"] } },
            "COMPLETED",
            `Reconciled with Razorpay (${gwRef.id} · processed)`,
            {
              provider_refund_id: gwRef.id,
              razorpay_refund_id: gwRef.id,
              provider_status: "processed",
              initiation_state: "SUCCEEDED",
              completed_at: recIso,
              completed_by: req.staff.id,
              last_gateway_error: null,
            }
          );
          if (!fresh) return res.status(409).json({ detail: "Refund was already finalized concurrently." });
          await finalizeRefundCompleted(fresh, req.staff.email);
        } else if (gwRef.status === "failed") {
          fresh = await atomicTransition(
            { status: { $in: ["INITIATING", "PROCESSING"] } },
            "FAILED",
            `Razorpay reported refund failed (${gwRef.id})`,
            {
              provider_refund_id: gwRef.id,
              razorpay_refund_id: gwRef.id,
              provider_status: "failed",
              initiation_state: "RETRYABLE",
            }
          );
          if (!fresh) return res.status(409).json({ detail: "Refund state changed concurrently." });
        } else {
          fresh = await atomicTransition(
            { status: { $in: ["INITIATING", "PROCESSING"] } },
            "PROCESSING",
            `Reconciled with Razorpay (${gwRef.id} · ${gwRef.status || "pending"})`,
            {
              provider_refund_id: gwRef.id,
              razorpay_refund_id: gwRef.id,
              provider_status: gwRef.status || "created",
              initiation_state: "SUCCEEDED",
              last_gateway_error: null,
            }
          );
          if (!fresh) return res.status(409).json({ detail: "Refund state changed concurrently." });
        }
      } else if (action === "record_payout") {
        const ref = String(req.body?.payout_reference || "").trim();
        if (!perms.has("refunds.manage")) {
          return res.status(403).json({ detail: "You don't have permission for this action." });
        }
        if (r.status !== "PROCESSING" || isRazorpay) {
          return res.status(409).json({ detail: "Only a PROCESSING manual refund can record a payout reference." });
        }
        if (ref.length < 6) {
          return res.status(400).json({ detail: "Valid payout UTR/reference (>=6 chars) required." });
        }
        if (Number(r.amount) > dualThreshold && req.staff.id === r.initiated_by) {
          return res.status(403).json({ detail: "A different authorised person must confirm the payout reference." });
        }
        await studioSec.requireStepUpMfa(req.staff, req.body?.mfa_code, req, "refund.record_payout");
        fresh = await atomicTransition(
          {
            status: "PROCESSING",
            method: { $ne: "RAZORPAY" },
            $or: [{ payout_reference: { $exists: false } }, { payout_reference: null }, { payout_reference: "" }],
          },
          "COMPLETED",
          `Payout reference ${ref}`,
          {
            payout_reference: ref,
            completed_at: nowIso,
            completed_by: req.staff.id,
          }
        );
        if (!fresh) return res.status(409).json({ detail: "Manual payout reference already recorded concurrently." });
        await finalizeRefundCompleted(fresh, req.staff.email);
      } else {
        return res.status(400).json({ detail: "Unknown refund action." });
      }

      if (!fresh) {
        fresh = await db.collection("refunds").findOne({ id: r.id }, { projection: { _id: 0 } });
      }
      const norm = normalizeRefund(fresh);
      await studioSec.audit(`refund.${action}`, {
        actor: req.staff,
        req,
        targetType: "refund",
        targetId: r.refund_number,
        before: { status: r.status },
        after: { status: norm.status, provider_refund_id: norm.provider_refund_id || null },
      });
      await notifyOrderCustomer(
        { order_number: norm.order_number, user_id: norm.user_id },
        () => emailService.refundStatusEmailHtml(norm),
        `ref-${action}-${norm.refund_number}`
      );
      return res.json({ refund: norm });
    } catch (err) {
      return next(err);
    }
  });

  // ---------------- COINS ADMIN ----------------
  router.get("/studio/coins/config", studioSec.requirePerm("settings.manage"), async (_req, res, next) => {
    try {
      res.json(await loyaltyService.getConfig());
    } catch (err) {
      next(err);
    }
  });

  router.put("/studio/coins/config", studioSec.requirePerm("settings.manage"), async (req, res, next) => {
    try {
      const b = parseStudioBody(coinsConfigSchema, req.body);
      await studioSec.requireStepUpMfa(req.staff, b.mfa_code, req, "coins.config_update");
      const nextCfg = {
        enabled: b.enabled !== undefined ? Boolean(b.enabled) : true,
        earn_pct: Number(b.earn_pct ?? 2),
        coin_value: Number(b.coin_value ?? 0.1),
        max_redeem_pct: Number(b.max_redeem_pct ?? 10),
        min_redeem: Number(b.min_redeem ?? 10),
        expiry_days: Number(b.expiry_days ?? 0),
        excluded_categories: Array.isArray(b.excluded_categories) ? b.excluded_categories : [],
      };
      await db.collection("app_config").updateOne({ key: "coins" }, { $set: { key: "coins", value: nextCfg } }, { upsert: true });
      await studioSec.audit("coins.config_updated", { actor: req.staff, req, after: nextCfg });
      res.json(nextCfg);
    } catch (err) {
      next(err);
    }
  });

  async function computePostedLedgerSum(userId) {
    const entries = await db
      .collection("coin_ledger")
      .find({ user_id: userId, type: { $in: ["EARN_CREDIT", "REDEEM", "REDEEM_REFUND", "ADJUSTMENT"] } }, { projection: { _id: 0, coins: 1 } })
      .toArray();
    return entries.reduce((s, r) => s + Number(r.coins || 0), 0);
  }

  router.get("/studio/coins/customer", studioSec.requirePerm("settings.manage", "support.manage"), async (req, res, next) => {
    try {
      const email = String(req.query.email || "").trim().toLowerCase();
      const userId = String(req.query.user_id || "").trim();
      if (!email && !userId) {
        return res.status(400).json({ detail: "Customer email or user_id is required." });
      }
      const query = userId ? { id: userId } : { email };
      const hasCust = staffHasPerm(req.staff, "customers.view");
      const projection = hasCust
        ? { _id: 0, password_hash: 0 }
        : { _id: 0, id: 1, display_name: 1, email: 1, mobile: 1, mobile_verified: 1, account_status: 1 };
      const user = await db.collection("users").findOne(query, { projection });
      if (!user) return res.status(404).json({ detail: "Customer not found." });
      const wallet = await loyaltyService.wallet(user.id);
      const ledgerSum = await computePostedLedgerSum(user.id);
      const safeCustomer = coinCustomerViewForStaff(user, hasCust);
      return res.json({
        customer: safeCustomer,
        ...(hasCust ? { user: safeCustomer } : {}),
        pii_masked: !hasCust,
        balance: wallet.balance,
        pending: wallet.pending,
        ledger_sum: ledgerSum,
        transactions: wallet.transactions,
        wallet,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/coins/adjust", studioSec.requirePerm("settings.manage"), async (req, res, next) => {
    try {
      const { email, coins, reason, mfa_code } = parseStudioBody(coinsAdjustSchema, req.body);
      await studioSec.requireStepUpMfa(req.staff, mfa_code, req, "coins.adjust");
      const user = await db.collection("users").findOne({ email }, { projection: { _id: 0 } });
      if (!user) return res.status(404).json({ detail: "Customer not found." });
      const ok = await loyaltyService.adjustCoins(user.id, coins, reason, req.staff.email);
      if (ok === false) return res.status(409).json({ detail: "Insufficient balance for debit adjustment." });
      await studioSec.audit("coins.adjusted", { actor: req.staff, req, targetType: "customer", targetId: email, after: { coins, reason } });
      return res.json({ status: "ok" });
    } catch (err) {
      return next(err);
    }
  });

  router.post("/studio/customers/mobile-reset", studioSec.requirePerm("settings.manage"), async (req, res, next) => {
    try {
      const { email, reason, mfa_code } = parseStudioBody(mobileResetSchema, req.body);
      await studioSec.requireStepUpMfa(req.staff, mfa_code, req, "customer.mobile_reset");
      const user = await db.collection("users").findOne({ email }, { projection: { _id: 0 } });
      if (!user) return res.status(404).json({ detail: "Customer not found." });
      await db.collection("mobile_claims").deleteMany({ user_id: user.id });
      await db.collection("users").updateOne(
        { id: user.id },
        { $set: { mobile: null, mobile_verified: false, updated_at: new Date().toISOString() } }
      );
      await studioSec.audit("customer.mobile_reset", {
        actor: req.staff,
        req,
        targetType: "customer",
        targetId: email,
        after: { reason },
      });
      return res.json({ status: "ok" });
    } catch (err) {
      return next(err);
    }
  });

  router.get("/studio/coins/reconcile", studioSec.requirePerm("settings.manage"), async (_req, res, next) => {
    try {
      const wallets = await db.collection("coin_wallets").find({}, { projection: { _id: 0 } }).toArray();
      const mismatches = [];
      for (const w of wallets) {
        const ledger = await computePostedLedgerSum(w.user_id);
        if (Number(w.balance || 0) !== ledger) {
          mismatches.push({ user_id: w.user_id, wallet: Number(w.balance || 0), ledger });
        }
      }
      const failures = await db.collection("coin_failures").find({}, { projection: { _id: 0 } }).sort({ at: -1 }).limit(50).toArray();
      res.json({
        wallets: wallets.length,
        checked_wallets: wallets.length,
        mismatches,
        failures,
        ok: mismatches.length === 0,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createStudioOrdersRouter,
};
