const crypto = require("crypto");
const { presentProduct } = require("../catalog-logic");

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    email: u.email,
    display_name: u.display_name || null,
    city: u.city || null,
    role: u.role || "customer",
    email_verified: Boolean(u.email_verified),
    language: u.language || "en-IN",
    account_status: u.account_status || "ACTIVE",
    deletion_date: u.deletion_date || null,
    mobile: u.mobile || null,
    mobile_verified: Boolean(u.mobile_verified),
  };
}

function businessDaysFromNow(days = 3) {
  const d = new Date();
  let added = 0;
  while (added < days) {
    d.setUTCDate(d.getUTCDate() + 1);
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) added += 1;
  }
  return d;
}

function createUserRepo({ db }) {
  async function findByEmail(email) {
    return db.collection("users").findOne({ email: String(email).toLowerCase() }, { projection: { _id: 0 } });
  }

  async function findById(id) {
    return db.collection("users").findOne({ id }, { projection: { _id: 0, password_hash: 0 } });
  }

  async function createCustomer({ email, displayName }) {
    const now = new Date().toISOString();
    const user = {
      id: crypto.randomUUID(),
      email: String(email).toLowerCase(),
      display_name: displayName || null,
      city: null,
      role: "customer",
      email_verified: true,
      account_status: "ACTIVE",
      deletion_date: null,
      language: "en-IN",
      mobile: null,
      mobile_verified: false,
      created_at: now,
      updated_at: now,
    };
    await db.collection("users").insertOne({ ...user });
    return user;
  }

  async function markLoginVerified(user, displayName) {
    if (user.account_status === "DELETED") {
      const err = new Error("This account has been permanently deleted.");
      err.statusCode = 403;
      throw err;
    }
    const now = new Date().toISOString();
    const set = { email_verified: true, updated_at: now };
    if (user.account_status === "DELETION_PENDING") {
      set.account_status = "ACTIVE";
      set.deletion_date = null;
    }
    if (displayName && !user.display_name) {
      set.display_name = displayName;
    }
    await db.collection("users").updateOne({ id: user.id }, { $set: set });
    return findById(user.id);
  }

  async function reactivateIfPending(user) {
    if (user.account_status === "DELETED") {
      const err = new Error("This account has been permanently deleted.");
      err.statusCode = 403;
      throw err;
    }
    if (user.account_status !== "DELETION_PENDING") return user;
    await db.collection("users").updateOne(
      { id: user.id },
      { $set: { account_status: "ACTIVE", deletion_date: null, updated_at: new Date().toISOString() } }
    );
    return findById(user.id);
  }

  async function updatePassword(userId, passwordHash) {
    await db.collection("users").updateOne(
      { id: userId },
      { $set: { password_hash: passwordHash, updated_at: new Date().toISOString() } }
    );
  }

  async function updateProfile(userId, fields) {
    const updates = { updated_at: new Date().toISOString() };
    for (const k of ["display_name", "city", "language"]) {
      if (fields[k] !== undefined) updates[k] = fields[k];
    }
    await db.collection("users").updateOne({ id: userId }, { $set: updates });
    return findById(userId);
  }

  async function getPreferences(userId) {
    const pref = await db
      .collection("user_preferences")
      .findOne({ user_id: userId }, { projection: { _id: 0 } });
    return pref || {};
  }

  async function setPreferences(userId, fields) {
    const allowed = [
      "dietary_preference",
      "cuisine_preferences",
      "meal_preferences",
      "allergies",
      "notification_new_recipe",
    ];
    const updates = { user_id: userId, updated_at: new Date().toISOString() };
    for (const k of allowed) {
      if (fields[k] !== undefined) updates[k] = fields[k];
    }
    await db
      .collection("user_preferences")
      .updateOne({ user_id: userId }, { $set: updates }, { upsert: true });
    return getPreferences(userId);
  }

  async function listAddresses(userId) {
    const list = await db
      .collection("addresses")
      .find({ user_id: userId }, { projection: { _id: 0 } })
      .limit(50)
      .toArray();
    const defaults = list.filter((a) => a.is_default);
    const others = list
      .filter((a) => !a.is_default)
      .sort((a, b) =>
        String(b.last_used_at || b.created_at || "").localeCompare(
          String(a.last_used_at || a.created_at || "")
        )
      );
    return [...defaults, ...others];
  }

  async function addAddress(userId, body) {
    const existingCount = await db.collection("addresses").countDocuments({ user_id: userId });
    const isDefault = Boolean(body.is_default) || existingCount === 0;
    if (isDefault && existingCount > 0) {
      await db.collection("addresses").updateMany({ user_id: userId }, { $set: { is_default: false } });
    }
    const now = new Date().toISOString();
    const doc = {
      id: crypto.randomUUID(),
      user_id: userId,
      ...body,
      is_default: isDefault,
      created_at: now,
    };
    await db.collection("addresses").insertOne({ ...doc });
    return doc;
  }

  async function updateAddress(userId, addressId, body) {
    const updates = { ...body, updated_at: new Date().toISOString() };
    delete updates.is_default;
    if (body.is_default) {
      await db.collection("addresses").updateMany({ user_id: userId }, { $set: { is_default: false } });
      updates.is_default = true;
    }
    const res = await db
      .collection("addresses")
      .updateOne({ id: addressId, user_id: userId }, { $set: updates });
    if (!res.matchedCount) return null;
    return db
      .collection("addresses")
      .findOne({ id: addressId, user_id: userId }, { projection: { _id: 0, user_id: 0 } });
  }

  async function setDefaultAddress(userId, addressId) {
    const target = await db.collection("addresses").findOne({ id: addressId, user_id: userId });
    if (!target) return false;
    await db.collection("addresses").updateMany({ user_id: userId }, { $set: { is_default: false } });
    await db.collection("addresses").updateOne({ id: addressId, user_id: userId }, { $set: { is_default: true } });
    return true;
  }

  async function deleteAddress(userId, addressId) {
    await db.collection("addresses").deleteOne({ id: addressId, user_id: userId });
  }

  async function getWishlist(userId) {
    const rows = await db
      .collection("wishlist")
      .find({ user_id: userId }, { projection: { _id: 0 } })
      .limit(200)
      .toArray();
    const slugs = rows.map((r) => r.product_slug);
    if (!slugs.length) return [];
    const products = await db
      .collection("products")
      .find({ slug: { $in: slugs }, status: "PUBLISHED" }, { projection: { _id: 0 } })
      .toArray();
    const now = new Date();
    return products.map((p) => presentProduct(p, now));
  }

  async function addWishlist(userId, productSlug) {
    const exists = await db
      .collection("products")
      .findOne({ slug: productSlug, status: "PUBLISHED" }, { projection: { _id: 1 } });
    if (!exists) return false;
    await db.collection("wishlist").updateOne(
      { user_id: userId, product_slug: productSlug },
      { $set: { user_id: userId, product_slug: productSlug, created_at: new Date().toISOString() } },
      { upsert: true }
    );
    return true;
  }

  async function removeWishlist(userId, productSlug) {
    await db.collection("wishlist").deleteOne({ user_id: userId, product_slug: productSlug });
  }

  async function getSavedRecipes(userId) {
    const rows = await db
      .collection("saved_recipes")
      .find({ user_id: userId }, { projection: { _id: 0 } })
      .limit(200)
      .toArray();
    const slugs = rows.map((r) => r.recipe_slug);
    if (!slugs.length) return [];
    return db
      .collection("recipes")
      .find(
        { slug: { $in: slugs } },
        { projection: { _id: 0, title: 1, slug: 1, image: 1, minutes: 1, summary: 1 } }
      )
      .toArray();
  }

  async function addSavedRecipe(userId, recipeSlug) {
    const exists = await db
      .collection("recipes")
      .findOne({ slug: recipeSlug, status: "PUBLISHED" }, { projection: { _id: 1 } });
    if (!exists) return false;
    await db.collection("saved_recipes").updateOne(
      { user_id: userId, recipe_slug: recipeSlug },
      { $set: { user_id: userId, recipe_slug: recipeSlug, created_at: new Date().toISOString() } },
      { upsert: true }
    );
    return true;
  }

  async function removeSavedRecipe(userId, recipeSlug) {
    await db.collection("saved_recipes").deleteOne({ user_id: userId, recipe_slug: recipeSlug });
  }

  async function scheduleDeletion(userId) {
    const dt = businessDaysFromNow(3).toISOString();
    await db.collection("users").updateOne(
      { id: userId },
      { $set: { account_status: "DELETION_PENDING", deletion_date: dt, updated_at: new Date().toISOString() } }
    );
    return dt;
  }

  async function cancelDeletion(userId) {
    await db.collection("users").updateOne(
      { id: userId },
      { $set: { account_status: "ACTIVE", deletion_date: null, updated_at: new Date().toISOString() } }
    );
  }

  async function subscribeNewsletter(email) {
    const clean = String(email).trim().toLowerCase();
    const now = new Date().toISOString();
    await db.collection("newsletter").updateOne(
      { email: clean },
      { $set: { email: clean, updated_at: now }, $setOnInsert: { created_at: now } },
      { upsert: true }
    );
  }

  return {
    publicUser,
    findByEmail,
    findById,
    createCustomer,
    markLoginVerified,
    reactivateIfPending,
    updatePassword,
    updateProfile,
    getPreferences,
    setPreferences,
    listAddresses,
    addAddress,
    updateAddress,
    setDefaultAddress,
    deleteAddress,
    getWishlist,
    addWishlist,
    removeWishlist,
    getSavedRecipes,
    addSavedRecipe,
    removeSavedRecipe,
    scheduleDeletion,
    cancelDeletion,
    subscribeNewsletter,
  };
}

module.exports = {
  publicUser,
  createUserRepo,
};
