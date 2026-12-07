import { useEffect, useMemo, useState } from "react";
import { motion, AnimatePresence, useMotionValue, useTransform, animate } from "framer-motion";
import { Sparkles, ShoppingBag, ArrowRight, Hand, Leaf, Flame } from "lucide-react";
import { toast } from "sonner";
import api from "@/lib/api";
import { useCart } from "@/context/CartContext";
import { LangLink, useLangNavigate } from "@/components/LangLink";
import { ProductImg } from "@/components/ProductImg";
import { categoryIcon } from "@/lib/categoryIcons";

/* Mobile-only (< md) "pocket pantry" showcase. Renders nothing on tablet/desktop.
   Uses only real catalogue data from the public APIs. */

function useIsMobile() {
  const q = "(max-width: 767px)";
  const [m, setM] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return m;
}

function CountUp({ to, testid }) {
  const v = useMotionValue(0);
  const r = useTransform(v, (x) => Math.round(x));
  const [n, setN] = useState(0);
  useEffect(() => {
    const c = animate(v, to, { duration: 1.6, ease: [0.16, 1, 0.3, 1] });
    const u = r.on("change", setN);
    return () => { c.stop(); u(); };
  }, [to, v, r]);
  return <span data-testid={testid}>{n}</span>;
}

const inr = (n) => `₹${Number(n || 0).toLocaleString("en-IN")}`;

