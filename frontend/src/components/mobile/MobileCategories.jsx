import { useEffect, useMemo, useRef, useState } from "react";
import {
  LayoutGrid, Wheat, Droplet, Flame, Layers, ArrowRight, Bean, Sprout, Candy, Coffee, Nut, Sunrise, Cookie,
  TreePalm, CookingPot, Leaf, Gift, BadgeCheck, Users, Truck,
} from "lucide-react";
import api from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useSiteOrigin } from "@/lib/siteOrigin";
import { LangLink } from "@/components/LangLink";
import { useSEO } from "@/components/common";
import { buildCategoriesIndexSeoArgs } from "@/lib/seoSchema";

/* One unique, category-accurate photo per category (dry staples only). */
const CARD_ART = {
  "organic-millets-grains": "millets", "organic-pulses-dals": "dals", "organic-super-seeds": "seeds",
  "organic-spices": "spices", "cold-pressed-oils": "oils", "natural-sweeteners": "sweeteners", "organic-tea": "tea",
  "organic-nuts": "nuts", "organic-flours": "flours", "organic-breakfast": "breakfast", "healthy-snacks": "snacks",
  "coconut-products": "coconut", "masala-blends": "masala", "wellness-foods": "wellness", combos: "combos",
};
const ICONS = {
  "organic-millets-grains": Wheat, "organic-pulses-dals": Bean, "organic-super-seeds": Sprout, "organic-spices": Flame,
  "cold-pressed-oils": Droplet, "natural-sweeteners": Candy, "organic-tea": Coffee, "organic-nuts": Nut,
  "organic-flours": Wheat, "organic-breakfast": Sunrise, "healthy-snacks": Cookie, "coconut-products": TreePalm,
  "masala-blends": CookingPot, "wellness-foods": Leaf, combos: Gift,
};
const BANNER_ART = { "organic-millets-grains": "b_millets", "organic-spices": "b_spices", "cold-pressed-oils": "b_oils" };
const BANNER_COPY = {
  "organic-millets-grains": { title: "Millets & Traditional Grains", sub: "Nutritious, naturally grown and rooted in Odisha.", cta: "Explore Millets" },
};

/* Filter chips are fixed groupings of the real category slugs; a chip only shows
   when at least one of its categories is live. */
const FILTERS = [
  { id: "all", label: "All", icon: LayoutGrid },
  { id: "grains", label: "Grains", icon: Wheat, slugs: ["organic-millets-grains", "organic-flours", "organic-breakfast"] },
  { id: "oils", label: "Oils", icon: Droplet, slugs: ["cold-pressed-oils", "coconut-products"] },
  { id: "spices", label: "Spices", icon: Flame, slugs: ["organic-spices", "masala-blends"] },
  { id: "traditional", label: "Traditional", icon: Layers, slugs: ["organic-millets-grains", "organic-pulses-dals", "organic-flours", "natural-sweeteners", "organic-super-seeds"] },
];

const TRUST = [[Leaf, "Transparent Sourcing"], [BadgeCheck, "Quality Assured"], [Users, "Supporting Local Producers"], [Truck, "Delivery Across India"]];

