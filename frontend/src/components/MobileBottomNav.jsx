import { useState } from "react";
import { useLocation } from "react-router-dom";
import { Home, LayoutGrid, Search, Heart, User } from "lucide-react";
import { LangLink } from "@/components/LangLink";
import { SearchDialog } from "@/components/SearchDialog";

/* Mobile-only bottom navigation (< md). Hidden on pages that have their own pinned
   action bar (product detail, checkout) so nothing overlaps. */
const HIDE = [/\/product\//, /\/checkout/, /\/cart$/];

export function MobileBottomNav() {
  const { pathname } = useLocation();
  const [search, setSearch] = useState(false);
  if (HIDE.some((r) => r.test(pathname))) return null;
  const path = pathname.replace(/^\/(en|hi|or)(?=\/|$)/, "") || "/";
  const items = [
    { to: "/", label: "Home", icon: Home, active: path === "/" },
    { to: "/categories", label: "Categories", icon: LayoutGrid, active: path.startsWith("/categories") || path.startsWith("/shop") },
    { label: "Search", icon: Search, onClick: () => setSearch(true), active: search },
    { to: "/account/wishlist", label: "Wishlist", icon: Heart, active: path.startsWith("/account/wishlist") },
    { to: "/account", label: "Account", icon: User, active: path.startsWith("/account") && !path.startsWith("/account/wishlist") },
  ];
  return (
    <>
      <nav aria-label="Primary" data-testid="mobile-bottom-nav"
        className="fixed inset-x-0 bottom-0 z-50 rounded-t-[24px] border-t border-white/70 bg-[#F8F4EA]/90 px-2 pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_rgba(23,46,36,0.10)] backdrop-blur-md md:hidden">
        <ul className="mx-auto grid max-w-md grid-cols-5">
          {items.map((it) => {
            const inner = (
              <span className="flex h-[60px] items-center justify-center">
                <span className={`flex flex-col items-center justify-center gap-0.5 rounded-2xl px-2.5 py-1 transition-colors duration-200 ${it.active ? "bg-[#174B36]" : ""}`}>
                  <it.icon className={`h-[21px] w-[21px] ${it.active ? "text-white" : "text-[#65766B]"}`} strokeWidth={it.active ? 2.2 : 1.8} />
                  <span className={`text-[11px] leading-tight ${it.active ? "font-700 text-white" : "font-500 text-[#65766B]"}`}>{it.label}</span>
                </span>
              </span>
            );
            const tid = `bottom-nav-${it.label.toLowerCase()}`;
            return (
              <li key={it.label}>
                {it.to
                  ? <LangLink to={it.to} aria-current={it.active ? "page" : undefined} data-testid={tid} className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-[#174B36]">{inner}</LangLink>
                  : <button type="button" onClick={it.onClick} data-testid={tid} aria-label="Search products" className="block w-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[#174B36]">{inner}</button>}
              </li>
            );
          })}
        </ul>
      </nav>
      <SearchDialog open={search} onOpenChange={setSearch} />
    </>
  );
}

/* Free-shipping progress — driven entirely by the server cart (subtotal + threshold). */
export function FreeShippingBar({ cart, className = "" }) {
  const th = cart?.free_shipping_threshold;
  if (!th || !cart?.items?.length) return null;
  const left = Math.max(0, th - (cart.subtotal || 0));
  const pct = Math.min(100, Math.round(((cart.subtotal || 0) / th) * 100));
  return (
    <div className={`rounded-2xl bg-[#E9EDE4] p-3 ${className}`} data-testid="free-shipping-bar">
      <p className="text-[13px] font-600 text-[#203B2C]" data-testid="free-shipping-text">
        {left > 0 ? <>Add <b>₹{left.toLocaleString("en-IN")}</b> more to unlock free shipping.</> : "You've unlocked free shipping!"}
      </p>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-white" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-[#174B36] transition-[width] duration-500" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