function SwipeCard({ p, depth, onSwipe, onAdd }) {
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-220, 220], [-16, 16]);
  const likeOp = useTransform(x, [30, 120], [0, 1]);
  const nextOp = useTransform(x, [-120, -30], [1, 0]);
  const top = depth === 0;
  return (
    <motion.div
      className="absolute inset-0 touch-pan-y"
      style={top ? { x, rotate, zIndex: 10 } : { zIndex: 10 - depth }}
      initial={{ scale: 0.86, y: 40, opacity: 0 }}
      animate={{ scale: 1 - depth * 0.06, y: depth * 16, opacity: depth > 2 ? 0 : 1 }}
      exit={{ x: x.get() >= 0 ? 420 : -420, opacity: 0, rotate: x.get() >= 0 ? 22 : -22, transition: { duration: 0.35 } }}
      transition={{ type: "spring", stiffness: 260, damping: 26 }}
      drag={top ? "x" : false}
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.9}
      onDragEnd={(_, info) => { if (Math.abs(info.offset.x) > 90 || Math.abs(info.velocity.x) > 500) onSwipe(info.offset.x > 0 ? "right" : "left"); }}
      data-testid={top ? "mobile-swipe-card-top" : undefined}
    >
      <div className="relative h-full overflow-hidden rounded-[28px] border border-white/25 bg-white/10 shadow-[0_30px_60px_-20px_rgba(0,0,0,0.55)] backdrop-blur-xl">
        <ProductImg p={p} sizes="(max-width: 768px) 85vw, 360px" alt={p.name} draggable={false} className="absolute inset-0 h-full w-full select-none object-cover" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#0b2a1d] via-[#0b2a1d]/40 to-transparent" />
        {top && <>
          <motion.span style={{ opacity: likeOp }} className="absolute left-5 top-6 rotate-[-12deg] rounded-xl border-2 border-amber px-3 py-1 text-sm font-800 uppercase tracking-widest text-amber">Add to bag</motion.span>
          <motion.span style={{ opacity: nextOp }} className="absolute right-5 top-6 rotate-[12deg] rounded-xl border-2 border-cream px-3 py-1 text-sm font-800 uppercase tracking-widest text-cream">Next</motion.span>
        </>}
        <div className="absolute left-4 top-4 flex flex-col gap-1.5">
          {p.deal?.live && <span className="rounded-full bg-amber px-2.5 py-1 text-[10px] font-800 uppercase tracking-wide text-charcoal">{p.deal.badge || "Deal"}</span>}
          {p.discount > 0 && <span className="w-fit rounded-full bg-forest px-2.5 py-1 text-[11px] font-800 text-cream">{p.discount}% off</span>}
        </div>
        <div className="absolute inset-x-0 bottom-0 p-5 text-cream">
          <p className="text-[11px] font-700 uppercase tracking-[0.22em] text-cream/70">{(p.category || "").replace(/-/g, " ")}</p>
          <h3 className="mt-1 font-serif text-[26px] leading-tight">{p.name}</h3>
          <div className="mt-3 flex items-center justify-between gap-3">
            <div>
              <span className="text-2xl font-800">{inr(p.price)}</span>
              {p.mrp > p.price && <span className="ml-2 text-sm text-cream/60 line-through">{inr(p.mrp)}</span>}
              {p.pack_size && <div className="text-xs text-cream/70">{p.pack_size}</div>}
            </div>
            {top && (
              <div className="flex gap-2">
                <LangLink to={`/product/${p.slug}`} className="rounded-full border border-white/40 bg-white/15 px-4 py-2.5 text-sm font-700 backdrop-blur-md" data-testid="mobile-swipe-view">View</LangLink>
                <button onClick={onAdd} disabled={p.out_of_stock || p.stock <= 0} className="flex items-center gap-1.5 rounded-full bg-amber px-4 py-2.5 text-sm font-800 text-charcoal shadow-lg active:scale-95 disabled:opacity-50" data-testid="mobile-swipe-add">
                  <ShoppingBag className="h-4 w-4" />{p.out_of_stock || p.stock <= 0 ? "Sold out" : "Add"}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}

function Marquee({ items, reverse }) {
  const row = [...items, ...items];
  return (
    <div className="relative overflow-hidden [mask-image:linear-gradient(90deg,transparent,black_12%,black_88%,transparent)]">
      <div className={`flex w-max gap-3 ${reverse ? "an-marquee-rev" : "an-marquee"}`}>
        {row.map((c, i) => {
          const Icon = categoryIcon(c.slug);
          return (
            <LangLink key={`${c.slug}-${i}`} to={`/categories/${c.slug}`} data-testid={i < items.length ? `mobile-marquee-${c.slug}` : undefined}
              className="flex items-center gap-2 rounded-full border border-white/20 bg-white/10 py-1.5 pl-1.5 pr-4 text-sm font-600 text-cream backdrop-blur-md">
              <span className="relative h-8 w-8 overflow-hidden rounded-full">
                {c.image ? <img src={c.image} alt="" className="h-full w-full object-cover" /> : <Icon className="m-1.5 h-5 w-5" />}
              </span>
              {c.name}
            </LangLink>
          );
        })}
      </div>
    </div>
  );
}

export default function MobileShowcase({ categories = [] }) {
  const isMobile = useIsMobile();
  const { add } = useCart();
  const navigate = useLangNavigate();
  const [products, setProducts] = useState([]);
  const [total, setTotal] = useState(0);
  const [i, setI] = useState(0);
  const [aisle, setAisle] = useState(null);

  useEffect(() => {
    if (!isMobile) return;
    api.get("/products").then(({ data }) => {
      const list = (data.products || []).filter((p) => p.image);
      setTotal((data.products || []).length);
      // Live deals and top sellers first, then everything else, interleaved by category
      list.sort((a, b) => (b.deal?.live ? 2 : 0) + (b.featured ? 1 : 0) - ((a.deal?.live ? 2 : 0) + (a.featured ? 1 : 0)));
      setProducts(list);
    }).catch(() => {});
  }, [isMobile]);

  const cats = useMemo(() => categories.filter((c) => c.slug), [categories]);
  const aisleCat = aisle || cats[0]?.slug;
  const aisleItems = useMemo(() => products.filter((p) => p.category === aisleCat).slice(0, 8), [products, aisleCat]);
  const deals = products.filter((p) => p.deal?.live).length;

  if (!isMobile || products.length === 0) return null;
  const deck = [0, 1, 2].map((d) => products[(i + d) % products.length]);

  const swipe = async (dir) => {
    const p = products[i % products.length];
    setI((n) => n + 1);
    if (dir === "right" && !(p.out_of_stock || p.stock <= 0)) {
      try { await add(p.slug, 1, false); toast.success(`${p.name} added to your bag`); } catch { /* toast shown by cart */ }
    }
  };

  return (
    <section className="relative mt-8 overflow-hidden bg-[#0b2a1d] pb-12 pt-10 text-cream md:hidden" data-testid="mobile-showcase">
      {/* animated aurora backdrop */}
      <motion.div aria-hidden className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-[#2f7d57] opacity-50 blur-3xl"
        animate={{ x: [0, 60, -20, 0], y: [0, 40, 80, 0] }} transition={{ duration: 16, repeat: Infinity, ease: "easeInOut" }} />
      <motion.div aria-hidden className="pointer-events-none absolute -right-20 top-40 h-64 w-64 rounded-full bg-amber opacity-30 blur-3xl"
        animate={{ x: [0, -50, 10, 0], y: [0, -30, 50, 0] }} transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }} />
      <motion.div aria-hidden className="pointer-events-none absolute bottom-0 left-10 h-56 w-56 rounded-full bg-[#7fb89a] opacity-25 blur-3xl"
        animate={{ scale: [1, 1.25, 1] }} transition={{ duration: 10, repeat: Infinity, ease: "easeInOut" }} />
      <div aria-hidden className="grain pointer-events-none absolute inset-0 opacity-40" />

      <div className="relative px-5">
        <motion.div initial={{ opacity: 0, y: 16 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ duration: 0.6 }}>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-[11px] font-700 uppercase tracking-[0.2em] backdrop-blur-md" data-testid="mobile-showcase-badge">
            <Sparkles className="h-3.5 w-3.5 text-amber" />Mobile exclusive
          </span>
          <h2 className="mt-3 font-serif text-[34px] leading-[1.05]">Your pantry,<br /><span className="bg-gradient-to-r from-amber via-[#f6d58a] to-[#9fd3b5] bg-clip-text text-transparent">in your pocket.</span></h2>
          <p className="mt-2 text-sm text-cream/70">Swipe right to add to your bag, left to see the next pick.</p>
        </motion.div>

        {/* live stats */}
        <div className="mt-5 grid grid-cols-3 gap-2.5" data-testid="mobile-showcase-stats">
          {[[total, "Products", Leaf], [cats.length, "Categories", Sparkles], [deals, "Live deals", Flame]].map(([n, l, I], k) => (
            <motion.div key={l} initial={{ opacity: 0, y: 12 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ delay: 0.1 * k }}
              className="rounded-2xl border border-white/15 bg-white/[0.07] p-3 backdrop-blur-md">
              <I className="h-4 w-4 text-amber" />
              <div className="mt-1 text-2xl font-800"><CountUp to={n} testid={`mobile-stat-${l.toLowerCase().replace(" ", "-")}`} /></div>
              <div className="text-[11px] text-cream/65">{l}</div>
            </motion.div>
          ))}
        </div>

        {/* swipe deck */}
        <div className="relative mx-auto mt-8 h-[440px] w-full max-w-sm" data-testid="mobile-swipe-deck">
          <AnimatePresence initial={false}>
            {deck.slice().reverse().map((p, ri) => {
              const depth = deck.length - 1 - ri;
              return <SwipeCard key={`${p.slug}-${i + depth}`} p={p} depth={depth} onSwipe={swipe} onAdd={() => swipe("right")} />;
            })}
          </AnimatePresence>
        </div>
        <div className="mt-5 flex items-center justify-center gap-3 text-xs text-cream/60">
          <motion.span animate={{ x: [-6, 6, -6] }} transition={{ duration: 2.2, repeat: Infinity }}><Hand className="h-4 w-4" /></motion.span>
          <span data-testid="mobile-swipe-counter">{(i % products.length) + 1} / {products.length}</span>
          <button onClick={() => setI((n) => n + 1)} className="rounded-full border border-white/25 bg-white/10 px-3 py-1 font-600 text-cream backdrop-blur" data-testid="mobile-swipe-next">Next</button>
        </div>
      </div>

      {/* category ribbons */}
      {cats.length > 0 && (
        <div className="relative mt-10 space-y-3" data-testid="mobile-category-marquee">
          <Marquee items={cats.slice(0, Math.ceil(cats.length / 2))} />
          <Marquee items={cats.slice(Math.ceil(cats.length / 2))} reverse />
        </div>
      )}

      {/* aisle explorer */}
      <div className="relative mt-10 px-5" data-testid="mobile-aisle">
        <h3 className="font-serif text-2xl">Walk the aisles</h3>
        <div className="-mx-5 mt-3 flex gap-2 overflow-x-auto px-5 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {cats.map((c) => (
            <button key={c.slug} onClick={() => setAisle(c.slug)} data-testid={`mobile-aisle-tab-${c.slug}`}
              className={`relative shrink-0 rounded-full px-4 py-2 text-sm font-600 transition-colors ${aisleCat === c.slug ? "text-charcoal" : "text-cream/75"}`}>
              {aisleCat === c.slug && <motion.span layoutId="aisle-pill" className="absolute inset-0 rounded-full bg-amber" transition={{ type: "spring", stiffness: 380, damping: 30 }} />}
              <span className="relative">{c.name}</span>
            </button>
          ))}
        </div>
        <div className="-mx-5 mt-4 flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-smooth px-5 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <AnimatePresence mode="popLayout">
            {aisleItems.map((p, k) => (
              <motion.div key={p.slug} layout initial={{ opacity: 0, y: 24, rotate: -3 }} animate={{ opacity: 1, y: 0, rotate: 0 }} exit={{ opacity: 0, scale: 0.9 }} transition={{ delay: k * 0.05 }}
                className="w-40 shrink-0 snap-start">
                <LangLink to={`/product/${p.slug}`} className="block overflow-hidden rounded-3xl border border-white/15 bg-white/[0.08] backdrop-blur-md active:scale-[0.98]" data-testid={`mobile-aisle-item-${p.slug}`}>
                  <div className="aspect-square overflow-hidden"><ProductImg p={p} sizes="160px" alt={p.name} loading="lazy" className="h-full w-full object-cover" /></div>
                  <div className="p-3"><p className="line-clamp-2 text-sm font-600 leading-snug">{p.name}</p><p className="mt-1 text-sm font-800 text-amber">{inr(p.price)}</p></div>
                </LangLink>
              </motion.div>
            ))}
          </AnimatePresence>
          {aisleItems.length === 0 && <p className="text-sm text-cream/60">New arrivals coming soon.</p>}
        </div>
        <button onClick={() => navigate(`/categories/${aisleCat}`)} className="mt-5 flex w-full items-center justify-center gap-2 rounded-full bg-cream py-3.5 text-sm font-800 text-forest shadow-xl active:scale-[0.98]" data-testid="mobile-aisle-cta">
          Explore the full aisle <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </section>
  );
}
