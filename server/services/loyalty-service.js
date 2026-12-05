const crypto = require("crypto");

const DEFAULTS = Object.freeze({
  enabled: true,
  earn_pct: 2.0,
  coin_value: 0.1,
  max_redeem_pct: 10.0,
  min_redeem: 10,
  expiry_days: 0,
  excluded_categories: [],
});

function createLoyaltyService({ db }) {
  async function getConfig(session) {
    const doc =
      (await db.collection("app_config").findOne({ key: "coins" }, { projection: { _id: 0 }, session })) || {};
    return { ...DEFAULTS, ...(doc.value || {}) };
  }

  function earnFor(amount, cfg) {
    if (!cfg.enabled || amount <= 0) return 0;
    return Math.floor((amount * cfg.earn_pct) / 100 / cfg.coin_value + 1e-9);
  }

  async function getBalance(userId, session) {
    const w = await db
      .collection("coin_wallets")
      .findOne({ user_id: userId }, { projection: { _id: 0, balance: 1 }, session });
    return Number(w?.balance || 0);
  }

  async function quote(userId, productSubtotal, session) {
    const cfg = await getConfig(session);
    const bal = await getBalance(userId, session);
    const cap = Math.floor(((productSubtotal || 0) * cfg.max_redeem_pct) / 100 / cfg.coin_value);
    let usable = cfg.enabled ? Math.min(Math.max(bal, 0), cap) : 0;
    if (usable < cfg.min_redeem) usable = 0;
    return {
      enabled: cfg.enabled,
      balance: bal,
      max_redeemable: usable,
      coin_value: cfg.coin_value,
      discount: Math.round(usable * cfg.coin_value * 100) / 100,
      min_redeem: cfg.min_redeem,
      max_redeem_pct: cfg.max_redeem_pct,
    };
  }

  async function recordEntry(
    { userId, type, coins, idem, orderNumber = null, item = null, status = "POSTED", reason = "", actor = "system", cfg = null },
    session
  ) {
    const now = new Date().toISOString();
    try {
      await db.collection("coin_ledger").insertOne(
        {
          id: crypto.randomUUID().replace(/-/g, ""),
          user_id: userId,
          type,
          coins: Number(coins),
          status,
          order_number: orderNumber,
          item,
          idem,
          reason,
          actor,
          rules: cfg ? { earn_pct: cfg.earn_pct, coin_value: cfg.coin_value } : null,
          at: now,
        },
        { session }
      );
      return true;
    } catch (err) {
      if (err && err.code === 11000) return false;
      throw err;
    }
  }

  /**
   * Atomically deduct redeemed coins inside a MongoDB transaction/session.
   */
  async function redeemInSession(userId, orderNumber, coins, session) {
    if (coins <= 0) return true;
    const res = await db
      .collection("coin_wallets")
      .updateOne(
        { user_id: userId, balance: { $gte: coins } },
        { $inc: { balance: -coins } },
        { session }
      );
    if (!res.modifiedCount) return false;
    await recordEntry(
      {
        userId,
        type: "REDEEM",
        coins: -coins,
        idem: `redeem:${orderNumber}`,
        orderNumber,
      },
      session
    );
    return true;
  }

  async function recordPendingInSession(order, session) {
    const cfg = await getConfig(session);
    const excluded = new Set(cfg.excluded_categories || []);
    const redeemedRs = Number(order.coins_discount || 0);
    const sub = Number(order.product_subtotal || 0) || 1;
    const items = order.items || [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (excluded.has(it.category)) continue;
      const spend = Number(it.line_total || 0) - (redeemedRs * Number(it.line_total || 0)) / sub;
      const n = earnFor(spend, cfg);
      if (n > 0) {
        await recordEntry(
          {
            userId: order.user_id,
            type: "EARN_PENDING",
            coins: n,
            idem: `pending:${order.order_number}:${i}`,
            orderNumber: order.order_number,
            item: it.slug || null,
            status: "PENDING",
            cfg,
          },
          session
        );
      }
    }
  }

  async function wallet(userId) {
    const rows = await db
      .collection("coin_ledger")
      .find({ user_id: userId }, { projection: { _id: 0, idem: 0, user_id: 0 } })
      .sort({ at: -1 })
      .limit(300)
      .toArray();
    const earned = rows.filter((r) => r.type === "EARN_CREDIT").reduce((s, r) => s + r.coins, 0);
    const redeemed =
      -rows.filter((r) => r.type === "REDEEM").reduce((s, r) => s + r.coins, 0) -
      rows.filter((r) => r.type === "REDEEM_REFUND").reduce((s, r) => s + r.coins, 0);
    const pending = rows
      .filter(
        (r) =>
          (r.type === "EARN_PENDING" && r.status === "PENDING") ||
          (r.type === "EARN_PENDING_REDUCTION" && r.status === "ACTIVE")
      )
      .reduce((s, r) => s + r.coins, 0);
    const cfg = await getConfig();
    const bal = await getBalance(userId);
    return {
      enabled: cfg.enabled,
      balance: bal,
      pending,
      lifetime_earned: earned,
      lifetime_redeemed: Math.max(redeemed, 0),
      coin_value: cfg.coin_value,
      balance_value: Math.round(bal * cfg.coin_value * 100) / 100,
      expiry_days: cfg.expiry_days,
      transactions: rows,
      entries: rows,
      config: cfg,
    };
  }

  async function creditWallet(userId, coins, session) {
    if (!coins) return;
    await db.collection("coin_wallets").updateOne(
      { user_id: userId },
      { $inc: { balance: Number(coins) }, $setOnInsert: { user_id: userId } },
      { upsert: true, session }
    );
  }

  /**
   * Reverse pending coin accrual and restore redeemed coins inside a transaction
   * when an order is cancelled or unpaid-released.
   */
  async function onOrderCancelledInSession(order, { reason = "Order cancelled", actor = "system" } = {}, session) {
    if (!order || !order.order_number || !order.user_id) return;
    const now = new Date().toISOString();
    await db.collection("coin_ledger").updateMany(
      { order_number: order.order_number, type: "EARN_PENDING", status: "PENDING" },
      { $set: { status: "CANCELLED", cancelled_at: now, cancel_reason: reason } },
      { session }
    );

    const redeemed = Number(order.coins_redeemed || 0);
    if (redeemed > 0) {
      const inserted = await recordEntry(
        {
          userId: order.user_id,
          type: "REDEEM_REFUND",
          coins: redeemed,
          idem: `redeem_refund:${order.order_number}`,
          orderNumber: order.order_number,
          reason,
          actor,
        },
        session
      );
      if (inserted) {
        await creditWallet(order.user_id, redeemed, session);
      }
    }
  }

  /**
   * Release pending earned coins to customer wallet when order reaches DELIVERED.
   */
  async function onOrderDeliveredInSession(order, { actor = "system" } = {}, session) {
    if (!order || !order.order_number || !order.user_id) return 0;
    const pendingRows = await db
      .collection("coin_ledger")
      .find({ order_number: order.order_number, type: "EARN_PENDING", status: "PENDING" }, { session })
      .toArray();
    const reductions = await db
      .collection("coin_ledger")
      .find({ order_number: order.order_number, type: "EARN_PENDING_REDUCTION", status: "ACTIVE" }, { session })
      .toArray();
    const pendingSum = pendingRows.reduce((s, r) => s + Number(r.coins || 0), 0);
    const reductionSum = reductions.reduce((s, r) => s + Number(r.coins || 0), 0);
    const netCredit = Math.max(0, pendingSum + reductionSum);
    const now = new Date().toISOString();

    if (pendingRows.length) {
      await db.collection("coin_ledger").updateMany(
        { order_number: order.order_number, type: "EARN_PENDING", status: "PENDING" },
        { $set: { status: "POSTED", posted_at: now } },
        { session }
      );
    }
    if (reductions.length) {
      await db.collection("coin_ledger").updateMany(
        { order_number: order.order_number, type: "EARN_PENDING_REDUCTION", status: "ACTIVE" },
        { $set: { status: "APPLIED", applied_at: now } },
        { session }
      );
    }
    if (netCredit > 0) {
      const inserted = await recordEntry(
        {
          userId: order.user_id,
          type: "EARN_CREDIT",
          coins: netCredit,
          idem: `earn_credit:${order.order_number}`,
          orderNumber: order.order_number,
          reason: "Order delivered",
          actor,
        },
        session
      );
      if (inserted) {
        await creditWallet(order.user_id, netCredit, session);
      }
    }
    return netCredit;
  }

  async function recordRefundReductionInSession(order, refundAmount, refundNumber, actor = "system", session) {
    if (!order || !order.order_number || !order.user_id) return;
    const grand = Number(order.grand_total || 0);
    if (grand <= 0 || refundAmount <= 0) return;
    const ratio = Math.min(1, Number(refundAmount) / grand);
    const pendingRows = await db
      .collection("coin_ledger")
      .find({ order_number: order.order_number, type: "EARN_PENDING", status: "PENDING" }, { session })
      .toArray();
    const totalPending = pendingRows.reduce((s, r) => s + Number(r.coins || 0), 0);
    const reduceBy = Math.round(totalPending * ratio);
    if (reduceBy > 0) {
      await recordEntry(
        {
          userId: order.user_id,
          type: "EARN_PENDING_REDUCTION",
          coins: -reduceBy,
          status: "ACTIVE",
          idem: `refund_reduce:${refundNumber}`,
          orderNumber: order.order_number,
          reason: `Refund ${refundNumber}`,
          actor,
        },
        session
      );
    }
  }

  async function adjustCoins(userId, coins, reason, actor = "studio", session) {
    const n = Math.trunc(Number(coins || 0));
    if (!n) return null;
    if (n < 0) {
      const res = await db.collection("coin_wallets").updateOne(
        { user_id: userId, balance: { $gte: -n } },
        { $inc: { balance: n } },
        { session }
      );
      if (!res.modifiedCount) return false;
    } else {
      await creditWallet(userId, n, session);
    }
    await recordEntry(
      {
        userId,
        type: "ADJUSTMENT",
        coins: n,
        idem: `adj:${crypto.randomUUID()}`,
        reason,
        actor,
      },
      session
    );
    return true;
  }

  return {
    getConfig,
    earnFor,
    getBalance,
    quote,
    redeemInSession,
    recordPendingInSession,
    onOrderCancelledInSession,
    onOrderDeliveredInSession,
    recordRefundReductionInSession,
    adjustCoins,
    wallet,
  };
}

module.exports = {
  DEFAULTS,
  createLoyaltyService,
};