function KonarkArt({ className = "" }) {
  // Line illustration: Konark chariot wheel + temple silhouette (decorative)
  const spokes = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4);
  return (
    <svg viewBox="0 0 160 90" className={className} fill="none" stroke="#E8B547" strokeWidth="1" aria-hidden="true">
      <g opacity="0.75">
        <circle cx="34" cy="62" r="24" /><circle cx="34" cy="62" r="19" /><circle cx="34" cy="62" r="4" />
        {spokes.map((a) => <line key={a} x1={34 + 4 * Math.cos(a)} y1={62 + 4 * Math.sin(a)} x2={34 + 19 * Math.cos(a)} y2={62 + 19 * Math.sin(a)} />)}
        {spokes.map((a) => <circle key={`d${a}`} cx={34 + 12 * Math.cos(a + Math.PI / 8)} cy={62 + 12 * Math.sin(a + Math.PI / 8)} r="1.6" />)}
        <path d="M62 86 V70 H72 V58 Q72 50 80 44 Q86 30 98 20 Q110 30 116 44 Q124 50 124 58 V70 H134 V86" />
        <path d="M98 20 V12 M98 12 l8 3 -8 3" />
        <path d="M80 58 H116 M84 50 H112 M88 42 H108 M92 34 H104" opacity="0.7" />
        <path d="M134 74 H150 V86 M138 74 V66 Q142 60 146 66 V74" opacity="0.7" />
        <line x1="56" y1="86" x2="156" y2="86" />
        <path d="M128 18 q3 -2 6 0 q3 -2 6 0 M140 26 q2 -1.5 4 0 q2 -1.5 4 0" strokeWidth="0.8" />
      </g>
    </svg>
  );
}

function FeaturedBanner({ items }) {
  const ref = useRef(null);
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    if (items.length < 2) return;
    const id = setInterval(() => {
      const el = ref.current;
      if (!el) return;
      const next = (Math.round(el.scrollLeft / el.clientWidth) + 1) % items.length;
      el.scrollTo({ left: next * el.clientWidth, behavior: "smooth" });
    }, 5000);
    return () => clearInterval(id);
  }, [items.length]);
  if (!items.length) return null;
  return (
    <div className="relative mx-4 overflow-hidden rounded-[28px] shadow-[0_18px_40px_rgba(4,30,20,0.35)]" data-testid="featured-category-banner">
      <div ref={ref} onScroll={(e) => setIdx(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
        className="flex snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {items.map((c, i) => {
          const copy = BANNER_COPY[c.slug] || { title: c.name, sub: c.note, cta: `Explore ${c.name.replace(/^Organic\s+/i, "")}` };
          const art = BANNER_ART[c.slug];
          return (
            <LangLink key={c.slug} to={`/categories/${c.slug}`} data-testid={`featured-banner-${c.slug}`}
              className="relative block h-[250px] w-full shrink-0 snap-center min-[430px]:h-[270px]">
              {art
                ? <img src={`/images/m/${art}-640.webp`} srcSet={`/images/m/${art}-640.webp 640w, /images/m/${art}-1080.webp 1080w`} sizes="92vw" alt="" loading={i ? "lazy" : "eager"} className="absolute inset-0 h-full w-full object-cover" />
                : <img src={c.image || `/images/m/cc_${CARD_ART[c.slug] || "millets"}-400.webp`} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />}
              <div className="absolute inset-0 bg-gradient-to-r from-[#073B29]/95 via-[#073B29]/65 to-transparent" />
              <div className="relative flex h-full max-w-[72%] flex-col justify-center p-5 pb-8">
                <span className="w-fit rounded-full border border-white/20 bg-white/10 px-2.5 py-1 text-[10px] font-700 tracking-[0.16em] text-[#E8B547] backdrop-blur-sm">FEATURED CATEGORY</span>
                <h2 className="mt-2.5 font-serif text-[22px] leading-[1.08] text-white min-[390px]:text-[25px]" data-testid="featured-banner-title">{copy.title}</h2>
                {copy.sub && <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-snug text-white/85">{copy.sub}</p>}
                <span className="mt-3.5 inline-flex w-fit items-center gap-1.5 rounded-full bg-[#FFFDF7] px-4 py-2 text-[13px] font-700 text-[#174B36]">{copy.cta}<ArrowRight className="h-3.5 w-3.5" /></span>
              </div>
            </LangLink>
          );
        })}
      </div>
      {items.length > 1 && (
        <div className="pointer-events-none absolute bottom-3 left-1/2 flex -translate-x-1/2 gap-1.5 rounded-full bg-black/20 px-2 py-1 backdrop-blur-sm" data-testid="featured-banner-dots">
          {items.map((c, i) => <span key={c.slug} className={`h-1.5 rounded-full transition-[width,background-color] duration-300 ${i === idx ? "w-4 bg-[#C9EE8B]" : "w-1.5 bg-white/70"}`} />)}
        </div>
      )}
    </div>
  );
}

