import { useEffect } from "react";
import { useSiteOrigin } from "@/lib/siteOrigin";
import { sanitizeImageUrl } from "@/lib/seoSchema";

export function Container({ className = "", children }) {
  return <div className={`mx-auto w-full max-w-shell px-4 sm:px-6 lg:px-10 2xl:px-14 ${className}`}>{children}</div>;
}

export function Section({ className = "", children, ...p }) {
  return <section className={`py-16 md:py-20 ${className}`} {...p}>{children}</section>;
}

export function SectionHeading({ eyebrow, title, sub, center = false, light = false, as: Tag = "h2" }) {
  return (
    <div className={`${center ? "mx-auto max-w-2xl text-center" : "max-w-2xl"} mb-10`}>
      {eyebrow && <p className={`text-xs font-700 uppercase tracking-[0.22em] ${light ? "text-amber" : "text-forest"}`}>{eyebrow}</p>}
      <Tag className={`mt-2 font-serif text-3xl tracking-tight md:text-4xl ${light ? "text-cream" : "text-charcoal"}`}>{title}</Tag>
      {sub && <p className={`mt-3 text-base ${light ? "text-cream/75" : "text-charcoal/65"}`}>{sub}</p>}
    </div>
  );
}

export function PrimaryBtn({ as: As = "button", className = "", children, ...props }) {
  return <As className={`inline-flex items-center justify-center gap-2 rounded-full bg-amber px-6 py-3 text-sm font-700 text-charcoal transition-transform duration-200 hover:scale-[1.02] hover:bg-amber/90 focus:outline-none focus:ring-2 focus:ring-forest ${className}`} {...props}>{children}</As>;
}

export function GreenBtn({ as: As = "button", className = "", children, ...props }) {
  return <As className={`inline-flex items-center justify-center gap-2 rounded-full bg-forest px-6 py-3 text-sm font-600 text-cream transition-colors hover:bg-forest/90 focus:outline-none focus:ring-2 focus:ring-forest ${className}`} {...props}>{children}</As>;
}

/**
 * Outlined button. `tone="onDark"` is required when placing it on a dark surface
 * (hero, Made-in-India band, promo banner): passing `text-cream` via className does
 * NOT work, because Tailwind emits both that and the base `text-forest` at equal
 * specificity and the stylesheet order decides the winner — which silently rendered
 * dark-on-dark text. Swapping the base classes avoids the conflict entirely.
 */
export function OutlineBtn({ as: As = "button", tone = "default", className = "", children, ...props }) {
  const base = "inline-flex items-center justify-center gap-2 rounded-full px-6 py-3 text-sm font-600 transition-colors focus:outline-none focus:ring-2";
  const tones = {
    default: "border border-forest text-forest hover:bg-forest hover:text-cream focus:ring-forest",
    onDark: "border border-cream/60 text-cream hover:bg-cream hover:text-charcoal focus:ring-cream",
    danger: "border border-destructive text-destructive hover:bg-destructive hover:text-cream focus:ring-destructive",
  };
  return <As className={`${base} ${tones[tone] || tones.default} ${className}`} {...props}>{children}</As>;
}

export function Spinner({ className = "" }) {
  return <div className={`h-6 w-6 animate-spin rounded-full border-2 border-sage border-t-forest ${className}`} />;
}

export function PageLoader() {
  return <div className="flex min-h-[40vh] items-center justify-center"><Spinner className="h-8 w-8" /></div>;
}

export function GridSkeleton({ count = 8 }) {
  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="animate-pulse overflow-hidden rounded-2xl border border-sage/30 bg-white">
          <div className="aspect-square bg-cream" />
          <div className="space-y-2 p-4"><div className="h-4 w-3/4 rounded bg-cream" /><div className="h-4 w-1/3 rounded bg-cream" /><div className="h-9 rounded-full bg-cream" /></div>
        </div>
      ))}
    </div>
  );
}

export const SEO_LANGS = ["en", "hi", "or", "bn", "gu", "ta", "te"];
const OG_LOCALE = { en: "en_IN", hi: "hi_IN", or: "or_IN", bn: "bn_IN", gu: "gu_IN", ta: "ta_IN", te: "te_IN" };
function setTag(sel, make, attrs) {
  let el = document.head.querySelector(sel);
  if (!el) { el = make(); document.head.appendChild(el); }
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  return el;
}
const metaTag = (key, val, content) => setTag(`meta[${key}="${val}"]`, () => { const m = document.createElement("meta"); m.setAttribute(key, val); return m; }, { content });

