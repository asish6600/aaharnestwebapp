// Pure pricing, deal state, combo calculation, search ranking, and cart pricing logic.

const DEFAULT_LOW_STOCK_THRESHOLD = 10;
const FREE_SHIPPING_THRESHOLD = 499;
const SHIPPING_FEE = 49;
const COMBO_TIERS = [
  [5, 10],
  [3, 5],
];
const COMBO_CATEGORIES = [
  "organic-millets-grains",
  "organic-pulses-dals",
  "organic-spices",
];

function priceFromMrp(mrp, pct) {
  return Math.round(((mrp || 0) * (100 - (pct || 0))) / 100);
}

function discountPct(mrp, price) {
  if (!mrp || price == null || price >= mrp) return 0;
  return Math.round(((mrp - price) / mrp) * 100);
}

function parseIso(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function nextMidnightIst(now = new Date()) {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istMs = now.getTime() + istOffsetMs;
  const istDate = new Date(istMs);
  istDate.setUTCHours(24, 0, 0, 0);
  return new Date(istDate.getTime() - istOffsetMs);
}

function dealState(p, now = new Date()) {
  if (!p || !p.is_todays_deal) return ["none", null];
  if (p.deal_visible === false) return ["hidden", null];
  const start = parseIso(p.deal_start_at);
  const end = parseIso(p.deal_end_at);
  if (end && end <= now) return ["ended", end.toISOString()];
  if (start && start > now) return ["scheduled", start.toISOString()];
  const midnight = nextMidnightIst(now);
  const ends = end && end < midnight ? end : midnight;
  return ["live", ends.toISOString()];
}

function isLiveDeal(p, now = new Date()) {
  const [status] = dealState(p, now);
  return status === "live";
}

function presentProduct(raw, now = new Date(), { admin = false } = {}) {
  const p = { ...raw };
  delete p._id;
  const forcedOut = Boolean(p.out_of_stock);
  const realStock = Number(p.stock || 0);
  p.out_of_stock = forcedOut || realStock <= 0;
  p.manual_out_of_stock = forcedOut;
  p.stock_on_hand = realStock;
  if (forcedOut && !admin) {
    p.stock = 0;
  }
  const mrp = p.mrp || 0;
  const basePrice = p.price || 0;
  p.regular_price = basePrice;
  p.discount = discountPct(mrp, basePrice);
  const [status, ts] = dealState(p, now);
  if (status === "none" || status === "hidden") {
    p.deal = null;
    return p;
  }
  const dealPrice = p.deal_price || basePrice;
  p.deal = {
    status,
    live: status === "live",
    ended: status === "ended",
    ends_at: status === "live" ? ts : null,
    ended_at: status === "ended" ? ts : null,
    starts_at: status === "scheduled" ? ts : null,
    badge: p.deal_badge || "Today's Deal",
    price: dealPrice,
    discount: discountPct(mrp, dealPrice),
    stock: p.deal_stock ?? null,
    resets_daily: !p.deal_end_at,
  };
  if (status === "live") {
    p.price = dealPrice;
    p.discount = discountPct(mrp, dealPrice);
  }
  return p;
}

function availableStock(p, now = new Date()) {
  if (!p || p.out_of_stock) return 0;
  const stock = Number(p.stock || 0);
  const [status] = dealState(p, now);
  if (status === "live" && p.deal_stock != null) {
    return Math.min(stock, Number(p.deal_stock));
  }
  return stock;
}

function lowStock(p) {
  const threshold =
    p.low_stock_threshold === null ||
    p.low_stock_threshold === undefined ||
    p.low_stock_threshold === ""
      ? DEFAULT_LOW_STOCK_THRESHOLD
      : Number(p.low_stock_threshold);
  const stock = Number(p.stock || 0);
  return stock > 0 && stock <= threshold;
}

function comboPricing(members, pct) {
  const itemsTotal = members.reduce(
    (sum, m) => sum + Number(m.price || 0) * Number(m.qty || 1),
    0
  );
  const comboPrice = priceFromMrp(itemsTotal, pct);
  return {
    items_total: itemsTotal,
    combo_price: comboPrice,
    savings: itemsTotal - comboPrice,
    discount_pct: Math.round(pct || 0),
  };
}

function customComboDiscountPct(itemCount) {
  for (const [minItems, pct] of COMBO_TIERS) {
    if (itemCount >= minItems) return pct;
  }
  return 0;
}

function normalizeText(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function searchTokens(str) {
  return normalizeText(str).split(" ").filter(Boolean);
}

function rankProducts(products, query) {
  const norm = normalizeText(query);
  if (norm.length < 2) return [];
  const words = searchTokens(query);
  const scored = [];

  for (const p of products) {
    const name = normalizeText(p.name);
    const odia = normalizeText(p.odia_name);
    const sub = normalizeText(p.subcategory);
    const cat = normalizeText(p.category);
    const kw = normalizeText(p.search_keywords);
    const desc = normalizeText(`${p.short_description || ""} ${p.description || ""}`);
    const hay = `${name} ${odia} ${sub} ${cat} ${kw} ${desc}`;

    if (!words.every((w) => hay.includes(w))) continue;

    let score = 0;
    let matchType = "description";
    if (name === norm || odia === norm) {
      score = 100;
      matchType = "exact";
    } else if (name.startsWith(norm) || odia.startsWith(norm)) {
      score = 90;
      matchType = "prefix";
    } else if (words.every((w) => name.includes(w) || odia.includes(w))) {
      score = 80;
      matchType = "name";
    } else if (words.every((w) => sub.includes(w) || kw.includes(w))) {
      score = 60;
      matchType = "keyword";
    } else if (words.every((w) => cat.includes(w))) {
      score = 40;
      matchType = "category";
    } else {
      score = 20;
      matchType = "description";
    }

    scored.push({
      product: { ...p, match_type: matchType },
      score,
      sales: Number(p.sales_count || 0),
    });
  }

  scored.sort((a, b) => b.score - a.score || b.sales - a.sales);
  return scored.map((s) => s.product);
}

function priceCartItems(items, findProductBySlug, { donationAmount = 0, now = new Date() } = {}) {
  const lines = [];
  let subtotal = 0;

  for (const it of items || []) {
    if (it.custom_combo) {
      const members = [];
      let total = 0;
      let mrpTotal = 0;
      let ok = true;
      let count = 0;
      const boxQty = Math.max(1, Number(it.qty || 1));

      for (const m of it.custom_combo.items || []) {
        const raw = findProductBySlug(m.slug);
        if (!raw || raw.status !== "PUBLISHED") {
          ok = false;
          continue;
        }
        const p = presentProduct(raw, now);
        const q = Math.max(1, Number(m.qty || 1));
        const avail = availableStock(raw, now);
        const inStock = avail >= q * boxQty;
        members.push({
          slug: p.slug,
          name: p.name,
          pack_size: p.pack_size,
          price: p.price,
          qty: q,
          image: p.image,
          image_set: p.image_set,
          in_stock: inStock,
        });
        total += p.price * q;
        mrpTotal += (p.mrp || p.price) * q;
        count += q;
        ok = ok && inStock;
      }
      if (!members.length) continue;
      const pct = customComboDiscountPct(count);
      const price = Math.round((total * (100 - pct)) / 100);
      subtotal += price * boxQty;
      lines.push({
        slug: it.slug,
        name: "My Combo Box",
        price,
        mrp: mrpTotal,
        sku: "CUSTOM-COMBO",
        qty: boxQty,
        image: members[0].image,
        image_set: members[0].image_set,
        pack_size: `${count} items`,
        line_total: price * boxQty,
        stock: ok ? 99 : 0,
        in_stock: ok,
        is_deal: false,
        is_combo: true,
        custom_combo: true,
        combo_discount_pct: pct,
        members,
      });
      continue;
    }

    const raw = findProductBySlug(it.slug);
    if (!raw || raw.status !== "PUBLISHED") continue;
    const avail = availableStock(raw, now);
    const p = presentProduct(raw, now);
    const qty = Math.max(1, Number(it.qty || 1));
    const lineTotal = p.price * qty;
    subtotal += lineTotal;
    lines.push({
      slug: p.slug,
      name: p.name,
      price: p.price,
      mrp: p.mrp,
      sku: p.sku || "",
      qty,
      image: p.image,
      image_set: p.image_set,
      pack_size: p.pack_size,
      line_total: lineTotal,
      stock: avail,
      in_stock: avail >= qty,
      is_deal: Boolean(p.deal && p.deal.live),
      is_combo: Boolean(p.is_combo),
    });
  }

  const shipping = subtotal >= FREE_SHIPPING_THRESHOLD || subtotal === 0 ? 0 : SHIPPING_FEE;
  const tax = 0;
  const donation = [0, 1, 2].includes(Number(donationAmount)) ? Number(donationAmount) : 0;
  const grandTotal = subtotal + shipping + tax + donation;

  return {
    items: lines,
    subtotal,
    shipping,
    tax,
    donation_amount: donation,
    discount: 0,
    grand_total: grandTotal,
    free_shipping_threshold: FREE_SHIPPING_THRESHOLD,
  };
}

module.exports = {
  DEFAULT_LOW_STOCK_THRESHOLD,
  FREE_SHIPPING_THRESHOLD,
  SHIPPING_FEE,
  COMBO_TIERS,
  COMBO_CATEGORIES,
  priceFromMrp,
  discountPct,
  parseIso,
  nextMidnightIst,
  dealState,
  isLiveDeal,
  presentProduct,
  availableStock,
  lowStock,
  comboPricing,
  customComboDiscountPct,
  normalizeText,
  searchTokens,
  rankProducts,
  priceCartItems,
};