/* Mobile Categories page (< md) — "Nature-Tech Premium". Desktop keeps its grid. */
export function MobileCategories() {
  const { lang } = useI18n();
  const origin = useSiteOrigin();
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState("all");
  useSEO(buildCategoriesIndexSeoArgs({ categories: data?.categories, origin, lang }));
  useEffect(() => { api.get("/categories").then((r) => setData(r.data)).catch(() => setData({ categories: [], featured: [] })); }, []);

  const cats = useMemo(() => data?.categories || [], [data]);
  const live = new Set(cats.map((c) => c.slug));
  const chips = FILTERS.filter((f) => !f.slugs || f.slugs.some((s) => live.has(s)));
  const active = FILTERS.find((f) => f.id === filter);
  const shown = useMemo(() => (active?.slugs ? cats.filter((c) => active.slugs.includes(c.slug)) : cats), [cats, active]);
  const featured = (data?.featured || []).map((s) => cats.find((c) => c.slug === s)).filter(Boolean);
  // Grains / Oils / Spices chips swap the banner to their own category and photo
  const chipBanner = { grains: "organic-millets-grains", oils: "cold-pressed-oils", spices: "organic-spices" }[filter];
  const bannerItems = chipBanner && cats.find((c) => c.slug === chipBanner) ? [cats.find((c) => c.slug === chipBanner)] : featured;

  return (
    <div className="relative overflow-hidden bg-[#F8F4EA] text-[#172E24]" data-testid="mobile-categories-page">
      {/* green → ivory backdrop */}
      <div aria-hidden className="absolute inset-x-0 top-0 h-[560px] bg-[#073B29]">
        <img src="/images/m/bg_leaves-480.webp" alt="" className="absolute inset-0 h-full w-full object-cover opacity-50" />
        <div className="absolute inset-0 bg-gradient-to-b from-[#073B29]/30 via-[#0C3F2C]/80 to-[#F8F4EA]" />
      </div>

      <div className="relative">
        <section className="relative px-5 pt-3" data-testid="categories-title">
          <KonarkArt className="pointer-events-none absolute right-1 top-9 w-[40%] max-w-[160px] opacity-50" />
          <h1 className="relative z-10 font-serif text-[29px] leading-[1.1] text-white [text-shadow:0_2px_10px_rgba(7,59,41,0.8)] min-[390px]:text-[32px]">Explore Our <span className="text-[#E8B547]">Categories</span></h1>
          <p className="relative z-10 mt-1.5 max-w-[62%] text-[13.5px] leading-snug text-white/85">Authentic foods from Odisha's rich heritage</p>
          <span aria-hidden className="mt-2 block h-[2px] w-10 rounded-full bg-[#E8B547]" />
        </section>

        <div className="mt-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" data-testid="category-filter-chips">
          {chips.map((f) => {
            const on = f.id === filter;
            return (
              <button key={f.id} role="tab" aria-selected={on} onClick={() => setFilter(f.id)} data-testid={`category-chip-${f.id}`}
                className={`flex h-10 shrink-0 items-center gap-1.5 rounded-full px-4 text-[13.5px] font-600 transition-[background-color,color,border-color] duration-200 ${on ? "bg-[#C9EE8B] text-[#073B29]" : "border border-[#DDE8D5]/30 bg-white/10 text-white backdrop-blur-sm"}`}>
                <f.icon className="h-4 w-4" strokeWidth={1.8} />{f.label}
              </button>
            );
          })}
        </div>

        <div className="mt-4">
          {data === null ? <div className="mx-4 h-[250px] animate-pulse rounded-[28px] bg-white/10" /> : <FeaturedBanner key={chipBanner || "featured"} items={bannerItems} />}
        </div>

        <section className="mt-5 grid grid-cols-2 gap-3 px-4 min-[600px]:grid-cols-3" data-testid="category-grid">
          {data === null && Array.from({ length: 6 }).map((_, i) => <div key={i} className="aspect-[4/4.3] animate-pulse rounded-[26px] bg-white" />)}
          {shown.map((c) => {
            const Icon = ICONS[c.slug] || Leaf;
            const art = CARD_ART[c.slug];
            return (
              <LangLink key={c.slug} to={`/categories/${c.slug}`} data-testid={`category-card-${c.slug}`}
                className="group flex flex-col overflow-hidden rounded-[26px] border border-white bg-[#FFFDF7] p-2 shadow-[0_8px_24px_rgba(23,46,36,0.08)] transition-transform duration-200 active:scale-[0.97]">
                <span className="block aspect-[5/4] overflow-hidden rounded-[20px] bg-[#F8F4EA]">
                  <img src={c.image || (art ? `/images/m/cc_${art}-400.webp` : "")} alt={c.name} loading="lazy" className="h-full w-full object-cover transition-transform duration-500 group-active:scale-105" />
                </span>
                <span className="flex flex-1 items-center gap-2 px-1 pb-1 pt-2.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#DDE8D5]/70 text-[#174B36]"><Icon className="h-[18px] w-[18px]" strokeWidth={1.7} /></span>
                  <span className="min-w-0">
                    <span className="line-clamp-2 block text-[13px] font-700 leading-tight text-[#174B36]" data-testid={`category-card-name-${c.slug}`}>{c.name}</span>
                    <span className="mt-0.5 block text-[11px] text-[#65766B]" data-testid={`category-card-count-${c.slug}`}>{c.product_count} {c.product_count === 1 ? "Product" : "Products"}</span>
                  </span>
                </span>
              </LangLink>
            );
          })}
        </section>

        <section className="mx-4 mt-5 grid grid-cols-2 gap-y-3 rounded-[22px] border border-white bg-[#FFFDF7] p-3 shadow-[0_6px_18px_rgba(23,46,36,0.06)]" data-testid="categories-trust-strip">
          {TRUST.map(([Icon, label], i) => (
            <div key={label} className={`flex items-center gap-2 px-2 ${i % 2 === 0 ? "border-r border-[#DDE8D5]" : ""}`}>
              <Icon className="h-[22px] w-[22px] shrink-0 text-[#174B36]" strokeWidth={1.6} />
              <span className="text-[12px] font-600 leading-tight text-[#172E24]">{label}</span>
            </div>
          ))}
        </section>

        <LangLink to="/odisha-heritage" data-testid="taste-of-odisha-banner"
          className="relative mx-4 mb-6 mt-5 block overflow-hidden rounded-[26px] shadow-[0_14px_32px_rgba(4,30,20,0.25)]">
          <img src="/images/m/b_konark-640.webp" srcSet="/images/m/b_konark-640.webp 640w, /images/m/b_konark-1080.webp 1080w" sizes="92vw"
            alt="Konark Sun Temple and its stone chariot wheel at golden hour" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#073B29]/95 via-[#073B29]/70 to-transparent" />
          <div className="relative max-w-[68%] p-5">
            <h2 className="font-serif text-[24px] leading-tight text-white">A Taste of Odisha</h2>
            <span aria-hidden className="mt-1.5 block h-[2px] w-10 rounded-full bg-[#E8B547]" />
            <p className="mt-2 text-[12.5px] leading-snug text-white/85">Discover regional food traditions and stories from our local producers.</p>
            <span className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[#FFFDF7] px-4 py-2 text-[13px] font-700 text-[#174B36]">Explore Odisha Foods<ArrowRight className="h-3.5 w-3.5" /></span>
          </div>
        </LangLink>
      </div>
    </div>
  );
}
