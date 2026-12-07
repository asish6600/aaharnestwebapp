import { lazy, Suspense, useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  LayoutDashboard, Layers, FolderTree, Boxes, Package, RotateCcw, LifeBuoy, Bot, Flame, PackageOpen, Image as ImageIcon,
  BookOpen, HelpCircle, Star, FileBadge, ShieldAlert, Scale, Users, ScrollText, Settings, LogOut, BadgeCheck, Menu, Loader2, ShieldCheck, ExternalLink,
} from "lucide-react";
import { Coins, TrendingUp } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { StudioAuthProvider, useStudio } from "@/studio/auth";
import { LoginFlow, ResetPassword } from "@/studio/pages/AuthPages";
import "@/studio/studio.css";

const Overview = lazy(() => import("@/studio/pages/Overview"));
const C = () => import("@/studio/pages/Catalog");
const O = () => import("@/studio/pages/Orders");
const K = () => import("@/studio/pages/Care");
const T = () => import("@/studio/pages/Content");
const A = () => import("@/studio/pages/AdminPages");
const pick = (loader, name) => lazy(() => loader().then((m) => ({ default: m[name] })));

export const NAV = [
  { group: "Operations", items: [
    { to: "", label: "Overview", icon: LayoutDashboard, perm: ["dashboard.view"], el: Overview, end: true },
    { to: "orders", label: "Orders", icon: Package, perm: ["orders.view"], el: pick(O, "Orders") },
    { to: "refunds", label: "Refunds & Returns", icon: RotateCcw, perm: ["refunds.view"], el: pick(O, "Refunds") },
    { to: "inventory", label: "Inventory", icon: Boxes, perm: ["inventory.manage"], el: pick(C, "Inventory") },
  ]},
  { group: "Catalogue", items: [
    { to: "products", label: "Products", icon: Layers, perm: ["products.manage"], el: pick(C, "Products") },
    { to: "categories", label: "Categories", icon: FolderTree, perm: ["products.manage"], el: pick(C, "Categories") },
    { to: "images", label: "Product Images", icon: ImageIcon, perm: ["products.manage"], el: lazy(() => import("@/studio/pages/Images")) },
    { to: "deals", label: "Today's Deals", icon: Flame, perm: ["deals.manage"], el: pick(C, "Deals") },
    { to: "combos", label: "Combo Boxes", icon: PackageOpen, perm: ["deals.manage", "products.manage"], el: pick(C, "Combos") },
  ]},
  { group: "Customer care", items: [
    { to: "support", label: "Customer Support", icon: LifeBuoy, perm: ["support.manage"], el: pick(K, "Support") },
    { to: "chatbot", label: "AI Chatbot", icon: Bot, perm: ["chatbot.manage"], el: pick(K, "Chatbot") },
    { to: "reviews", label: "Customer Reviews", icon: Star, perm: ["reviews.manage"], el: pick(K, "Reviews") },
    { to: "grievances", label: "Grievances", icon: ShieldAlert, perm: ["grievances.manage"], el: pick(K, "Grievances") },
    { to: "coins", label: "AaharNest Coins", icon: Coins, perm: ["settings.manage"], el: lazy(() => import("@/studio/pages/CoinsAdmin")) },
  ]},
  { group: "Growth", items: [
    { to: "growth-seo", label: "Search & AI Growth Studio", icon: TrendingUp, perm: ["seo.manage", "products.manage"], el: lazy(() => import("@/studio/pages/GrowthSeo")) },
  ]},
  { group: "Content & compliance", items: [
    { to: "banners", label: "Homepage & Banners", icon: ImageIcon, perm: ["content.manage"], el: pick(T, "Banners") },
    { to: "recipes", label: "Recipes & Articles", icon: BookOpen, perm: ["content.manage"], el: pick(T, "Recipes") },
    { to: "faqs", label: "FAQs", icon: HelpCircle, perm: ["content.manage"], el: pick(T, "Faqs") },
    { to: "documents", label: "Certifications & Suppliers", icon: FileBadge, perm: ["documents.manage"], el: pick(T, "Documents") },
    { to: "legal", label: "Legal Pages", icon: Scale, perm: ["legal.manage"], el: pick(T, "Legal") },
    { to: "trust-marks", label: "FSSAI & ISO Marks", icon: BadgeCheck, perm: ["documents.manage", "legal.manage"], el: pick(T, "TrustMarks") },
  ]},
  { group: "Administration", items: [
    { to: "staff", label: "Staff & Permissions", icon: Users, perm: ["staff.manage"], el: pick(A, "Staff") },
    { to: "audit", label: "Audit Logs", icon: ScrollText, perm: ["audit.view"], el: pick(A, "Audit") },
    { to: "settings", label: "Settings", icon: Settings, perm: [], el: pick(A, "SettingsPage") },
  ]},
];

