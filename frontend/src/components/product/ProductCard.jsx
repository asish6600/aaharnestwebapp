/**
 * ProductCard — the ONE product tile used across AaharNest (home rails, shop, category,
 * search/filter results, deals, best sellers, new arrivals, related products, wishlist).
 * Change the design here (and the tokens below) and it changes everywhere.
 *
 * All data is real catalogue data: price/mrp/discount from the API, coins from the public
 * coins programme rules, stock from the product, wishlist + cart through the existing APIs.
 */
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Heart, Plus, Minus, Check, Loader2, Coins, Leaf } from "lucide-react";
import { toast } from "sonner";
import api, { inr, apiError } from "@/lib/api";
import { LangLink } from "@/components/LangLink";
import { ProductImg } from "@/components/ProductImg";
import { PackBrandTag } from "@/components/Logo";
import { useCart } from "@/context/CartContext";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/lib/i18n";
import { useCoinsConfig, coinsFor } from "@/lib/coins";
import { DealClock } from "@/components/cards";
import "@/components/product/product-card.css";

/* Shared design tokens (brand palette). */
export const PC = {
  deep: "#073B29", green: "#174B36", emerald: "#00A86B", gold: "#E8B547",
  ivory: "#F8F4EA", card: "#FFFDF7", text: "#172E24", muted: "#65766B",
};
/** The one product grid: 2 columns on phones, 3 on tablets, 4 on desktop. */
export const PRODUCT_GRID = "grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-4 lg:gap-5";

/** Wishlist slugs for the signed-in customer, shared by every card (one request). */
function useWishlist() {
  const { isAuthed } = useAuth();
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["wishlist-slugs"],
    queryFn: () => api.get("/me/wishlist").then((r) => (r.data.wishlist || []).map((p) => p.slug)),
    enabled: !!isAuthed, staleTime: 60 * 1000, retry: false,
  });
  const slugs = isAuthed ? data || [] : [];
  const set = (fn) => qc.setQueryData(["wishlist-slugs"], (old = []) => fn(old));
  return { slugs, set, isAuthed };
}

function CoinsChip({ price, slug }) {
  const cfg = useCoinsConfig();
  const n = coinsFor(price, cfg);
  if (!n) return null;
  return (
    <span className="pc-coins inline-flex w-fit items-center gap-1 rounded-full bg-[#E8B547]/[0.14] px-2 py-[2px] text-[11px] font-700 text-[#8A6212] ring-1 ring-[#E8B547]/40"
      data-testid={`coins-${slug}`} title={`Earn ${n} AaharNest Coins on this item`}>
      <Coins className="h-3 w-3 text-[#C9921A]" aria-hidden />Earn {n} Coins
    </span>
  );
}

