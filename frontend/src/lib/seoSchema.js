import { LOCALE_CODES } from "@/lib/i18n";

export const HOME_SEO_TITLE = "AaharNest — Know Your Food. Choose with Confidence.";
export const HOME_SEO_DESCRIPTION =
  "A trusted Indian marketplace to discover thoughtfully sourced Indian pantry staples from Odisha — millets, dals, flours, spices and cold-pressed oils — with clear labels, honest ingredients and traditional recipes.";
export const CUSTOMER_CARE_EMAIL = "customercare@aaharnest.com";

/**
 * Pure Schema.org Organization builder (mirrored by server/services/seo-html.js).
 */
export function buildOrganizationSchema(origin) {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "AaharNest",
    slogan: "Know your food. Choose with confidence.",
    url: origin,
    logo: {
      "@type": "ImageObject",
      url: `${origin}/icon-512.png`,
    },
    contactPoint: {
      "@type": "ContactPoint",
      email: CUSTOMER_CARE_EMAIL,
      contactType: "customer service",
    },
  };
}

/**
 * Pure Schema.org WebSite builder (mirrored by server/services/seo-html.js).
 */
export function buildWebSiteSchema(origin, lang = "en") {
  const safeLang = LOCALE_CODES.includes(lang) ? lang : "en";
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "AaharNest",
    url: origin,
    potentialAction: {
      "@type": "SearchAction",
      target: `${origin}/${safeLang}/shop?q={search_term_string}`,
      "query-input": "required name=search_term_string",
    },
  };
}
