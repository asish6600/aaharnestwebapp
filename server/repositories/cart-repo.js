const crypto = require("crypto");
const {
  COMBO_CATEGORIES,
  availableStock,
  priceCartItems,
} = require("../catalog-logic");

class CartError extends Error {
  constructor(statusCode, detail) {
    super(detail);
    this.name = "CartError";
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

function createCartRepo({ db }) {
  async function priceItems(items, donationAmount = 0) {
    const slugs = new Set();
    for (const it of items || []) {
      if (it.custom_combo) {
        for (const m of it.custom_combo.items || []) slugs.add(m.slug);
      } else if (it.slug) {
        slugs.add(it.slug);
      }
    }
    const docs = slugs.size
      ? await db
          .collection("products")
          .find({ slug: { $in: Array.from(slugs) }, status: "PUBLISHED" }, { projection: { _id: 0 } })
          .toArray()
      : [];
    const bySlug = new Map(docs.map((p) => [p.slug, p]));
    return priceCartItems(items, (s) => bySlug.get(s), { donationAmount, now: new Date() });
  }

  async function getOrCreateCart(cartKey) {
    let cart = await db.collection("carts").findOne({ cart_key: cartKey }, { projection: { _id: 0 } });
    if (!cart) {
      cart = { cart_key: cartKey, items: [], created_at: new Date().toISOString() };
      await db.collection("carts").insertOne({ ...cart });
    }
    return cart;
  }

  async function saveItems(cartKey, items) {
    await db.collection("carts").updateOne(
      { cart_key: cartKey },
      {
        $set: { items, updated_at: new Date().toISOString() },
        $setOnInsert: { cart_key: cartKey, created_at: new Date().toISOString() },
      },
      { upsert: true }
    );
    return priceItems(items);
  }

  async function addItem(cartKey, slug, qty) {
    const p = await db
      .collection("products")
      .findOne({ slug, status: "PUBLISHED" }, { projection: { _id: 0 } });
    if (!p) throw new CartError(404, "Product not found");
    const cap = Math.max(0, availableStock(p));
    if (cap <= 0) throw new CartError(409, "Sorry, this item is out of stock right now.");

    const cart = await getOrCreateCart(cartKey);
    const items = [...(cart.items || [])];
    const found = items.find((i) => i.slug === slug && !i.custom_combo);
    if (found) {
      found.qty = Math.min(found.qty + qty, cap);
    } else {
      items.push({ slug, qty: Math.min(qty, cap) });
    }
    return saveItems(cartKey, items);
  }

  async function updateItem(cartKey, slug, qty) {
    const cart = await getOrCreateCart(cartKey);
    let items = [...(cart.items || [])];

    if (qty <= 0) {
      items = items.filter((i) => i.slug !== slug);
      return saveItems(cartKey, items);
    }

    const found = items.find((i) => i.slug === slug);
    if (!found) {
      return priceItems(items);
    }

    if (found.custom_combo) {
      // Check minimum available stock across every member of this custom combo
      const memberSlugs = (found.custom_combo.items || []).map((m) => m.slug);
      const docs = await db
        .collection("products")
        .find({ slug: { $in: memberSlugs }, status: "PUBLISHED" }, { projection: { _id: 0 } })
        .toArray();
      const bySlug = new Map(docs.map((d) => [d.slug, d]));
      let maxBoxes = 99;
      for (const m of found.custom_combo.items || []) {
        const prod = bySlug.get(m.slug);
        if (!prod) {
          maxBoxes = 0;
          break;
        }
        const avail = availableStock(prod);
        maxBoxes = Math.min(maxBoxes, Math.floor(avail / Math.max(1, Number(m.qty || 1))));
      }
      if (maxBoxes <= 0) {
        throw new CartError(409, "One or more combo items are out of stock right now.");
      }
      found.qty = Math.min(qty, maxBoxes);
    } else {
      const p = await db
        .collection("products")
        .findOne({ slug, status: "PUBLISHED" }, { projection: { _id: 0 } });
      if (!p) throw new CartError(404, "Product not found");
      const cap = Math.max(0, availableStock(p));
      if (cap <= 0) throw new CartError(409, "Sorry, this item is out of stock right now.");
      found.qty = Math.min(qty, cap);
    }

    return saveItems(cartKey, items);
  }

  async function deleteItem(cartKey, slug) {
    const cart = await getOrCreateCart(cartKey);
    const items = (cart.items || []).filter((i) => i.slug !== slug);
    return saveItems(cartKey, items);
  }

  async function addCustomCombo(cartKey, rawItems) {
    const merged = new Map();
    for (const m of rawItems) {
      merged.set(m.slug, (merged.get(m.slug) || 0) + Number(m.qty || 1));
    }
    const slugs = Array.from(merged.keys());
    const docs = await db
      .collection("products")
      .find({ slug: { $in: slugs }, status: "PUBLISHED", is_combo: { $ne: true } }, { projection: { _id: 0 } })
      .toArray();
    const bySlug = new Map(docs.map((p) => [p.slug, p]));

    let totalCount = 0;
    for (const [slug, q] of merged.entries()) {
      const p = bySlug.get(slug);
      if (!p || !COMBO_CATEGORIES.includes(p.category)) {
        throw new CartError(400, "One of the chosen items can't go in a combo box.");
      }
      if (availableStock(p) < q) {
        throw new CartError(409, `Sorry, '${p.name}' doesn't have enough stock.`);
      }
      totalCount += q;
    }
    if (totalCount < 2) {
      throw new CartError(400, "Pick at least 2 items for your combo box.");
    }

    const cart = await getOrCreateCart(cartKey);
    const items = [...(cart.items || [])];
    items.push({
      slug: `my-combo-${crypto.randomBytes(4).toString("hex")}`,
      qty: 1,
      custom_combo: {
        items: Array.from(merged.entries()).map(([slug, qty]) => ({ slug, qty })),
      },
    });
    return saveItems(cartKey, items);
  }

  async function mergeGuestCart(guestKey, userKey) {
    if (!guestKey || !userKey) return;
    const gcart = await db.collection("carts").findOne({ cart_key: guestKey }, { projection: { _id: 0 } });
    if (!gcart || !Array.isArray(gcart.items) || !gcart.items.length) return;

    const ucart = await db.collection("carts").findOne({ cart_key: userKey }, { projection: { _id: 0 } });
    const bySlug = new Map((ucart?.items || []).map((i) => [i.slug, { ...i }]));

    const slugs = Array.from(new Set(gcart.items.filter((i) => !i.custom_combo).map((i) => i.slug)));
    const docs = slugs.length
      ? await db
          .collection("products")
          .find({ slug: { $in: slugs }, status: "PUBLISHED" }, { projection: { _id: 0 } })
          .toArray()
      : [];
    const byProd = new Map(docs.map((p) => [p.slug, p]));

    for (const gi of gcart.items) {
      if (bySlug.has(gi.slug) && !gi.custom_combo) {
        const cap = byProd.has(gi.slug) ? Math.max(1, availableStock(byProd.get(gi.slug))) : 99;
        bySlug.get(gi.slug).qty = Math.min(bySlug.get(gi.slug).qty + gi.qty, cap);
      } else {
        bySlug.set(gi.slug, { ...gi });
      }
    }

    await db.collection("carts").updateOne(
      { cart_key: userKey },
      {
        $set: { items: Array.from(bySlug.values()), updated_at: new Date().toISOString() },
        $setOnInsert: { cart_key: userKey, created_at: new Date().toISOString() },
      },
      { upsert: true }
    );
    await db.collection("carts").deleteOne({ cart_key: guestKey });
  }

  return {
    priceItems,
    getOrCreateCart,
    addItem,
    updateItem,
    deleteItem,
    addCustomCombo,
    mergeGuestCart,
  };
}

module.exports = {
  CartError,
  createCartRepo,
};
