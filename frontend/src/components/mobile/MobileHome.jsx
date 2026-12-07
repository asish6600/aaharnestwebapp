import { useEffect, useState } from "react";
import { ArrowRight, ShieldCheck, FileText, HandHeart, Truck, Clock, Boxes, Wheat, Leaf, PackageCheck, Lock } from "lucide-react";
import api, { inr } from "@/lib/api";
import { LangLink } from "@/components/LangLink";
import { ProductImg } from "@/components/ProductImg";
import { MobileProductCard } from "@/components/mobile/MobileProductCard";
import { recentSlugs } from "@/lib/recent";
import { HomeFestivalBanner } from "@/components/festival/FestivalBanner";

const TRUST = [
  [ShieldCheck, "Transparent Sourcing"],
  [FileText, "Quality Information"],
  [HandHeart, "Supporting Local Producers"],
  [Truck, "Delivery Across India"],
];

const WHY = [
  [Wheat, "Rooted in Odisha", "Traditional staples — millets, rice, dals, spices and oils — chosen from Odisha's food culture."],
  [FileText, "Clear, honest labels", "Ingredients, pack size, storage and shelf life listed on every product page."],
  [Leaf, "Simple, dry pantry foods", "Grains, flours, seeds and cold-pressed oils — the everyday basics of a home kitchen."],
  [Lock, "Secure checkout", "Safe online payment, order tracking and free shipping on orders above ₹499."],
];

function SectionHead({ title, to, link = "View all", testid }) {
  return (
    <div className="mb-3 flex items-end justify-between px-4">
      <h2 className="font-serif text-[22px] leading-tight text-[#203B2C]">{title}</h2>
      {to && <LangLink to={to} data-testid={testid} className="inline-flex min-h-[40px] items-center gap-0.5 text-[13px] font-700 text-[#174B36]">{link}<ArrowRight className="h-3.5 w-3.5" /></LangLink>}
    </div>
  );
}

/* The mobile homepage (< md). Rendered instead of — not on top of — the desktop
   homepage, so none of the old landing sections reach a phone. */
