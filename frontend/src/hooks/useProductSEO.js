import { useEffect, useMemo, useState } from "react";
import api from "@/lib/api";
import { useSEO, SEO_LANGS } from "@/components/common";
import { useSiteOrigin } from "@/lib/siteOrigin";
import { buildAggregateRating, sanitizeImageUrl } from "@/lib/seoSchema";

const EMPTY_FAQS = [];
const EMPTY_SEO = {};

const urlLang = () => {
  const first = window.location.pathname.split("/").filter(Boolean)[0];
  return SEO_LANGS.includes(first) ? first : "en";
};

function deriveReviewedLangs(i18n) {
  const map = i18n && typeof i18n === "object" ? i18n : {};
  const out = ["en"];
  for (const code of SEO_LANGS.slice(1)) {
    const entry = map[code];
    if (
      entry &&
      entry.reviewed === true &&
      Boolean(String(entry.name ?? "").trim()) &&
      (Boolean(String(entry.description ?? "").trim()) ||
        Boolean(String(entry.short_description ?? "").trim()))
    ) {
      out.push(code);
    }
  }
  return out;
}

/* Shared product-page SEO for desktop and mobile: approved Studio overrides, Product/Offer JSON-LD,
   approved FAQs (FAQPage), breadcrumbs and hreflang limited to languages with a reviewed translation.
   Returns the reviewed translation for the current language (or null). */
export function useProductSEO(d, slug) {
  const origin = useSiteOrigin();
  const lang = urlLang();
  const [ov, setOv] = useState(null);
  useEffect(() => {
    let alive = true;
    api
      .get(`/seo/product/${slug}`, { params: { lang } })
      .then((r) => { if (alive) setOv(r.data); })
      .catch(() => { if (alive) setOv({ seo: {}, faqs: [], langs: ["en"], translation: null }); });
    return () => { alive = false; };
  }, [slug, lang]);
  const p = d && d.product;
  const langs = useMemo(() => {
    if (Array.isArray(ov?.langs) && ov.langs.length) return ov.langs;
    return deriveReviewedLangs(p?.i18n);
  }, [ov, p]);
  const canonLang = langs.includes(lang) ? lang : "en";
  const tr = ov?.translation || (lang !== "en" && langs.includes(lang) && p?.i18n?.[lang]?.reviewed ? p.i18n[lang] : null);
  const name = String(tr?.name ?? "").trim() || p?.name;
  const description =
    String(tr?.description ?? "").trim() ||
    String(tr?.short_description ?? "").trim() ||
    p?.description;
  const faqs = ov?.faqs || p?.seo_faqs || EMPTY_FAQS;
  const seoOverrides = ov?.seo || p?.seo || EMPTY_SEO;
  const jsonLd = useMemo(() => {
    if (!p) return null;
    const url = `${origin}/${canonLang}/product/${encodeURIComponent(p.slug || slug)}`;
    const abs = (u) => sanitizeImageUrl(u, origin);
    const aggregateRating = buildAggregateRating({
      rating: ov?.rating ?? p.rating,
      rating_count: ov?.rating_count ?? p.rating_count,
    });
    const product = {
      "@context": "https://schema.org",
      "@type": "Product",
      name,
      url,
      image: (p.images?.length ? p.images : [p.image]).filter(Boolean).map(abs),
      description,
      sku: p.sku || undefined,
      ...(p.gtin ? { gtin: p.gtin } : {}),
      brand: { "@type": "Brand", name: p.brand || "AaharNest" },
      ...(aggregateRating ? { aggregateRating } : {}),
      offers: {
        "@type": "Offer",
        url,
        price: p.price,
        priceCurrency: "INR",
        itemCondition: "https://schema.org/NewCondition",
        availability: !p.out_of_stock && p.stock > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
      },
    };
    if (!faqs.length) return product;
    return [
      product,
      {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: faqs.map((f) => ({
          "@type": "Question",
          name: f.q,
          acceptedAnswer: { "@type": "Answer", text: f.a },
        })),
      },
    ];
  }, [p, ov, origin, canonLang, slug, name, description, faqs]);
  const breadcrumbs = useMemo(
    () =>
      p
        ? [
            { name: "Home", path: "" },
            ...(p.category ? [{ name: p.category_name || p.category, path: `/categories/${p.category}` }] : []),
            { name, path: `/product/${p.slug}` },
          ]
        : undefined,
    [p, name]
  );
  useSEO(
    d === false
      ? { title: "Product not found · AaharNest", noindex: true }
      : p
        ? {
            title: seoOverrides.seo_title || `${name} · AaharNest`,
            description: seoOverrides.meta_description || description?.slice(0, 160),
            noindex: !!seoOverrides.noindex,
            image: p.image,
            type: "product",
            jsonLd,
            breadcrumbs,
            langs,
          }
        : {}
  );
  return tr;
}
