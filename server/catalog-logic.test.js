const test = require("node:test");
const assert = require("node:assert/strict");
const {
  priceFromMrp,
  discountPct,
  presentProduct,
  availableStock,
  comboPricing,
  customComboDiscountPct,
  rankProducts,
  priceCartItems,
} = require("./catalog-logic");

test("priceFromMrp and discountPct compute rounded INR prices accurately", () => {
  assert.equal(priceFromMrp(160, 20), 128);
  assert.equal(discountPct(160, 128), 20);
  assert.equal(discountPct(160, 160), 0);
  assert.equal(discountPct(0, 100), 0);
});

test("presentProduct applies live deal price and respects manual out_of_stock", () => {
  const sample = {
    slug: "organic-roasted-makhana",
    name: "Organic Roasted Makhana",
    mrp: 200,
    price: 180,
    stock: 40,
    is_todays_deal: true,
    deal_visible: true,
    deal_price: 130,
    deal_stock: 15,
    deal_badge: "Limited Stock",
  };
  const presented = presentProduct(sample);
  assert.equal(presented.price, 130);
  assert.equal(presented.regular_price, 180);
  assert.equal(presented.discount, 35);
  assert.equal(presented.deal.live, true);
  assert.equal(availableStock(sample), 15);

  const forcedOut = presentProduct({ ...sample, out_of_stock: true });
  assert.equal(forcedOut.stock, 0);
  assert.equal(forcedOut.out_of_stock, true);
  assert.equal(availableStock({ ...sample, out_of_stock: true }), 0);
});

test("comboPricing and customComboDiscountPct apply tier discounts", () => {
  assert.equal(customComboDiscountPct(2), 0);
  assert.equal(customComboDiscountPct(3), 5);
  assert.equal(customComboDiscountPct(5), 10);

  const pr = comboPricing(
    [
      { price: 100, qty: 2 },
      { price: 200, qty: 1 },
    ],
    15
  );
  assert.equal(pr.items_total, 400);
  assert.equal(pr.combo_price, 340);
  assert.equal(pr.savings, 60);
});

test("rankProducts matches English and Odia names with exact matches first", () => {
  const catalog = [
    {
      slug: "organic-foxtail-millet",
      name: "Organic Foxtail Millet",
      odia_name: "Kangu",
      category: "organic-millets-grains",
      subcategory: "Foxtail Millet",
      search_keywords: "millet, kangu",
      sales_count: 500,
    },
    {
      slug: "organic-ragi-whole",
      name: "Organic Ragi (Finger Millet)",
      odia_name: "Mandia",
      category: "organic-millets-grains",
      subcategory: "Ragi",
      search_keywords: "ragi, mandia, millet",
      sales_count: 300,
    },
  ];
  const res = rankProducts(catalog, "mandia");
  assert.equal(res.length, 1);
  assert.equal(res[0].slug, "organic-ragi-whole");
  assert.equal(res[0].match_type, "exact");
});

test("priceCartItems calculates free shipping threshold and custom combo discounts", () => {
  const bySlug = new Map([
    [
      "organic-foxtail-millet",
      {
        slug: "organic-foxtail-millet",
        name: "Organic Foxtail Millet",
        price: 128,
        mrp: 160,
        stock: 20,
        status: "PUBLISHED",
        image: "/api/media/a.jpeg",
        pack_size: "500 g",
      },
    ],
  ]);
  const smallCart = priceCartItems(
    [{ slug: "organic-foxtail-millet", qty: 2 }],
    (s) => bySlug.get(s)
  );
  assert.equal(smallCart.subtotal, 256);
  assert.equal(smallCart.shipping, 49);
  assert.equal(smallCart.grand_total, 305);

  const freeShipCart = priceCartItems(
    [{ slug: "organic-foxtail-millet", qty: 4 }],
    (s) => bySlug.get(s),
    { donationAmount: 2 }
  );
  assert.equal(freeShipCart.subtotal, 512);
  assert.equal(freeShipCart.shipping, 0);
  assert.equal(freeShipCart.donation_amount, 2);
  assert.equal(freeShipCart.grand_total, 514);
});