export function ProductCard({ p, className = "", titleAs: TitleTag = "h3" }) {
  const { cart, add, update, remove } = useCart();
  const { t } = useI18n();
  const wl = useWishlist();
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  const [pop, setPop] = useState(false);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);

  const soldOut = p.out_of_stock || p.stock <= 0;
  const deal = p.deal || null;
  const wished = wl.slugs.includes(p.slug);
  const line = (cart?.items || []).find((i) => i.slug === p.slug);
  const qty = line?.qty || 0;
  const maxQty = typeof p.stock === "number" && p.stock > 0 ? p.stock : 99;
  const hasMrp = p.mrp > p.price;
  const seller = p.seller_name || p.brand || "AaharNest Farm Direct";

  const toggleWish = async (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!wl.isAuthed) { toast("Sign in to save to your wishlist"); return; }
    try {
      if (wished) { wl.set((s) => s.filter((x) => x !== p.slug)); await api.delete(`/me/wishlist/${p.slug}`); }
      else { wl.set((s) => [...s, p.slug]); setPop(true); await api.post("/me/wishlist", { product_slug: p.slug }); toast.success("Saved to wishlist"); }
    } catch (err) { wl.set((s) => (wished ? [...s, p.slug] : s.filter((x) => x !== p.slug))); toast.error(apiError(err)); }
  };

  const addOne = async () => {
    if (busy || soldOut) return;
    setBusy(true);
    await add(p.slug, 1, false);
    setBusy(false); setAdded(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setAdded(false), 1400);
  };
  const step = async (d) => {
    if (busy) return;
    setBusy(true);
    if (qty + d <= 0) await remove(p.slug); else await update(p.slug, Math.min(maxQty, qty + d));
    setBusy(false);
  };

  return (
    <article className={`pc group relative flex h-full min-w-0 flex-col overflow-hidden rounded-[18px] bg-[#FFFDF7] ring-1 ring-[#073B29]/[0.08] shadow-[0_1px_2px_rgba(7,59,41,0.05),0_8px_24px_-12px_rgba(7,59,41,0.18)] transition-[transform,box-shadow] duration-300 ease-out md:hover:-translate-y-1 md:hover:shadow-[0_2px_4px_rgba(7,59,41,0.05),0_22px_40px_-18px_rgba(7,59,41,0.35)] ${className}`}
      data-testid={`product-card-${p.slug}`}>
      {/* IMAGE */}
      <LangLink to={`/product/${p.slug}`} className="pc-media relative block aspect-[6/5] overflow-hidden bg-gradient-to-b from-[#F8F4EA] to-[#EEE7D6] min-[400px]:aspect-[4/3] sm:aspect-square"
        data-testid={`product-link-${p.slug}`} aria-label={p.name}>
        <ProductImg p={p} alt={p.name} loading="lazy" width="400" height="400" sizes="(max-width: 768px) 50vw, (max-width: 1024px) 33vw, 25vw" className="pc-img h-full w-full object-cover" />
        <span className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[rgba(7,59,41,0.18)] to-transparent" aria-hidden />
        <PackBrandTag className="absolute bottom-1.5 right-1.5 z-[1]" compact />
        {soldOut && <span className="absolute inset-x-0 bottom-0 z-[2] bg-[#073B29]/85 py-1 text-center text-[11px] font-700 uppercase tracking-wide text-white backdrop-blur-sm">{t("common.outOfStock")}</span>}
      </LangLink>

      {/* badges + wishlist (over the image) */}
      <div className="pointer-events-none absolute left-2 top-2 z-[2] flex flex-col items-start gap-1">
        {p.discount > 0 && (
          <span className="rounded-full bg-gradient-to-r from-[#174B36] to-[#00A86B] px-2 py-[3px] text-[11px] font-800 uppercase leading-none tracking-wide text-white shadow-[0_4px_10px_-4px_rgba(0,168,107,.7)]"
            data-testid={`discount-badge-${p.slug}`}>{p.discount}% {t("common.off")}</span>
        )}
        {deal?.live && <span className="rounded-full bg-[#E8B547] px-2 py-[3px] text-[11px] font-800 uppercase leading-none tracking-wide text-[#172E24] shadow-sm" data-testid={`deal-badge-${p.slug}`}>{deal.badge}</span>}
        {deal?.ended && <span className="rounded-full bg-[#172E24]/80 px-2 py-[3px] text-[11px] font-700 uppercase leading-none text-white" data-testid={`deal-ended-${p.slug}`}>Deal ended</span>}
      </div>
      <button type="button" onClick={toggleWish} aria-pressed={wished} aria-label={wished ? "Remove from wishlist" : "Add to wishlist"} data-testid={`wishlist-${p.slug}`}
        className="absolute right-2 top-2 z-[2] flex h-10 w-10 items-center justify-center rounded-full bg-white/80 shadow-[0_4px_12px_-4px_rgba(7,59,41,.35)] ring-1 ring-white/70 backdrop-blur-md transition-[transform,background-color] duration-200 hover:bg-white active:scale-90 md:h-9 md:w-9">
        <Heart onAnimationEnd={() => setPop(false)} className={`h-4 w-4 transition-colors duration-200 ${wished ? "fill-[#E5484D] text-[#E5484D]" : "text-[#65766B]"} ${pop ? "pc-heart-pop" : ""}`} />
      </button>

      {/* INFO */}
      <div className="flex flex-1 flex-col px-2.5 pb-2.5 pt-2 sm:px-3.5 sm:pb-3.5 sm:pt-3">
        <p className="flex min-w-0 items-center gap-1 text-[11px] font-700 uppercase tracking-[0.09em] text-[#65766B]">
          <Leaf className="h-2.5 w-2.5 shrink-0 text-[#00A86B]" aria-hidden /><span className="truncate">{seller}</span>
        </p>
        <LangLink to={`/product/${p.slug}`} className="mt-1 block">
          <TitleTag className="line-clamp-2 min-h-[2.5em] text-[13px] font-600 leading-[1.25] text-[#172E24] transition-colors duration-200 group-hover:text-[#174B36] sm:text-[14.5px]">{p.name}</TitleTag>
        </LangLink>
        {p.odia_name
          ? <p className="mt-0.5 truncate font-serif text-[11.5px] italic leading-tight text-[#174B36]/80" data-testid={`product-odia-name-${p.slug}`}>{p.odia_name}</p>
          : <p className="mt-0.5 h-[14px]" aria-hidden />}
        {p.pack_size && <span className="mt-1.5 w-fit rounded-md bg-[#F8F4EA] px-1.5 py-[2px] text-[11px] font-600 text-[#65766B] ring-1 ring-[#073B29]/[0.06]" data-testid={`pack-size-${p.slug}`}>{p.pack_size}</span>}

        <div className="mt-auto pt-2">
          <div className="flex flex-wrap items-baseline gap-x-1.5">
            <span className="text-[16px] font-800 leading-none tracking-tight text-[#073B29] sm:text-[18px]" data-testid={`price-${p.slug}`}>{inr(p.price)}</span>
            {hasMrp && <span className="text-[11.5px] font-500 text-[#65766B]/75 line-through" data-testid={`mrp-${p.slug}`}>{inr(p.mrp)}</span>}
          </div>
          <div className="mt-1.5 flex min-h-[18px] flex-wrap items-center gap-1.5">
            <CoinsChip price={p.price} slug={p.slug} />
            {deal?.live && <DealClock endsAt={deal.ends_at} className="text-[11px]" />}
          </div>

          {/* ACTION */}
          <div className="mt-2 h-10">
            {qty > 0 && !added ? (
              <div className="pc-qty grid h-full grid-cols-[2.25rem_1fr_2.25rem] items-center rounded-full bg-[#073B29]/[0.05] ring-1 ring-[#174B36]/25" data-testid={`qty-stepper-${p.slug}`}>
                <button type="button" onClick={() => step(-1)} disabled={busy} aria-label="Decrease quantity" data-testid={`qty-dec-${p.slug}`}
                  className="pc-step flex h-full items-center justify-center rounded-l-full text-[#174B36] hover:bg-[#174B36]/10 disabled:opacity-50"><Minus className="h-4 w-4" /></button>
                <span className="text-center text-[13.5px] font-800 tabular-nums text-[#073B29]" data-testid={`qty-value-${p.slug}`} aria-live="polite">
                  {busy ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : `${qty} in cart`}
                </span>
                <button type="button" onClick={() => step(1)} disabled={busy || qty >= maxQty} aria-label="Increase quantity" data-testid={`qty-inc-${p.slug}`}
                  className="pc-step flex h-full items-center justify-center rounded-r-full text-[#174B36] hover:bg-[#174B36]/10 disabled:opacity-40"><Plus className="h-4 w-4" /></button>
              </div>
            ) : (
              <button type="button" onClick={addOne} disabled={soldOut || busy} data-testid={`add-to-cart-${p.slug}`}
                className="pc-cta inline-flex h-full w-full min-w-0 items-center justify-center gap-1.5 rounded-full bg-[linear-gradient(115deg,#0A4A33_0%,#174B36_30%,#0B7A52_70%,#00A86B_100%)] px-2 text-[12.5px] font-700 text-white shadow-[0_6px_16px_-10px_rgba(7,59,41,.8)] disabled:cursor-not-allowed disabled:bg-none disabled:bg-[#65766B]/40 disabled:shadow-none sm:text-[13.5px]">
                {busy ? <><Loader2 className="h-4 w-4 animate-spin" />Adding…</>
                  : added ? <span className="pc-pop inline-flex items-center gap-1.5" data-testid={`added-${p.slug}`}><Check className="h-4 w-4" />Added</span>
                  : soldOut ? <span className="truncate">{t("common.outOfStock")}</span>
                  : <><Plus className="h-4 w-4 shrink-0" /><span className="truncate">{t("common.addToCart")}</span></>}
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

export default ProductCard;
