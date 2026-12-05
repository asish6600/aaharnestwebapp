const crypto = require("crypto");
const { availableStock, dealState, priceCartItems } = require("../catalog-logic");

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

const ADDRESS_LABELS = new Set(["Home", "Work", "Parents", "Other"]);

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

function createCheckoutService({ client, db, loyaltyService, supportsTransactions }) {
  async function placeOrder({ user, input, idempotencyKey }) {
    if (input.payment_method === "razorpay") {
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
        return { order: existingOrder, duplicate: true };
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

        // Gather all required slugs and aggregate total quantities per SKU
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
          .find({ slug: { $in: Array.from(neededSlugs) }, status: "PUBLISHED" }, { projection: { _id: 0 }, session })
          .toArray();
        const productBySlug = new Map(rawProducts.map((p) => [p.slug, p]));
        const now = new Date();

        // Validate every cart line & aggregated SKU stock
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

        // Authoritative server-side pricing
        const priced = priceCartItems(cart.items, (s) => productBySlug.get(s), {
          donationAmount: input.donation_amount,
          now,
        });
        if (!priced.items.length) {
          throw new CheckoutError(400, "Your cart is empty.");
        }

        // Generate order number
        const ymd = now.toISOString().slice(2, 10).replace(/-/g, "");
        const orderNumber = `AN${ymd}${String(crypto.randomInt(100000, 1000000))}`;

        // Atomic loyalty coin quote & deduction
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
        const ts = now.toISOString();

        // Atomic conditional stock & deal_stock deduction per aggregated slug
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

        // Enrich item categories for loyalty exclusion rules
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
          payment_method: "cod",
          payment_status: "PENDING",
          status: "PLACED",
          address: input.address,
          status_history: [{ status: "PLACED", at: ts }],
          created_at: ts,
          updated_at: ts,
          eta: "3–6 business days",
        };

        await db.collection("orders").insertOne({ ...orderDoc }, { session });
        await loyaltyService.recordPendingInSession(orderDoc, session);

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

      return { order: createdOrder, duplicate: false };
    } catch (err) {
      if (err instanceof CheckoutError) throw err;
      if (err && err.code === 11000 && effectiveKey) {
        const existingOrder = await db.collection("orders").findOne(
          { user_id: user.id, idempotency_key: effectiveKey },
          { projection: { _id: 0 } }
        );
        if (existingOrder) return { order: existingOrder, duplicate: true };
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }

  return {
    placeOrder,
  };
}

module.exports = {
  CheckoutError,
  createCheckoutService,
  rememberAddressInSession,
};
