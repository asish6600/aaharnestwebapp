import { Suspense, lazy } from "react";
import "@/App.css";
import { BrowserRouter, Routes, Route, Navigate, useParams } from "react-router-dom";
import { I18nProvider, LOCALE_CODES } from "@/lib/i18n";
import { AuthProvider } from "@/context/AuthContext";
import { CartProvider } from "@/context/CartContext";
import { Layout } from "@/components/Layout";
import { SiteIntegrations } from "@/components/SiteIntegrations";
import { RequireAuth } from "@/components/RequireAuth";
import { PageLoader } from "@/components/common";

import Home from "@/pages/Home";

const Shop = lazy(() => import("@/pages/Shop").then((m) => ({ default: m.Shop })));
const Categories = lazy(() => import("@/pages/Shop").then((m) => ({ default: m.Categories })));
const Category = lazy(() => import("@/pages/Shop").then((m) => ({ default: m.Category })));
const DailyDeals = lazy(() => import("@/pages/Lists").then((m) => ({ default: m.DailyDeals })));
const TopPicks = lazy(() => import("@/pages/Lists").then((m) => ({ default: m.TopPicks })));
const FreshArrivals = lazy(() => import("@/pages/Lists").then((m) => ({ default: m.FreshArrivals })));
const ComboPacks = lazy(() => import("@/pages/Lists").then((m) => ({ default: m.ComboPacks })));
const Product = lazy(() => import("@/pages/Product"));
const Cart = lazy(() => import("@/pages/Cart"));
const Checkout = lazy(() => import("@/pages/Checkout"));
const OrderConfirmation = lazy(() => import("@/pages/OrderConfirmation"));
const Auth = lazy(() => import("@/pages/Auth"));
const Recipes = lazy(() => import("@/pages/Recipes").then((m) => ({ default: m.Recipes })));
const RecipeDetail = lazy(() => import("@/pages/Recipes").then((m) => ({ default: m.RecipeDetail })));
const Articles = lazy(() => import("@/pages/Articles").then((m) => ({ default: m.Articles })));
const ArticleDetail = lazy(() => import("@/pages/Articles").then((m) => ({ default: m.ArticleDetail })));
const Farmers = lazy(() => import("@/pages/Pages").then((m) => ({ default: m.Farmers })));
const WhyAaharNest = lazy(() => import("@/pages/Pages").then((m) => ({ default: m.WhyAaharNest })));
const MadeInIndia = lazy(() => import("@/pages/Pages").then((m) => ({ default: m.MadeInIndia })));
const Community = lazy(() => import("@/pages/Pages").then((m) => ({ default: m.Community })));
const About = lazy(() => import("@/pages/Pages").then((m) => ({ default: m.About })));
const Nutrition = lazy(() => import("@/pages/Pages").then((m) => ({ default: m.Nutrition })));
const Support = lazy(() => import("@/pages/Pages").then((m) => ({ default: m.Support })));
const Legal = lazy(() => import("@/pages/Pages").then((m) => ({ default: m.Legal })));
const NotFound = lazy(() => import("@/pages/Pages").then((m) => ({ default: m.NotFound })));
const Heritage = lazy(() => import("@/pages/Heritage"));
const ComboBuilder = lazy(() => import("@/pages/ComboBuilder"));
const Faq = lazy(() => import("@/pages/Faq"));
const Grievance = lazy(() => import("@/pages/Grievance"));
const AccountLayout = lazy(() => import("@/pages/Account").then((m) => ({ default: m.AccountLayout })));
const AccountProfile = lazy(() => import("@/pages/Account").then((m) => ({ default: m.AccountProfile })));
const AccountOrders = lazy(() => import("@/pages/Account").then((m) => ({ default: m.AccountOrders })));
const AccountWishlist = lazy(() => import("@/pages/Account").then((m) => ({ default: m.AccountWishlist })));
const AccountSaved = lazy(() => import("@/pages/Account").then((m) => ({ default: m.AccountSaved })));
const AccountAddresses = lazy(() => import("@/pages/Account").then((m) => ({ default: m.AccountAddresses })));
const AccountNotifications = lazy(() => import("@/pages/Account").then((m) => ({ default: m.AccountNotifications })));
const AccountSecurity = lazy(() => import("@/pages/Account").then((m) => ({ default: m.AccountSecurity })));
const AccountPrivacy = lazy(() => import("@/pages/Account").then((m) => ({ default: m.AccountPrivacy })));
const AccountPayments = lazy(() => import("@/pages/Account").then((m) => ({ default: m.AccountPayments })));
const AccountCoins = lazy(() => import("@/pages/Account").then((m) => ({ default: m.AccountCoins })));
const StudioRedirect = lazy(() => import("@/studio/redirect").then((m) => ({ default: m.StudioRedirect })));