function Sidebar({ onNavigate }) {
  const { can } = useStudio();
  return (
    <nav className="st-scroll flex h-full flex-col overflow-y-auto bg-[#0D1F17] px-3 pb-4 text-[#F4F8F5]" data-testid="studio-sidebar">
      <div className="st-grain -mx-3 mb-4 flex items-center gap-3 border-b border-[#1A3327] px-5 py-5">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#1A3A2C] text-[#4ADE80]"><ShieldCheck className="h-5 w-5" /></div>
        <div>
          <div className="st-serif text-[17px] font-semibold leading-tight">AaharNest</div>
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.2em] text-[#8EA699]">Admin Studio</div>
        </div>
      </div>
      {NAV.map((g) => {
        const items = g.items.filter((i) => can(...i.perm));
        if (!items.length) return null;
        return (
          <div key={g.group} className="mb-4">
            <div className="px-3 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.18em] text-[#6F897C]">{g.group}</div>
            {items.map((i) => (
              <NavLink key={i.to} to={`/${i.to}`} end={i.end} onClick={onNavigate} data-testid={`nav-${i.to || "overview"}`}
                className={({ isActive }) => `st-nav-item mb-0.5 flex items-center gap-3 rounded-lg px-3 py-2 text-[13.5px] font-medium ${isActive ? "bg-[#1A3A2C] text-[#4ADE80]" : "text-[#C9D6CE] hover:bg-[#142A20] hover:text-white"}`}>
                <i.icon className="h-4 w-4 shrink-0" />{i.label}
              </NavLink>
            ))}
          </div>
        );
      })}
    </nav>
  );
}

function IdleWatch() {
  const { session, refresh } = useStudio();
  const [left, setLeft] = useState(null);
  useEffect(() => {
    const idle = (session?.idle_minutes || 30) * 60;
    let last = Date.now();
    const bump = () => { last = Date.now(); };
    ["mousedown", "keydown"].forEach((e) => window.addEventListener(e, bump));
    const t = setInterval(() => {
      const remain = idle - Math.floor((Date.now() - last) / 1000);
      setLeft(remain);
      if (remain <= 0) refresh();
    }, 5000);
    return () => { clearInterval(t); ["mousedown", "keydown"].forEach((e) => window.removeEventListener(e, bump)); };
  }, [session?.idle_minutes, refresh]);
  if (left == null || left > 120) return null;
  return <div className="rounded-full bg-[#FEF3C7] px-3 py-1 text-[12px] font-semibold text-[#78350F]" data-testid="idle-warning">Session ends soon due to inactivity</div>;
}