export function MobileHome() {
  const [d, setD] = useState({ deals: [], popular: null, combos: [], recipes: [], articles: [] });
  const [recent, setRecent] = useState([]);

  useEffect(() => {
    const slugs = recentSlugs();
    if (slugs.length) api.get(`/products?slugs=${slugs.join(",")}`).then((r) => setRecent(r.data.products || [])).catch(() => {});
  }, []);

  useEffect(() => {
    Promise.all([
      api.get("/products?todays_deal=true"), api.get("/products?bestseller=true&limit=6"), api.get("/products?combo=true&limit=4"),
      api.get("/recipes/preview"), api.get("/articles"),
    ]).then(([dl, f, cb, r, a]) => setD({
      deals: (dl.data.products || []).slice(0, 8), popular: f.data.products || [], combos: cb.data.products || [],
      recipes: (r.data.recipes || []).slice(0, 2), articles: (a.data.articles || []).slice(0, 2),
    })).catch(() => setD((x) => ({ ...x, popular: [] })));
  }, []);


  return (
    <div className="bg-[#F8F6EF] pb-6 font-sans text-[#203B2C]" data-testid="mobile-home">
      {/* 2 — FESTIVAL BANNER (compact, only while an Admin Studio festival campaign is live).
          Phones render this tree instead of the desktop homepage, which is why the festival
          banner never reached mobile before. */}
      <HomeFestivalBanner className="px-4 pb-3 pt-1" testid="mobile-festival-banner" />

      {/* 3 — HERO */}
      <section className="px-4 pt-1" data-testid="mobile-hero">
        <div className="relative overflow-hidden rounded-[24px]">
          <img src="/images/m/hero-480.webp" srcSet="/images/m/hero-480.webp 480w, /images/m/hero-960.webp 960w" sizes="100vw"
            alt="Millets, red rice, dals, turmeric, mustard seeds and cold-pressed oil in wooden bowls" fetchPriority="high"
            className="absolute inset-0 h-full w-full object-cover" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#203B2C]/95 via-[#203B2C]/55 to-[#203B2C]/5" />
          <div className="relative flex min-h-[340px] flex-col justify-end p-5 min-[390px]:min-h-[380px]">
            <p className="text-[11px] font-700 uppercase tracking-[0.18em] text-[#E8B547]">From Odisha's kitchens</p>
            <h1 className="mt-2 font-serif text-[32px] leading-[1.08] text-[#F8F6EF] min-[390px]:text-[36px]" data-testid="mobile-hero-title">Know your food.<br />Choose with Confidence.</h1>
            <p className="mt-2.5 max-w-[19rem] text-[14px] leading-relaxed text-[#F8F6EF]/85">Discover authentic food treasures rooted in Odisha's rich culinary heritage.</p>
            <LangLink to="/shop" data-testid="mobile-hero-cta"
              className="mt-4 inline-flex h-11 w-fit items-center gap-2 rounded-full bg-[#E8B547] px-5 text-[14px] font-700 text-[#203B2C] transition-transform duration-150 active:scale-[0.97]">
              Explore Our Products<ArrowRight className="h-4 w-4" />
            </LangLink>
          </div>
        </div>
      </section>

      {/* 4 — TRUST */}
      <section className="mx-4 mt-4 grid grid-cols-2 gap-2" data-testid="mobile-trust">
        {TRUST.map(([Icon, label]) => (
          <div key={label} className="flex items-center gap-2.5 rounded-2xl bg-[#E9EDE4] px-3 py-3" data-testid="mobile-trust-item">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-[#174B36]"><Icon className="h-4 w-4" strokeWidth={1.8} /></span>
            <span className="text-[12px] font-600 leading-tight text-[#203B2C]">{label}</span>
          </div>
        ))}
      </section>

      {/* RECENTLY VIEWED — only for returning shoppers on this device */}
      {recent.length > 0 && (
        <section className="mt-8" data-testid="mobile-recently-viewed">
          <SectionHead title="Recently viewed" />
          <div className="flex snap-x gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {recent.map((p) => <MobileProductCard key={p.slug} p={p} className="w-[44%] max-w-[180px] shrink-0 snap-start" />)}
          </div>
        </section>
      )}

      {/* 5 — TODAY'S DEALS (admin-selected, limited time) */}
      {d.deals?.length > 0 && (
        <section className="mt-8" data-testid="mobile-daily-deals">
          <SectionHead title="Today's Deals" to="/daily-deals" link="See all" testid="mobile-daily-deals-all" />
          <div className="flex snap-x gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {d.deals.map((p) => <div key={p.slug} className="w-[46%] shrink-0 snap-start min-[480px]:w-[31%]"><MobileProductCard p={p} /></div>)}
          </div>
        </section>
      )}

      {/* 6 — POPULAR PRODUCTS */}
      <section className="mt-9" data-testid="mobile-popular">
        <SectionHead title="Our Popular Products" to="/top-picks" testid="mobile-popular-all" />
        <div className="grid grid-cols-2 gap-3 px-4">
          {d.popular === null
            ? Array.from({ length: 4 }).map((_, i) => <div key={i} className="aspect-[3/4.4] animate-pulse rounded-2xl bg-[#E9EDE4]" />)
            : d.popular.map((p) => <MobileProductCard key={p.slug} p={p} />)}
        </div>
      </section>

      {/* 7 — HERITAGE */}
      <section className="mx-4 mt-10 overflow-hidden rounded-[24px] bg-[#174B36] text-[#F8F6EF]" data-testid="mobile-heritage">
        <img src="/images/m/heritage-480.webp" srcSet="/images/m/heritage-480.webp 480w, /images/m/heritage-960.webp 960w" sizes="100vw"
          alt="Bell-metal plate with ragi, red rice, turmeric and dals on an ikat textile" loading="lazy" className="aspect-[16/10] w-full object-cover" />
        <div className="relative p-5">
          <span aria-hidden className="absolute -top-3 left-5 h-1.5 w-14 rounded-full bg-[#E8B547]" />
          <p className="text-[11px] font-700 uppercase tracking-[0.18em] text-[#E8B547]">Heritage</p>
          <h2 className="mt-1.5 font-serif text-[24px] leading-tight">Discover Odisha's Food Heritage</h2>
          <p className="mt-2.5 text-[14px] leading-relaxed text-[#F8F6EF]/80">
            Mandia (ragi), indigenous rice, everyday dals and mustard oil have long been the backbone of the Odia kitchen —
            simple staples, cooked with care and passed down through generations.
          </p>
          <LangLink to="/odisha-heritage" data-testid="mobile-heritage-cta" className="mt-3 inline-flex min-h-[40px] items-center gap-1.5 text-[14px] font-700 text-[#E8B547]">
            Read our story<ArrowRight className="h-4 w-4" />
          </LangLink>
        </div>
      </section>

      {/* 8 — WHY AAHARNEST */}
      <section className="mt-10 px-4" data-testid="mobile-why">
        <h2 className="font-serif text-[22px] text-[#203B2C]">Why AaharNest?</h2>
        <div className="mt-3 overflow-hidden rounded-[20px] border border-[#E5E1D4] bg-white">
          <img src="/images/m/why-480.webp" alt="Jute sacks of millets, rice and lentils in a storehouse" loading="lazy" className="aspect-[16/8] w-full object-cover" />
          <ul className="divide-y divide-[#E5E1D4]">
            {WHY.map(([Icon, title, sub], i) => (
              <li key={title} className="flex gap-3 p-4" data-testid={`mobile-why-item-${i + 1}`}>
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#E9EDE4] text-[#174B36]"><Icon className="h-[18px] w-[18px]" strokeWidth={1.8} /></span>
                <span>
                  <span className="block text-[14.5px] font-700 text-[#203B2C]">{title}</span>
                  <span className="mt-0.5 block text-[13px] leading-relaxed text-[#637465]">{sub}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* 9 — COMBO PACKS */}
      {d.combos.length > 0 && (
        <section className="mt-10" data-testid="mobile-combos">
          <SectionHead title="Combo Packs" to="/combo-packs" testid="mobile-combos-all" />
          <LangLink to="/build-your-combo" data-testid="mobile-build-combo-cta"
            className="mx-4 mb-3 flex items-center justify-between rounded-2xl bg-[#174B36] px-4 py-3 text-white transition-transform duration-150 active:scale-[0.99]">
            <span><span className="block text-[14.5px] font-700">Build your own box</span><span className="block text-[12px] text-white/75">Millets, dals & spices · 5% off with 3, 10% off with 5</span></span>
            <ArrowRight className="h-5 w-5 text-[#E8B547]" />
          </LangLink>
          <div className="flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {d.combos.map((p) => {
              const items = String(p.net_quantity || "").split(", ").filter(Boolean);
              return (
                <LangLink key={p.slug} to={`/product/${p.slug}`} data-testid={`mobile-combo-${p.slug}`}
                  className="w-[78%] max-w-[300px] shrink-0 snap-start overflow-hidden rounded-[20px] border border-[#E5E1D4] bg-white">
                  <span className="relative block aspect-[16/10] bg-[#F8F6EF]">
                    <ProductImg p={p} sizes="(max-width: 768px) 80vw, 300px" alt={p.name} loading="lazy" className="h-full w-full object-cover" />
                    <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1 rounded-full bg-[#174B36] px-2 py-0.5 text-[10px] font-700 uppercase text-white"><Boxes className="h-3 w-3" />{items.length} items</span>
                  </span>
                  <span className="block p-3.5">
                    <span className="block font-serif text-[17px] leading-snug text-[#203B2C]">{p.name}</span>
                    <span className="mt-1 line-clamp-1 block text-[12px] text-[#637465]">{items.join(" · ")}</span>
                    <span className="mt-2 flex items-baseline gap-1.5">
                      <span className="text-[16px] font-800 text-[#174B36]">{inr(p.price)}</span>
                      {p.mrp > p.price && <span className="text-[12px] text-[#637465]/70 line-through">{inr(p.mrp)}</span>}
                      {p.mrp > p.price && <span className="text-[11.5px] font-700 text-[#B7861F]">Save {inr(p.mrp - p.price)}</span>}
                    </span>
                  </span>
                </LangLink>
              );
            })}
          </div>
        </section>
      )}

      {/* 10 — RECIPES & STORIES */}
      {(d.recipes.length > 0 || d.articles.length > 0) && (
        <section className="mt-10" data-testid="mobile-stories">
          <SectionHead title="Recipes & Food Stories" to="/recipes" testid="mobile-stories-all" />
          <div className="space-y-2.5 px-4">
            {[...d.recipes.map((r) => ({ ...r, to: `/recipes/${r.slug}`, meta: `Recipe${r.minutes ? ` · ${r.minutes} min` : ""}` })),
              ...d.articles.map((a) => ({ ...a, to: `/articles/${a.slug}`, meta: "Food story" }))].map((x) => (
              <LangLink key={x.to} to={x.to} data-testid={`mobile-story-${x.slug}`}
                className="flex items-center gap-3 rounded-2xl border border-[#E5E1D4] bg-white p-2.5 transition-transform duration-150 active:scale-[0.99]">
                <img src={x.image} alt="" loading="lazy" className="h-[68px] w-[68px] shrink-0 rounded-xl object-cover" />
                <span className="min-w-0">
                  <span className="flex items-center gap-1 text-[11px] font-700 uppercase tracking-wide text-[#B7861F]"><Clock className="h-3 w-3" />{x.meta}</span>
                  <span className="mt-0.5 line-clamp-2 block text-[14px] font-600 leading-snug text-[#203B2C]">{x.title}</span>
                </span>
              </LangLink>
            ))}
          </div>
        </section>
      )}

      <div className="mx-4 mt-8 flex items-center justify-center gap-2 rounded-2xl bg-[#E9EDE4] px-4 py-3 text-[12.5px] font-600 text-[#174B36]" data-testid="mobile-shipping-note">
        <PackageCheck className="h-4 w-4" />Free shipping on orders above ₹499
      </div>
    </div>
  );
}
