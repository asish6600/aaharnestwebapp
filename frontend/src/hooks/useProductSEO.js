import { useEffect, useMemo, useState } from "react";
import api from "@/lib/api";
import { useSEO, SEO_LANGS } from "@/components/common";
import { useSiteOrigin } from "@/lib/siteOrigin";

const urlLang = () => {
  const first = window.location.pathname.split("/").filter(Boolean)[0];
  return SEO_LANGS.includes(first) ? first : "en";
};

/* Shared product-page SEO for desktop and mobile: approved Studio overrides, Product/Offer JSON-LD,
   approved FAQs (FAQPage), breadcrumbs and hreflang limited to languages with a reviewed translation.
   Returns the reviewed translation for the current language (or null). */
export function useProductSEO(d, slug) {
  const origin = useSiteOrigin();
  const lang = urlLang();
  const [ov, setOv] = useState({ seo: {}, faqs: [], langs: ["en"], translation: null });
  useEffect(() => {
    api.get(`/seo/product/${slug}`, { params: { lang } }).then((r) => setOv(r.data)).catch(() => setOv({ seo: {}, faqs: [], langs: ["en"], translation: null }));
  }, [slug, lang]);
  const p = d && d.product;
  const tr = ov.translation;
  const name = tr?.name || p?.name;
  const description = tr?.description || p?.description;
  const jsonLd = useMemo(() => {
    if (!p) return null;
    const url = `${origin}${window.location.pathname}`;
    const abs = (u) => (u?.startsWith("http") ? u : origin + u);
    const product = { "@context": "https://schema.org", "@type": "Product", name, url, image: (p.images?.length ? p.images : [p.image]).filter(Boolean).map(abs),
      description, sku: p.sku || undefined, ...(p.gtin ? { gtin: p.gtin } : {}), brand: { "@type": "Brand", name: p.brand || "AaharNest" },
      offers: { "@type": "Offer", url, price: p.price, priceCurrency: "INR", itemCondition: "https://schema.org/NewCondition",
        availability: !p.out_of_stock && p.stock > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock" } };
    if (!ov.faqs?.length) return product;
    return [product, { "@context": "https://schema.org", "@type": "FAQPage",
      mainEntity: ov.faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) }];
  }, [p, origin, name, description, ov.faqs]);
  const breadcrumbs = useMemo(() => (p ? [{ name: "Home", path: "" },
    ...(p.category ? [{ name: p.category_name || p.category, path: `/categories/${p.category}` }] : []), { name, path: `/product/${p.slug}` }] : undefined), [p, name]);
  useSEO(
    d === false
      ? { title: "Product not found · AaharNest", noindex: true }
      : p
        ? {
            title: ov.seo?.seo_title || `${name} · AaharNest`,
            description: ov.seo?.meta_description || description?.slice(0, 160),
            noindex: !!ov.seo?.noindex,
            image: p.image,
            type: "product",
            jsonLd,
            breadcrumbs,
            langs: ov.langs || ["en"],
          }
        : {}
  );
  return tr;
}