function Shell() {
  const { staff, logout } = useStudio();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  const storefront = process.env.REACT_APP_STOREFRONT_URL || "/en";
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-[260px] shrink-0 lg:block"><Sidebar /></aside>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="left" className="studio-root w-[270px] border-0 bg-[#0D1F17] p-0">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <Sidebar onNavigate={() => setOpen(false)} />
        </SheetContent>
      </Sheet>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-[#E1E8E2] bg-[#F8FAF7]/85 px-4 backdrop-blur-md md:px-8">
          <div className="flex items-center gap-3">
            <button className="rounded-lg p-2 hover:bg-[#EDF2EE] lg:hidden" onClick={() => setOpen(true)} data-testid="mobile-nav-toggle" aria-label="Open navigation"><Menu className="h-5 w-5" /></button>
            <span className="hidden items-center gap-2 rounded-full border border-[#D5E3D9] bg-white px-3 py-1 text-[12px] font-semibold text-[#1B4D3E] sm:flex" data-testid="security-status">
              <span className="st-live-dot h-2 w-2 rounded-full bg-[#22C55E]" />MFA-verified session
            </span>
            <IdleWatch />
          </div>
          <div className="flex items-center gap-3">
            <a href={storefront} target="_blank" rel="noreferrer" className="hidden items-center gap-1.5 text-[12.5px] font-medium text-[#4B5E53] hover:text-[#1B4D3E] md:flex" data-testid="view-storefront-link">
              Storefront <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <div className="text-right leading-tight">
              <div className="text-[13px] font-semibold text-[#121E17]" data-testid="header-staff-name">{staff?.name}</div>
              <div className="text-[11.5px] text-[#526359]" data-testid="header-staff-roles">{staff?.role_labels?.join(", ")}</div>
            </div>
            <button onClick={logout} className="flex items-center gap-1.5 rounded-lg border border-[#DCE5DE] bg-white px-3 py-1.5 text-[12.5px] font-semibold text-[#22352B] transition-colors duration-150 hover:border-[#B91C1C]/40 hover:text-[#B91C1C]" data-testid="logout-button">
              <LogOut className="h-3.5 w-3.5" />Sign out
            </button>
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-7 md:px-8" key={loc.pathname}>
          <div className="st-page">
            <Suspense fallback={<div className="flex items-center gap-2 py-20 text-[#4B5E53]"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>
    </div>
  );
}

function Forbidden() {
  return (
    <div className="st-card mx-auto mt-10 max-w-lg p-10 text-center" data-testid="forbidden-page">
      <ShieldAlert className="mx-auto h-8 w-8 text-[#B45309]" />
      <h2 className="st-serif mt-3 text-[22px] font-semibold">You don't have access to this section</h2>
      <p className="mt-2 text-[13.5px] text-[#526359]">Ask a Super Admin to grant the right role. Access is enforced by the server, not just hidden here.</p>
    </div>
  );
}

function Gate({ perm, children }) {
  const { can } = useStudio();
  return can(...perm) ? children : <Forbidden />;
}

function Protected() {
  const { ready, stage } = useStudio();
  const loc = useLocation();
  if (!ready) return <div className="flex min-h-screen items-center justify-center text-[#4B5E53]"><Loader2 className="mr-2 h-5 w-5 animate-spin" />Checking your session…</div>;
  if (stage !== "full") return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname)}`} replace />;
  return <Shell />;
}

function LoginRoute() {
  const { ready, stage } = useStudio();
  const nav = useNavigate();
  const next = new URLSearchParams(useLocation().search).get("next") || "/";
  if (!ready) return null;
  if (stage === "full") return <Navigate to={next} replace />;
  return <LoginFlow onDone={() => nav(next, { replace: true })} />;
}

export default function StudioApp({ basename = "/studio" }) {
  useEffect(() => {
    document.title = "AaharNest Admin Studio";
    let m = document.head.querySelector('meta[name="robots"]');
    if (!m) {
      m = document.createElement("meta");
      m.name = "robots";
      document.head.appendChild(m);
    }
    m.content = "noindex, nofollow";
    return () => m.remove();
  }, []);
  return (
    <div className="studio-root">
      <BrowserRouter basename={basename}>
        <StudioAuthProvider>
          <Routes>
            <Route path="/login" element={<LoginRoute />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route element={<Protected />}>
              {NAV.flatMap((g) => g.items).map((i) => (
                <Route key={i.to} index={i.to === ""} path={i.to || undefined} element={<Gate perm={i.perm}><i.el /></Gate>} />
              ))}
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </StudioAuthProvider>
      </BrowserRouter>
      <Toaster position="bottom-right" richColors />
    </div>
  );
}