function AppShell() {
  const { lang } = useParams();
  if (!LOCALE_CODES.includes(lang)) return <Navigate to="/en" replace />;
  return (
    <I18nProvider>
      <SiteIntegrations>
        <AuthProvider>
          <CartProvider>
            <Layout />
          </CartProvider>
        </AuthProvider>
      </SiteIntegrations>
    </I18nProvider>
  );
}

function ReturnsRedirect() {
  const { lang } = useParams();
  const safeLang = LOCALE_CODES.includes(lang) ? lang : "en";
  return <Navigate to={`/${safeLang}/refund-policy`} replace />;
}

function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<PageLoader />}>
        <Routes>
        <Route path="/" element={<Navigate to="/en" replace />} />
        <Route path="/:lang" element={<AppShell />}>
          <Route index element={<Home />} />
          <Route path="shop" element={<Shop />} />
          <Route path="categories" element={<Categories />} />
          <Route path="categories/:slug" element={<Category />} />
          <Route path="daily-deals" element={<DailyDeals />} />
          <Route path="top-picks" element={<TopPicks />} />
          <Route path="fresh-arrivals" element={<FreshArrivals />} />
          <Route path="combo-packs" element={<ComboPacks />} />
          <Route path="build-your-combo" element={<ComboBuilder />} />
          <Route path="product/:slug" element={<Product />} />
          <Route path="cart" element={<Cart />} />
          <Route path="checkout" element={<RequireAuth><Checkout /></RequireAuth>} />
          <Route path="order/:orderNumber" element={<RequireAuth><OrderConfirmation /></RequireAuth>} />
          <Route path="auth" element={<Auth />} />
          <Route path="recipes" element={<Recipes />} />
          <Route path="recipes/:slug" element={<RecipeDetail />} />
          <Route path="articles" element={<Articles />} />
          <Route path="articles/:slug" element={<ArticleDetail />} />
          <Route path="nutrition" element={<Nutrition />} />
          <Route path="why-aaharnest" element={<WhyAaharNest />} />
          <Route path="made-in-india" element={<MadeInIndia />} />
          <Route path="odisha-heritage" element={<Heritage />} />
          <Route path="farmers" element={<Farmers />} />
          <Route path="community" element={<Community />} />
          <Route path="about" element={<About />} />
          <Route path="support" element={<Support />} />
          <Route path="faq" element={<Faq />} />
          <Route path="grievance" element={<Grievance />} />
          <Route path="admin" element={<StudioRedirect />} />
          <Route path="privacy" element={<Legal />} />
          <Route path="terms" element={<Legal />} />
          <Route path="shipping" element={<Legal />} />
          <Route path="returns" element={<ReturnsRedirect />} />
          <Route path="refund-policy" element={<Legal />} />
          <Route path="cancellation" element={<Legal />} />
          <Route path="disclaimer" element={<Legal />} />
          <Route path="account" element={<RequireAuth><AccountLayout /></RequireAuth>}>
            <Route index element={<AccountProfile />} />
            <Route path="profile" element={<AccountProfile />} />
            <Route path="payments" element={<AccountPayments />} />
            <Route path="coins" element={<AccountCoins />} />
            <Route path="orders" element={<AccountOrders />} />
            <Route path="wishlist" element={<AccountWishlist />} />
            <Route path="saved" element={<AccountSaved />} />
            <Route path="addresses" element={<AccountAddresses />} />
            <Route path="notifications" element={<AccountNotifications />} />
            <Route path="security" element={<AccountSecurity />} />
            <Route path="privacy" element={<AccountPrivacy />} />
          </Route>
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route path="*" element={<Navigate to="/en" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}

export default App;