/**
 * Central page SEO: title, description, canonical (always the clean language URL, no query string),
 * robots, Open Graph / Twitter, html lang, hreflang alternates for en/hi/or, JSON-LD (+ BreadcrumbList).
 * Pages pass real page data; Admin Studio overrides (products) arrive as title/description/noindex.
 */
export function useSEO({ title, description, jsonLd, image, noindex = false, breadcrumbs, type = "website", langs = SEO_LANGS } = {}) {
  const origin = useSiteOrigin();
  useEffect(() => {
    const parts = window.location.pathname.split("/").filter(Boolean);
    const lang = SEO_LANGS.includes(parts[0]) ? parts[0] : "en";
    const rest = SEO_LANGS.includes(parts[0]) ? parts.slice(1) : parts;
    const path = rest.length ? `/${rest.join("/")}` : "";
    // Preserve SSR head tags & JSON-LD while detail page data is still loading asynchronously.
    const jsonLdItems = Array.isArray(jsonLd) ? jsonLd : [jsonLd];
    const blocks = [...jsonLdItems, breadcrumbs?.length && { "@context": "https://schema.org", "@type": "BreadcrumbList",
      itemListElement: breadcrumbs.map((b, i) => ({ "@type": "ListItem", position: i + 1, name: b.name, item: `${origin}/${lang}${b.path}` })) }].filter(Boolean);
    if (!title && !description && !blocks.length && !noindex) return;
    // Language versions without reviewed content canonicalise to English and are left out of hreflang.
    const canonical = `${origin}/${langs.includes(lang) ? lang : "en"}${path}`;
    const fullTitle = title ? (title.includes("AaharNest") ? title : `${title} · AaharNest`) : null;
    if (fullTitle) document.title = fullTitle;
    document.documentElement.lang = lang === "or" ? "or" : lang;
    if (description) {
      metaTag("name", "description", description);
    } else if (fullTitle) {
      document.head.querySelectorAll('meta[name="description"], meta[property="og:description"], meta[name="twitter:description"]').forEach((m) => m.remove());
    }
    setTag('link[rel="canonical"]', () => { const l = document.createElement("link"); l.rel = "canonical"; return l; }, { href: canonical });
    metaTag(
      "name",
      "robots",
      noindex === "follow" ? "noindex, follow" : noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large"
    );
    document.head.querySelectorAll('link[data-seo-hreflang]').forEach((l) => l.remove());
    const altLangs = noindex ? [] : langs;
    (altLangs.length > 1 ? [...altLangs, "x-default"] : []).forEach((h) => {
      const l = document.createElement("link"); l.rel = "alternate"; l.hreflang = h === "or" ? "or" : h; l.dataset.seoHreflang = "1";
      l.href = `${origin}/${h === "x-default" ? "en" : h}${path}`; document.head.appendChild(l);
    });
    const img = sanitizeImageUrl(image, origin);
    if (fullTitle) { metaTag("property", "og:title", fullTitle); metaTag("name", "twitter:title", fullTitle); }
    if (description) { metaTag("property", "og:description", description); metaTag("name", "twitter:description", description); }
    metaTag("property", "og:url", canonical); metaTag("property", "og:type", type); metaTag("property", "og:image", img);
    metaTag("property", "og:site_name", "AaharNest"); metaTag("property", "og:locale", OG_LOCALE[lang] || "en_IN");
    metaTag("name", "twitter:card", "summary_large_image"); metaTag("name", "twitter:image", img);
    const scripts = [];
    if (title || blocks.length) {
      document.head.querySelectorAll('script[data-ssr-seo-ld="1"]').forEach((sc) => sc.remove());
    }
    blocks.forEach((data) => { const sc = document.createElement("script"); sc.type = "application/ld+json"; sc.dataset.seoLd = "1"; sc.text = JSON.stringify(data); document.head.appendChild(sc); scripts.push(sc); });
    return () => scripts.forEach((sc) => sc.remove());
  }, [origin, title, description, jsonLd, image, noindex, breadcrumbs, type, langs.join()]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function EmptyState({ icon: Icon, title, sub, cta }) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-dashed border-sage/50 bg-white/50 py-16 text-center">
      {Icon && <Icon className="h-10 w-10 text-sage" />}
      <div className="space-y-1.5">
        <p className="text-charcoal/70">{title}</p>
        {sub && <p className="mx-auto max-w-sm px-4 text-sm text-charcoal/50">{sub}</p>}
      </div>
      {cta}
    </div>
  );
}
