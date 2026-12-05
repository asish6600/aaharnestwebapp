const crypto = require("crypto");
const { availableStock, dealState, priceCartItems } = require("../catalog-logic");
const { toPaise } = require("./razorpay-service");

const HOLD_MINUTES = 30;
const REMIND_BEFORE_MINUTES = 10;
const DONE_PAY = ["PAID", "REFUNDED", "PARTIALLY_REFUNDED"];
const PRE_PACKED_STATUSES = ["PENDING_PAYMENT", "PLACED", "CONFIRMED", "PROCESSING"];
const ADDRESS_LABELS = new Set(["Home", "Work", "Parents", "Other"]);

class CheckoutError extends Error {
  constructor(statusCode, detail) {
    super(detail);
    this.name = "CheckoutError";
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

function addrKey(a) {
  const norm = (v) => String(v || "").replace(/[\s,.]+/g, " ").trim().toLowerCase();
  return ["full_name", "mobile", "address", "apartment", "pincode"].map((k) => norm(a[k])).join("|");
}

async function rememberAddressInSession(db, userId, address, session) {
  const data = { ...address };
  const makeDefault = Boolean(data.is_default);
  delete data.is_default;
  if (!ADDRESS_LABELS.has(String(data.label || "").trim())) {
    delete data.label;
  }

  const key = addrKey(data);
  const existing = await db
    .collection("addresses")
    .find({ user_id: userId }, { projection: { _id: 0 }, session })
    .limit(50)
    .toArray();
  const match = existing.find((a) => addrKey(a) === key);

  if (makeDefault && existing.length > 0) {
    await db
      .collection("addresses")
      .updateMany({ user_id: userId }, { $set: { is_default: false } }, { session });
  }

  const now = new Date().toISOString();
  if (match) {
    await db.collection("addresses").updateOne(
      { id: match.id, user_id: userId },
      {
        $set: {
          ...data,
          last_used_at: now,
          ...(makeDefault ? { is_default: true } : {}),
        },
      },
      { session }
    );
  } else {
    await db.collection("addresses").insertOne(
      {
        id: crypto.randomUUID(),
        user_id: userId,
        ...data,
        is_default: makeDefault || existing.length === 0,
        created_at: now,
        last_used_at: now,
      },
      { session }
    );
  }
}

async function restoreStockInSession(db, order, ts, session) {
  for (const line of order.items || []) {
    if (line.custom_combo) {
      const boxQty = Math.max(1, Number(line.qty || 1));
      for (const m of line.members || []) {
        const q = Math.max(1, Number(m.qty || 1)) * boxQty;
        await db.collection("products").updateOne(
          { slug: m.slug },
          { $inc: { stock: q, sales_count: -q }, $set: { updated_at: ts } },
          { session }
        );
      }
      continue;
    }
    const q = Math.max(1, Number(line.qty || 1));
    const inc = { stock: q, sales_count: -q };
    if (line.is_deal) {
      inc.deal_stock = q;
    }
    await db.collection("products").updateOne(
      { slug: line.slug },
      { $inc: inc, $set: { updated_at: ts } },
      { session }
    );
  }
}

function makeRefundDoc(order, { userId, amount, type = "CANCELLATION", reason = "CANCELLED", description, source = "customer_cancel" }) {
  const ts = new Date().toISOString();
  const ymd = ts.slice(2, 10).replace(/-/g, "");
  const method = order.payment_method === "razorpay" && Boolean(order.razorpay_payment_id) ? "RAZORPAY" : "MANUAL_PAYOUT";
  return {
    id: crypto.randomUUID(),
    refund_number: `REF-${ymd}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    order_number: order.order_number,
    user_id: userId || order.user_id,
    type,
    reason,
    amount: Math.round(Number(amount || 0) * 100) / 100,
    currency: "INR",
    method,
    payment_method: order.payment_method,
    razorpay_payment_id: order.razorpay_payment_id || null,
    razorpay_refund_id: null,
    description: description || reason,
    source,
    items: [],
    status: "REQUESTED",
    history: [{ status: "REQUESTED", at: ts, by: source, note: description || reason }],
    created_at: ts,
    updated_at: ts,
  };
}

function createCheckoutService({
  client,
  db,
  loyaltyService,
  supportsTransactions,
  razorpayService = null,
  emailService = null,
}) {
  async function sendCustomerEmail(order, builderFn, idemSuffix) {
    if (!emailService || !order?.user_id) return;
    const user = await db
      .collection("users")
      .findOne({ id: order.user_id }, { projection: { _id: 0, email: 1, display_name: 1 } });
    if (!user?.email) return;
    const msg = builderFn(order, user);
    await emailService.safeSendEmail({
      to: user.email,
      subject: msg.subject,
      html: msg.html,
      idempotencyKey: `${idemSuffix}:${order.order_number}`,
    });
  }

  async function placeOrder({ user, input, idempotencyKey }) {
    const isOnline = input.payment_method === "razorpay";
    if (isOnline && (!razorpayService || !razorpayService.isEnabled())) {
      throw new CheckoutError(
        400,
        "Online payment is not available right now. Please choose Cash on Delivery."
      );
    }
    if (!supportsTransactions()) {
      throw new CheckoutError(
        503,
        "Checkout requires a MongoDB replica-set deployment with multi-document transactions enabled."
      );
    }

    const effectiveKey = input.idempotency_key || idempotencyKey || null;
    if (effectiveKey) {
      const existingOrder = await db.collection("orders").findOne(
        { user_id: user.id, idempotency_key: effectiveKey },
        { projection: { _id: 0 } }
      );
      if (existingOrder) {
        const res = { order: existingOrder, duplicate: true };
        if (isOnline && existingOrder.status === "PENDING_PAYMENT" && existingOrder.razorpay_order_id) {
          res.razorpay = razorpayService.buildCheckoutPayload(existingOrder, user);
        }
        return res;
      }
    }

    const session = client.startSession();
    let createdOrder = null;

    try {
      await session.withTransaction(async () => {
        if (effectiveKey) {
          const dupInside = await db.collection("orders").findOne(
            { user_id: user.id, idempotency_key: effectiveKey },
            { projection: { _id: 0 }, session }
          );
          if (dupInside) {
            createdOrder = dupInside;
            return;
          }
        }

        const cartKey = `user:${user.id}`;
        const cart = await db
          .collection("carts")
          .findOne({ cart_key: cartKey }, { projection: { _id: 0 }, session });
        if (!cart || !Array.isArray(cart.items) || cart.items.length === 0) {
          throw new CheckoutError(400, "Your cart is empty.");
        }

        const neededSlugs = new Set();
        const aggregatedQty = new Map();
        for (const it of cart.items) {
          if (it.custom_combo) {
            const boxQty = Math.max(1, Number(it.qty || 1));
            for (const m of it.custom_combo.items || []) {
              const q = Math.max(1, Number(m.qty || 1)) * boxQty;
              neededSlugs.add(m.slug);
              aggregatedQty.set(m.slug, (aggregatedQty.get(m.slug) || 0) + q);
            }
          } else {
            const q = Math.max(1, Number(it.qty || 1));
            neededSlugs.add(it.slug);
            aggregatedQty.set(it.slug, (aggregatedQty.get(it.slug) || 0) + q);
          }
        }

        const rawProducts = await db
          .collection("products")
          .find(
            { slug: { $in: Array.from(neededSlugs) }, status: "PUBLISHED" },
            { projection: { _id: 0 }, session }
          )
          .toArray();
        const productBySlug = new Map(rawProducts.map((p) => [p.slug, p]));
        const now = new Date();

        for (const [slug, reqQty] of aggregatedQty.entries()) {
          const prod = productBySlug.get(slug);
          if (!prod) {
            throw new CheckoutError(409, `Sorry, '${slug}' is no longer available.`);
          }
          const avail = availableStock(prod, now);
          if (avail < reqQty) {
            throw new CheckoutError(
              409,
              `Sorry, '${prod.name}' is out of stock or has insufficient quantity.`
            );
          }
        }

        const priced = priceCartItems(cart.items, (s) => productBySlug.get(s), {
          donationAmount: input.donation_amount,
          now,
        });
        if (!priced.items.length) {
          throw new CheckoutError(400, "Your cart is empty.");
        }

        const ymd = now.toISOString().slice(2, 10).replace(/-/g, "");
        const orderNumber = `AN${ymd}${String(crypto.randomInt(100000, 1000000))}`;

        let coinsUsed = 0;
        let coinsDiscount = 0;
        if (input.use_coins) {
          const q = await loyaltyService.quote(user.id, priced.subtotal, session);
          if (q.max_redeemable > 0) {
            const ok = await loyaltyService.redeemInSession(user.id, orderNumber, q.max_redeemable, session);
            if (!ok) {
              throw new CheckoutError(
                409,
                "Your coin balance changed. Please review your order and try again."
              );
            }
            coinsUsed = q.max_redeemable;
            coinsDiscount = q.discount;
          }
        }

        const grandTotal = Math.round(Math.max(0, priced.grand_total - coinsDiscount) * 100) / 100;
        if (isOnline && toPaise(grandTotal) < 100) {
          throw new CheckoutError(
            400,
            "Online payment needs a total of at least ₹1. Please choose Cash on Delivery."
          );
        }

        const ts = now.toISOString();

        for (const [slug, reqQty] of aggregatedQty.entries()) {
          const prod = productBySlug.get(slug);
          const [dStatus] = dealState(prod, now);
          const hasDealCap = dStatus === "live" && prod.deal_stock !== null && prod.deal_stock !== undefined;

          const filter = {
            slug,
            status: "PUBLISHED",
            out_of_stock: { $ne: true },
            stock: { $gte: reqQty },
            ...(hasDealCap ? { deal_stock: { $gte: reqQty } } : {}),
          };
          const update = {
            $inc: {
              stock: -reqQty,
              sales_count: reqQty,
              ...(hasDealCap ? { deal_stock: -reqQty } : {}),
            },
            $set: { updated_at: ts },
          };
          const res = await db.collection("products").updateOne(filter, update, { session });
          if (!res.modifiedCount) {
            throw new CheckoutError(
              409,
              `Sorry, '${prod.name}' ran out of stock while placing your order.`
            );
          }
        }

        const itemsWithCategory = priced.items.map((line) => ({
          ...line,
          category: line.custom_combo ? "combos" : productBySlug.get(line.slug)?.category || null,
        }));

        const orderDoc = {
          id: crypto.randomUUID(),
          order_number: orderNumber,
          user_id: user.id,
          ...(effectiveKey ? { idempotency_key: effectiveKey } : {}),
          items: itemsWithCategory,
          product_subtotal: priced.subtotal,
          shipping: priced.shipping,
          tax: priced.tax,
          discount: Math.round((priced.discount + coinsDiscount) * 100) / 100,
          coins_redeemed: coinsUsed,
          coins_discount: coinsDiscount,
          donation_amount: priced.donation_amount,
          grand_total: grandTotal,
          payment_method: isOnline ? "razorpay" : "cod",
          payment_status: "PENDING",
          status: isOnline ? "PENDING_PAYMENT" : "PLACED",
          ...(isOnline
            ? { payment_expires_at: new Date(now.getTime() + HOLD_MINUTES * 60 * 1000).toISOString() }
            : {}),
          address: input.address,
          status_history: [
            {
              status: isOnline ? "PENDING_PAYMENT" : "PLACED",
              at: ts,
              ...(isOnline ? { note: "Awaiting online payment" } : {}),
            },
          ],
          created_at: ts,
          updated_at: ts,
          eta: "3–6 business days",
        };

        await db.collection("orders").insertOne({ ...orderDoc }, { session });
        if (!isOnline) {
          await loyaltyService.recordPendingInSession(orderDoc, session);
        }

        if (priced.donation_amount > 0) {
          await db.collection("donation_contributions").insertOne(
            {
              id: crypto.randomUUID(),
              user_id: user.id,
              order_number: orderNumber,
              amount: priced.donation_amount,
              status: "COLLECTED_PENDING_ALLOCATION",
              created_at: ts,
            },
            { session }
          );
        }

        if (input.save_address) {
          await rememberAddressInSession(db, user.id, input.address, session);
        }

        await db
          .collection("carts")
          .updateOne({ cart_key: cartKey }, { $set: { items: [], updated_at: ts } }, { session });

        createdOrder = orderDoc;
      });

      if (isOnline && createdOrder && !createdOrder.razorpay_order_id) {
        let gwOrder;
        try {
          gwOrder = await razorpayService.createOrder({
            orderNumber: createdOrder.order_number,
            amountRupees: createdOrder.grand_total,
          });
        } catch (err) {
          await releaseUnpaidOrder(
            createdOrder.order_number,
            "Could not create online payment order",
            "system"
          );
          throw err;
        }
        await db.collection("orders").updateOne(
          { order_number: createdOrder.order_number },
          {
            $set: { razorpay_order_id: gwOrder.id, updated_at: new Date().toISOString() },
            $push: {
              payment_attempts: {
                $each: [{ kind: "created", razorpay_order_id: gwOrder.id, at: new Date().toISOString() }],
                $slice: -30,
              },
            },
          }
        );
        createdOrder.razorpay_order_id = gwOrder.id;
        return {
          order: createdOrder,
          duplicate: false,
          razorpay: razorpayService.buildCheckoutPayload(createdOrder, user),
        };
      }

      if (!isOnline && createdOrder) {
        await sendCustomerEmail(createdOrder, (o) => emailService.orderConfirmationEmailHtml(o), "orderconf");
      }

      return { order: createdOrder, duplicate: false };
    } catch (err) {
      if (err instanceof CheckoutError) throw err;
      if (err && err.code === 11000 && effectiveKey) {
        const existingOrder = await db.collection("orders").findOne(
          { user_id: user.id, idempotency_key: effectiveKey },
          { projection: { _id: 0 } }
        );
        if (existingOrder) {
          const res = { order: existingOrder, duplicate: true };
          if (isOnline && existingOrder.status === "PENDING_PAYMENT" && existingOrder.razorpay_order_id) {
            res.razorpay = razorpayService.buildCheckoutPayload(existingOrder, user);
          }
          return res;
        }
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }

  async function releaseUnpaidOrder(orderNumber, reason, actor = "system") {
    if (!supportsTransactions()) return false;
    const session = client.startSession();
    let releasedOrder = null;
    try {
      await session.withTransaction(async () => {
        const ts = new Date().toISOString();
        const o = await db.collection("orders").findOneAndUpdate(
          {
            order_number: orderNumber,
            status: "PENDING_PAYMENT",
            payment_status: { $nin: DONE_PAY },
          },
          {
            $set: {
              status: "CANCELLED",
              payment_status: "CANCELLED",
              cancel_reason: reason,
              updated_at: ts,
            },
            $push: { status_history: { status: "CANCELLED", at: ts, note: reason, by: actor } },
          },
          { projection: { _id: 0 }, returnDocument: "before", session }
        );
        if (!o) return;
        await restoreStockInSession(db, o, ts, session);
        await loyaltyService.onOrderCancelledInSession(o, { reason, actor }, session);
        await db
          .collection("donation_contributions")
          .updateMany({ order_number: orderNumber }, { $set: { status: "CANCELLED" } }, { session });
        releasedOrder = o;
      });
      return Boolean(releasedOrder);
    } finally {
      await session.endSession();
    }
  }

  async function cancelOrderByCustomer({ user, orderNumber, reason = "Cancelled by customer before packing" }) {
    if (!supportsTransactions()) {
      throw new CheckoutError(503, "Order cancellation requires MongoDB transactions.");
    }
    const current = await db
      .collection("orders")
      .findOne({ order_number: orderNumber, user_id: user.id }, { projection: { _id: 0 } });
    if (!current) {
      throw new CheckoutError(404, "Order not found");
    }
    if (!PRE_PACKED_STATUSES.includes(current.status)) {
      throw new CheckoutError(
        409,
        "Orders can only be cancelled before packing starts. Please contact support for assistance."
      );
    }

    const session = client.startSession();
    let cancelledOrder = null;
    let createdRefund = null;

    try {
      await session.withTransaction(async () => {
        const ts = new Date().toISOString();
        const pre = await db.collection("orders").findOneAndUpdate(
          {
            order_number: orderNumber,
            user_id: user.id,
            status: { $in: PRE_PACKED_STATUSES },
          },
          {
            $set: {
              status: "CANCELLED",
              cancel_reason: reason,
              cancelled_by: user.email || user.id,
              cancelled_at: ts,
              updated_at: ts,
              ...(current.payment_status === "PENDING" ? { payment_status: "CANCELLED" } : {}),
            },
            $unset: { payment_expires_at: "" },
            $push: {
              status_history: {
                status: "CANCELLED",
                at: ts,
                note: reason,
                by: "customer",
              },
            },
          },
          { projection: { _id: 0 }, returnDocument: "after", session }
        );

        if (!pre) {
          throw new CheckoutError(409, "Order status changed and can no longer be cancelled online.");
        }

        await restoreStockInSession(db, pre, ts, session);
        await loyaltyService.onOrderCancelledInSession(
          pre,
          { reason, actor: user.email || user.id },
          session
        );
        await db
          .collection("donation_contributions")
          .updateMany({ order_number: orderNumber }, { $set: { status: "CANCELLED" } }, { session });

        // Paid online orders automatically track a customer cancellation refund request
        if (pre.payment_method === "razorpay" && ["PAID", "PARTIALLY_REFUNDED"].includes(pre.payment_status)) {
          const existingRef = await db
            .collection("refunds")
            .findOne({ order_number: orderNumber, status: { $nin: ["REJECTED", "FAILED"] } }, { session });
          if (!existingRef && Number(pre.grand_total || 0) > 0) {
            const refundDoc = makeRefundDoc(pre, {
              userId: user.id,
              amount: Number(pre.grand_total || 0),
              type: "CANCELLATION",
              reason: "CANCELLED",
              description: reason,
              source: "customer_cancel",
            });
            await db.collection("refunds").insertOne(refundDoc, { session });
            await db.collection("orders").updateOne(
              { order_number: orderNumber },
              { $set: { needs_refund: true, refund_status: "REQUESTED", updated_at: ts } },
              { session }
            );
            pre.needs_refund = true;
            pre.refund_status = "REQUESTED";
            createdRefund = refundDoc;
          }
        }

        cancelledOrder = pre;
      });
    } finally {
      await session.endSession();
    }

    await sendCustomerEmail(
      cancelledOrder,
      (o) => emailService.orderCancelledEmailHtml(o, createdRefund),
      "ordercancel"
    );

    return { order: cancelledOrder, refund: createdRefund };
  }

  async function logAttempt(orderNumber, kind, info = {}) {
    const ts = new Date().toISOString();
    const ev = { kind, at: ts };
    for (const [k, v] of Object.entries(info)) {
      if (v !== undefined && v !== null) ev[k] = String(v).slice(0, 200);
    }
    await db.collection("orders").updateOne(
      { order_number: orderNumber },
      {
        $push: { payment_attempts: { $each: [ev], $slice: -30 } },
        $set: {
          updated_at: ts,
          ...(kind === "failed" ? { last_payment_error: ev } : {}),
        },
      }
    );
  }

  async function markPaid({ orderNumber, razorpayOrderId, razorpayPaymentId, source = "checkout", amountPaise = null }) {
    const ts = new Date().toISOString();
    const baseFilter = {
      order_number: orderNumber,
      razorpay_order_id: razorpayOrderId,
      payment_status: { $nin: DONE_PAY },
    };
    const paidSet = {
      payment_status: "PAID",
      razorpay_payment_id: razorpayPaymentId,
      paid_at: ts,
      paid_via: source,
      updated_at: ts,
      last_payment_error: null,
    };

    const placed = await db.collection("orders").findOneAndUpdate(
      { ...baseFilter, status: "PENDING_PAYMENT" },
      {
        $set: { ...paidSet, status: "PLACED" },
        $unset: { payment_expires_at: "" },
        $push: { status_history: { status: "PLACED", at: ts, note: `Payment received (${source})` } },
      },
      { projection: { _id: 0 }, returnDocument: "after" }
    );
    if (placed) {
      await logAttempt(orderNumber, "paid", {
        payment_id: razorpayPaymentId,
        source,
        amount: amountPaise,
      });
      await loyaltyService.recordPendingInSession(placed);
      await sendCustomerEmail(placed, (o) => emailService.orderConfirmationEmailHtml(o), "orderpaid");
      return { outcome: "paid", order: placed };
    }

    const late = await db.collection("orders").findOneAndUpdate(
      { ...baseFilter, status: "CANCELLED" },
      { $set: { ...paidSet, needs_refund: true } },
      { projection: { _id: 0 }, returnDocument: "after" }
    );
    if (late) {
      await logAttempt(orderNumber, "paid_after_cancel", { payment_id: razorpayPaymentId, source });
      const existingRef = await db.collection("refunds").findOne({ order_number: orderNumber, source: "late_payment" });
      if (!existingRef && Number(late.grand_total || 0) > 0) {
        const refDoc = makeRefundDoc(late, {
          amount: late.grand_total,
          type: "REFUND",
          reason: "PAYMENT_ISSUE",
          description: `Late Razorpay payment (${razorpayPaymentId}) captured after order cancellation`,
          source: "late_payment",
        });
        await db.collection("refunds").insertOne(refDoc);
      }
      return { outcome: "late", order: late };
    }

    const afterCod = await db.collection("orders").findOneAndUpdate(
      { ...baseFilter, switched_to_cod_at: { $exists: true }, payment_method: "cod" },
      {
        $set: { ...paidSet, payment_method: "razorpay" },
        $push: {
          status_history: {
            status: "PAYMENT_RECEIVED",
            at: ts,
            note: "Paid online after switching to COD — do not collect cash",
          },
        },
      },
      { projection: { _id: 0 }, returnDocument: "after" }
    );
    if (afterCod) {
      await logAttempt(orderNumber, "paid_after_cod_switch", { payment_id: razorpayPaymentId, source });
      return { outcome: "paid", order: afterCod };
    }

    return { outcome: "noop", order: null };
  }

  async function verifyRazorpayPayment({ user, orderNumber, razorpayOrderId, razorpayPaymentId, razorpaySignature }) {
    if (!razorpayService || !razorpayService.isEnabled()) {
      throw new CheckoutError(400, "Online payment is not available right now.");
    }
    const order = await db
      .collection("orders")
      .findOne({ order_number: orderNumber, user_id: user.id }, { projection: { _id: 0 } });
    if (!order) throw new CheckoutError(404, "Order not found");

    if (
      order.razorpay_order_id !== razorpayOrderId ||
      !razorpayService.verifyPaymentSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature)
    ) {
      await logAttempt(orderNumber, "bad_signature", { payment_id: razorpayPaymentId });
      throw new CheckoutError(
        400,
        "We could not verify this payment, so the order is not marked paid. If money was debited it will be reconciled automatically."
      );
    }

    if (DONE_PAY.includes(order.payment_status)) {
      return { status: "already_paid", order };
    }

    let gwPayment;
    try {
      gwPayment = await razorpayService.fetchPayment(razorpayPaymentId);
    } catch (err) {
      if (err instanceof CheckoutError) throw err;
      throw new CheckoutError(
        503,
        "We could not confirm this payment with Razorpay right now. Your order stays pending; webhook reconciliation or retry will confirm it."
      );
    }
    if (!gwPayment) {
      throw new CheckoutError(
        502,
        "Payment record could not be confirmed with Razorpay. Please retry or contact support."
      );
    }
    if (
      gwPayment.order_id !== order.razorpay_order_id ||
      Number(gwPayment.amount || 0) !== toPaise(order.grand_total) ||
      String(gwPayment.currency || "").toUpperCase() !== "INR"
    ) {
      await logAttempt(orderNumber, "gateway_mismatch", {
        payment_id: razorpayPaymentId,
        order_id: gwPayment.order_id,
        amount: gwPayment.amount,
        currency: gwPayment.currency || null,
      });
      throw new CheckoutError(
        400,
        "Payment details do not match this order. You have not been charged twice; please contact support."
      );
    }
    if (gwPayment.status === "authorized") {
      try {
        await razorpayService.capturePayment(razorpayPaymentId, gwPayment.amount);
      } catch (err) {
        throw new CheckoutError(
          502,
          err?.detail || "Payment authorization could not be captured yet. Please retry."
        );
      }
    } else if (gwPayment.status !== "captured") {
      throw new CheckoutError(
        400,
        "Payment has not been captured by Razorpay yet."
      );
    }

    const res = await markPaid({
      orderNumber,
      razorpayOrderId,
      razorpayPaymentId,
      source: "checkout",
    });
    const fresh = await db
      .collection("orders")
      .findOne({ order_number: orderNumber, user_id: user.id }, { projection: { _id: 0 } });
    return { status: res.outcome, order: fresh };
  }

  async function createRetryGatewayOrder({ user, orderNumber }) {
    if (!razorpayService || !razorpayService.isEnabled()) {
      throw new CheckoutError(400, "Online payment is not available right now. Please try again later or contact support.");
    }
    await expireStalePendingOrders({ userId: user.id });
    const order = await db
      .collection("orders")
      .findOne({ order_number: orderNumber, user_id: user.id }, { projection: { _id: 0 } });
    if (!order) throw new CheckoutError(404, "Order not found");
    if (DONE_PAY.includes(order.payment_status)) {
      throw new CheckoutError(409, "This order is already paid.");
    }
    if (order.status !== "PENDING_PAYMENT") {
      throw new CheckoutError(409, "This order can no longer be paid online. Please place a new order.");
    }
    if (!order.razorpay_order_id) {
      const gw = await razorpayService.createOrder({
        orderNumber: order.order_number,
        amountRupees: order.grand_total,
      });
      await db.collection("orders").updateOne(
        { order_number: order.order_number },
        { $set: { razorpay_order_id: gw.id, updated_at: new Date().toISOString() } }
      );
      order.razorpay_order_id = gw.id;
    }
    await logAttempt(orderNumber, "opened", {});
    return { razorpay: razorpayService.buildCheckoutPayload(order, user) };
  }

  async function recordPaymentFailure({ user, orderNumber, reason, code, paymentId, dismissed }) {
    const order = await db
      .collection("orders")
      .findOne({ order_number: orderNumber, user_id: user.id }, { projection: { _id: 0, order_number: 1 } });
    if (!order) throw new CheckoutError(404, "Order not found");
    await logAttempt(orderNumber, dismissed ? "dismissed" : "failed", {
      reason,
      code,
      payment_id: paymentId,
      source: "client",
    });
    return { ok: true };
  }

  async function switchUnpaidToCod({ user, orderNumber }) {
    await expireStalePendingOrders({ userId: user.id });
    const order = await db
      .collection("orders")
      .findOne({ order_number: orderNumber, user_id: user.id }, { projection: { _id: 0 } });
    if (!order) throw new CheckoutError(404, "Order not found");
    if (DONE_PAY.includes(order.payment_status)) {
      throw new CheckoutError(409, "This order is already paid online.");
    }
    if (order.status !== "PENDING_PAYMENT") {
      throw new CheckoutError(409, "This order can no longer be switched. Please place a new order.");
    }

    const cfg = await db.collection("app_config").findOne({ key: "serviceability" }, { projection: { _id: 0 } });
    const blocked = Array.isArray(cfg?.blocked_prefixes) ? cfg.blocked_prefixes : [];
    const pin = String(order.address?.pincode || "");
    if (blocked.some((b) => pin.startsWith(b))) {
      throw new CheckoutError(400, "Cash on Delivery isn't available for this PIN code. Please pay online.");
    }

    if (order.razorpay_order_id && razorpayService?.isEnabled()) {
      try {
        const pays = await razorpayService.fetchOrderPayments(order.razorpay_order_id);
        const captured = (pays?.items || []).find((p) => ["captured", "authorized"].includes(p.status));
        if (captured) {
          await markPaid({
            orderNumber,
            razorpayOrderId: order.razorpay_order_id,
            razorpayPaymentId: captured.id,
            source: "reconcile",
            amountPaise: captured.amount,
          });
          const latest = await db
            .collection("orders")
            .findOne({ order_number: orderNumber, user_id: user.id }, { projection: { _id: 0 } });
          return { status: "already_paid", order: latest };
        }
      } catch {}
    }

    const ts = new Date().toISOString();
    const updated = await db.collection("orders").findOneAndUpdate(
      { order_number: orderNumber, user_id: user.id, status: "PENDING_PAYMENT", payment_status: { $nin: DONE_PAY } },
      {
        $set: {
          status: "PLACED",
          payment_method: "cod",
          payment_status: "PENDING",
          switched_to_cod_at: ts,
          updated_at: ts,
        },
        $unset: { payment_expires_at: "" },
        $push: {
          status_history: {
            status: "PLACED",
            at: ts,
            note: "Switched to Cash on Delivery by customer",
          },
        },
      },
      { projection: { _id: 0 }, returnDocument: "after" }
    );
    if (!updated) {
      throw new CheckoutError(409, "This order changed just now. Please refresh.");
    }
    await logAttempt(orderNumber, "switched_to_cod", {});
    await loyaltyService.recordPendingInSession(updated);
    await sendCustomerEmail(updated, (o) => emailService.orderConfirmationEmailHtml(o), "codswitch");
    return { status: "switched", order: updated };
  }

  async function cancelUnpaidOrder({ user, orderNumber, reason = "Cancelled by customer before payment" }) {
    const order = await db
      .collection("orders")
      .findOne({ order_number: orderNumber, user_id: user.id }, { projection: { _id: 0 } });
    if (!order) throw new CheckoutError(404, "Order not found");
    if (order.status !== "PENDING_PAYMENT") {
      throw new CheckoutError(409, "Only an unpaid online order can be cancelled here.");
    }
    await releaseUnpaidOrder(orderNumber, reason, user.email || "customer");
    return db.collection("orders").findOne({ order_number: orderNumber, user_id: user.id }, { projection: { _id: 0 } });
  }

  async function expireStalePendingOrders({ userId = null, sendReminders = false } = {}) {
    const now = new Date();
    const nowIso = now.toISOString();

    if (sendReminders) {
      const remindWindowEnd = new Date(now.getTime() + REMIND_BEFORE_MINUTES * 60 * 1000).toISOString();
      const remindQ = {
        status: "PENDING_PAYMENT",
        payment_reminder_at: { $exists: false },
        payment_expires_at: { $gt: nowIso, $lte: remindWindowEnd },
      };
      const dueRemind = await db.collection("orders").find(remindQ, { projection: { _id: 0 } }).limit(200).toArray();
      for (const o of dueRemind) {
        const claim = await db.collection("orders").updateOne(
          { order_number: o.order_number, payment_reminder_at: { $exists: false } },
          { $set: { payment_reminder_at: nowIso } }
        );
        if (claim.modifiedCount) {
          await sendCustomerEmail(o, (ord) => emailService.paymentReminderEmailHtml(ord), "payrem");
        }
      }
    }

    const q = { status: "PENDING_PAYMENT", payment_expires_at: { $lt: nowIso } };
    if (userId) q.user_id = userId;
    const stale = await db
      .collection("orders")
      .find(q, { projection: { _id: 0, order_number: 1, razorpay_order_id: 1 } })
      .limit(200)
      .toArray();

    let expiredCount = 0;
    for (const o of stale) {
      if (o.razorpay_order_id && razorpayService?.isEnabled()) {
        try {
          const pays = await razorpayService.fetchOrderPayments(o.razorpay_order_id);
          const ok = (pays?.items || []).find((p) => ["captured", "authorized"].includes(p.status));
          if (ok) {
            await markPaid({
              orderNumber: o.order_number,
              razorpayOrderId: o.razorpay_order_id,
              razorpayPaymentId: ok.id,
              source: "reconcile",
              amountPaise: ok.amount,
            });
            continue;
          }
        } catch {
          continue; // Never cancel blind if gateway lookup fails
        }
      }
      if (await releaseUnpaidOrder(o.order_number, `Payment not completed within ${HOLD_MINUTES} minutes`, "system")) {
        expiredCount += 1;
      }
    }
    return { expired: expiredCount };
  }

  async function handleWebhookEvent(ev, eventIdHeader = null) {
    const eventName = ev?.event || "";
    const payEntity = ev?.payload?.payment?.entity || {};
    const refEntity = ev?.payload?.refund?.entity || {};
    const dedupKey =
      eventIdHeader ||
      crypto
        .createHash("sha256")
        .update(JSON.stringify({ event: eventName, pid: payEntity.id, rid: refEntity.id, created: ev?.created_at }))
        .digest("hex");

    const nowIso = new Date().toISOString();
    try {
      await db.collection("webhook_events").insertOne({
        id: dedupKey,
        event: eventName,
        at: new Date(),
        created_at: nowIso,
      });
    } catch (err) {
      if (err && err.code === 11000) {
        return { duplicate: true, applied: false };
      }
      throw err;
    }

    if (eventName === "refund.processed" || eventName === "refund.failed") {
      const rzpRefundId = refEntity.id;
      if (rzpRefundId) {
        const nextStatus = eventName === "refund.processed" ? "COMPLETED" : "FAILED";
        const refundRow = await db.collection("refunds").findOneAndUpdate(
          {
            $or: [{ razorpay_refund_id: rzpRefundId }, { provider_refund_id: rzpRefundId }],
            status: { $ne: "COMPLETED" },
          },
          {
            $set: {
              status: nextStatus,
              provider_status: refEntity.status || (eventName === "refund.processed" ? "processed" : "failed"),
              ...(eventName === "refund.processed" ? { completed_at: nowIso, initiation_state: "SUCCEEDED" } : { initiation_state: "RETRYABLE" }),
              updated_at: nowIso,
            },
            $push: { history: { status: nextStatus, at: nowIso, by: "webhook", note: `Webhook ${eventName}` } },
          },
          { projection: { _id: 0 }, returnDocument: "after" }
        );
        if (refundRow) {
          if (eventName === "refund.processed") {
            const ord = await db.collection("orders").findOne({ order_number: refundRow.order_number });
            if (ord) {
              const completedRows = await db
                .collection("refunds")
                .find({ order_number: ord.order_number, status: "COMPLETED" }, { projection: { _id: 0, amount: 1 } })
                .toArray();
              const refundedSum = completedRows.reduce((s, r) => s + Number(r.amount || 0), 0);
              const full = refundedSum >= Number(ord.grand_total || 0);
              await db.collection("orders").updateOne(
                { order_number: ord.order_number },
                {
                  $set: {
                    payment_status: full ? "REFUNDED" : "PARTIALLY_REFUNDED",
                    refunded_amount: Math.round(refundedSum * 100) / 100,
                    ...(full ? { status: "REFUNDED" } : {}),
                    refund_status: "COMPLETED",
                    needs_refund: false,
                    updated_at: nowIso,
                  },
                }
              );
              if (refundRow.type !== "CANCELLATION") {
                await loyaltyService.recordRefundReductionInSession(ord, refundRow.amount, refundRow.refund_number, "webhook");
              }
            }
          }
          return { duplicate: false, applied: true };
        }
      }
      return { duplicate: false, applied: false };
    }

    const rzpOrderId = payEntity.order_id;
    if (!rzpOrderId) return { duplicate: false, applied: false };
    const order = await db
      .collection("orders")
      .findOne({ razorpay_order_id: rzpOrderId }, { projection: { _id: 0, order_number: 1, grand_total: 1 } });
    if (!order) return { duplicate: false, applied: false };

    if (eventName === "payment.failed") {
      await logAttempt(order.order_number, "failed", {
        payment_id: payEntity.id,
        source: "webhook",
        reason: payEntity.error_description || payEntity.error_code,
      });
      return { duplicate: false, applied: true };
    }

    if (eventName === "payment.captured" || eventName === "order.paid") {
      if (
        Number(payEntity.amount || 0) !== toPaise(order.grand_total) ||
        String(payEntity.currency || "").toUpperCase() !== "INR"
      ) {
        await logAttempt(order.order_number, "payment_mismatch", {
          payment_id: payEntity.id,
          amount: payEntity.amount,
          currency: payEntity.currency || null,
        });
        return { duplicate: false, applied: true };
      }
      await markPaid({
        orderNumber: order.order_number,
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: payEntity.id,
        source: "webhook",
        amountPaise: payEntity.amount,
      });
      return { duplicate: false, applied: true };
    }

    return { duplicate: false, applied: false };
  }

  return {
    placeOrder,
    cancelOrderByCustomer,
    verifyRazorpayPayment,
    markPaid,
    createRetryGatewayOrder,
    recordPaymentFailure,
    switchUnpaidToCod,
    cancelUnpaidOrder,
    releaseUnpaidOrder,
    expireStalePendingOrders,
    handleWebhookEvent,
  };
}

module.exports = {
  HOLD_MINUTES,
  PRE_PACKED_STATUSES,
  DONE_PAY,
  CheckoutError,
  createCheckoutService,
  rememberAddressInSession,
  restoreStockInSession,
  makeRefundDoc,
};
