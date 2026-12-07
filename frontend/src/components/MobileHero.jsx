import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Leaf, ShieldCheck, Sprout, Truck, ChevronRight } from "lucide-react";
import api from "@/lib/api";
import { MediaImg } from "@/lib/media";
import { ProductImg } from "@/components/ProductImg";
import { LangLink } from "@/components/LangLink";

/* Mobile-only (< md) home blocks matching the approved mobile reference.
   All imagery comes from the live catalogue (product/category photos) — no stock produce. */

const TRUST = [
  [Leaf, "Naturally Sourced"],
  [ShieldCheck, "Quality Checked"],
  [Sprout, "Support Local Farmers"],
  [Truck, "Pan-India Delivery"],
];
const short = (n = "") => n.replace(/^Organic\s+/i, "").replace(/\s*&.*$/, "").replace(/Cold-Pressed\s+/i, "");

export function MobileHero({ categories = [] }) {
  const [products, setProducts] = useState([]);
  useEffect(() => { api.get("/products").then(({ data }) => setProducts(data.products || [])).catch(() => {}); }, []);
  // Hero: rotate through real product photography (millets/grains first).
  const slides = useMemo(() => {
    const pick = products.filter((p) => p.image && /millet|grain|rice|dal|flour/i.test(`${p.category} ${p.name}`));
    return (pick.length ? pick : products.filter((p) => p.image)).slice(0, 3);
  }, [products]);
  const [i, setI] = useState(0);
  useEffect(() => {
    if (slides.length < 2 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
    const t = setInterval(() => setI((x) => (x + 1) % slides.length), 5000);
    return () => clearInterval(t);
  }, [slides.length]);
  const cats = categories.filter((c) => c.slug && c.slug !== "combos").slice(0, 4);
  const heritageImg = (categories.find((c) => c.slug === "organic-spices") || categories[0] || {}).image;

  return (
    <div className="md:hidden" data-testid="mobile-home">
      {/* Hero */}
      <section className="px-4 pt-3" data-testid="mobile-hero">
        <div className="relative h-[210px] overflow-hidden rounded-[20px] bg-[#203B2C]">
          {slides.map((p, k) => (
            <ProductImg key={p.slug} p={p} alt={p.name} width="800" height="420" sizes="(max-width: 768px) 100vw, 480px" loading={k ? "lazy" : "eager"} fetchPriority={k === 0 ? "high" : undefined} decoding={k === 0 ? "sync" : "async"}
              className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-700 ${k === i ? "opacity-100" : "opacity-0"}`} />
          ))}
          <div className="absolute inset-0 bg-gradient-to-r from-[#174B36]/95 via-[#174B36]/70 to-transparent" />
          <div className="relative flex h-full flex-col justify-center p-5 text-white">
            <h1 className="font-sans text-[26px] font-800 leading-[1.12]" data-testid="mobile-hero-title">Authentic<br />Odisha Foods</h1>
            <p className="mt-1.5 text-[14px] leading-snug text-white/90">From Local Farmers<br />to Your Home</p>
            <LangLink to="/shop" data-testid="mobile-hero-cta"
              className="mt-3 inline-flex h-10 w-fit items-center gap-1.5 rounded-full bg-[#3E8E4F] px-4 text-[14px] font-700 text-white shadow-md active:scale-[0.98]">
              Shop Now <ArrowRight className="h-4 w-4" />
            </LangLink>
          </div>
          {slides.length > 1 && (
            <div className="absolute bottom-1 left-1/2 flex -translate-x-1/2 gap-0.5" data-testid="mobile-hero-dots">
              {slides.map((p, k) => (
                <button key={p.slug} aria-label={`Slide ${k + 1}`} onClick={() => setI(k)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full">
                  <span className={`h-2 w-2 rounded-full transition-all ${k === i ? "bg-white" : "bg-white/50"}`} />
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Trust row */}
      <ul className="mx-4 mt-3 grid grid-cols-4 gap-1 rounded-2xl bg-white px-1 py-3 shadow-[0_1px_6px_rgba(23,75,54,0.06)]" data-testid="mobile-trust-indicators">
        {TRUST.map(([I, label]) => (
          <li key={label} className="flex flex-col items-center gap-1.5 text-center">
            <I className="h-6 w-6 text-[#3E8E4F]" strokeWidth={1.8} />
            <span className="px-0.5 text-[11px] leading-tight text-[#203B2C]">{label}</span>
          </li>
        ))}
      </ul>

      {/* Shop by Category */}
      {cats.length > 0 && (
        <section className="mt-5 px-4" data-testid="mobile-shop-by-category">
          <div className="flex items-center justify-between">
            <h2 className="font-sans text-[18px] font-800 text-[#203B2C]">Shop by Category</h2>
            <LangLink to="/categories" className="inline-flex min-h-[40px] items-center gap-1 text-[13px] font-600 text-[#174B36]" data-testid="mobile-category-view-all">View All <ArrowRight className="h-3.5 w-3.5" /></LangLink>
          </div>
          <div className="mt-3 grid grid-cols-4 gap-2.5">
            {cats.map((c) => (
              <LangLink key={c.slug} to={`/categories/${c.slug}`} className="text-center" data-testid={`mobile-category-${c.slug}`}>
                <span className="block aspect-square overflow-hidden rounded-2xl bg-[#E9EDE4]">
                  {c.image && <MediaImg src={c.image} alt="" loading="lazy" width="160" height="160" sizes="88px" className="h-full w-full object-cover" />}
                </span>
                <span className="mt-1.5 block truncate text-[12.5px] font-600 text-[#203B2C]">{short(c.name)}</span>
              </LangLink>
            ))}
          </div>
        </section>
      )}

      {/* Heritage card */}
      <LangLink to="/categories" data-testid="mobile-heritage"
        className="relative mx-4 mt-5 flex h-[130px] items-center overflow-hidden rounded-[20px] bg-gradient-to-r from-[#F3E3BE] to-[#EBC77E]">
        {heritageImg && <img src={heritageImg} alt="" loading="lazy" className="absolute right-0 top-0 h-full w-[48%] object-cover [mask-image:linear-gradient(to_right,transparent,black_35%)]" />}
        <div className="relative z-10 max-w-[62%] p-4">
          <h3 className="font-sans text-[18px] font-800 leading-[1.15] text-[#203B2C]">Discover Odisha's<br />Food Heritage</h3>
          <p className="mt-1 text-[12px] text-[#203B2C]/80">Traditional grains, spices and more</p>
        </div>
        <span className="absolute bottom-3 right-3 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-[#203B2C] text-white"><ChevronRight className="h-4 w-4" /></span>
      </LangLink>
    </div>
  );
}

/* Mobile Categories grid (< md): photo card + name + live product count */
export function MobileCategoryGrid({ cats }) {
  const [counts, setCounts] = useState({});
  useEffect(() => {
    api.get("/products").then(({ data }) => {
      const m = {};
      (data.products || []).forEach((p) => { m[p.category] = (m[p.category] || 0) + 1; });
      setCounts(m);
    }).catch(() => {});
    api.get("/products?combo=true").then(({ data }) => setCounts((m) => ({ ...m, combos: (data.products || []).length }))).catch(() => {});
  }, []);
  return (
    <div className="md:hidden">
    <h2 className="px-4 pb-1 font-sans text-[22px] font-800 text-[#203B2C]" data-testid="mobile-categories-title">Categories</h2>
    <div className="grid grid-cols-2 gap-3 px-4 pb-4 pt-2" data-testid="mobile-categories-grid">
      {cats.map((c) => (
        <LangLink key={c.slug} to={`/categories/${c.slug}`} data-testid={`mobile-cat-card-${c.slug}`}
          className="overflow-hidden rounded-2xl border border-[#E9EDE4] bg-white shadow-[0_1px_6px_rgba(23,75,54,0.06)] active:scale-[0.98]">
          <span className="block aspect-[4/3] overflow-hidden bg-[#E9EDE4]">{c.image && <img src={c.image} alt="" loading="lazy" className="h-full w-full object-cover" />}</span>
          <span className="block p-3">
            <span className="line-clamp-2 block text-[14px] font-700 leading-snug text-[#203B2C]">{c.name}</span>
            <span className="mt-0.5 block text-[12px] text-[#637465]">{counts[c.slug] != null ? `${counts[c.slug]} Products` : "\u00a0"}</span>
          </span>
        </LangLink>
      ))}
    </div>
    </div>
  );
}
