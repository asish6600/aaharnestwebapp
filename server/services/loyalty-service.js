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

  return {
    getConfig,
    earnFor,
    getBalance,
    quote,
    redeemInSession,
    recordPendingInSession,
    wallet,
  };
}

module.exports = {
  DEFAULTS,
  createLoyaltyService,
};
